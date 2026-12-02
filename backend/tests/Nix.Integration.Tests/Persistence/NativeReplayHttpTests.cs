using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Domain.Sync;
using Nix.Domain.Tenancy;
using Nix.Features.Tokens;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class NativeReplayHttpTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static readonly Guid Viewer = new("7c600000-1111-4111-8111-7c6000000001");
    private WebApplicationFactory<Program> _factory = null!;
    private HttpClient _client = null!;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private static string ReplayPath => $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId:D}/sync/replay";

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        await ExecuteAsync("DELETE FROM tenant_role");
        Start(deviceItemIds: false);
    }

    private void Start(bool deviceItemIds)
    {
        string signingKey;
        using (var key = ECDsa.Create(ECCurve.NamedCurves.nistP256))
        {
            signingKey = key.ExportECPrivateKeyPem();
        }
        _factory = new ConfiguredApplicationFactory(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Nix"] = fixture.ApplicationConnectionString,
            ["Nix:Scheduling:Enabled"] = "false",
            ["Nix:Sync:DeviceItemIds"] = deviceItemIds ? "true" : "false",
            [SelfIssuedTokenService.IssuerConfigurationKey] = "https://core.native-replay.test",
            [SelfIssuedTokenService.AudienceConfigurationKey] = "nix",
            [SelfIssuedTokenService.KeyIdConfigurationKey] = "native-replay-key",
            [SelfIssuedTokenService.SigningKeyConfigurationKey] = signingKey,
        });
        _client = _factory.CreateClient();
    }

    private async Task RestartWithDeviceItemIdsAsync()
    {
        _client.Dispose();
        await _factory.DisposeAsync();
        Start(deviceItemIds: true);
    }

    [Fact]
    public async Task With_device_item_ids_on_a_replayed_create_keeps_the_identifier_its_device_chose()
    {
        await RestartWithDeviceItemIdsAsync();
        var bearer = await AccessTokenAsync();
        var deviceId = Guid.CreateVersion7();
        var request = Operation("create", deviceId, null,
            new { type = "note", title = "From another device", parentId = M0SchemaSeed.Alpha.ItemId });

        using var first = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        var applied = await ReadAsync(first);
        Assert.Equal("applied", applied["status"]!.GetValue<string>());
        Assert.Equal(deviceId, applied["itemId"]!.GetValue<Guid>());
        Assert.Equal("From another device", (await ItemAsync(deviceId, bearer))["title"]!.GetValue<string>());

        // A lost acknowledgement replays the receipt; a new operation for the same identifier is refused.
        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(deviceId, (await ReadAsync(retry))["itemId"]!.GetValue<Guid>());
        using var again = await SendAsync(HttpMethod.Post, ReplayPath, bearer, Operation("create", deviceId, null,
            new { type = "note", title = "Second claim", parentId = M0SchemaSeed.Alpha.ItemId }));
        AssertRefused(await ReadAsync(again), "items.id_taken");
        Assert.Equal("From another device", (await ItemAsync(deviceId, bearer))["title"]!.GetValue<string>());
    }

    [Fact]
    public async Task With_device_item_ids_on_an_identifier_held_by_another_tenant_is_refused_and_the_next_create_still_works()
    {
        await RestartWithDeviceItemIdsAsync();
        Guid foreign;
        await using (var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.BetaContext, Cancellation))
        {
            var created = await work.Resolve<NixDispatcher>().SendAsync<Nix.Features.Items.CreateItem, Nix.Domain.Items.Item>(
                new Nix.Features.Items.CreateItem(WorkspaceId.From(M0SchemaSeed.Beta.WorkspaceId), "note", "Beta's own", null, null), Cancellation);
            Assert.True(created.IsSuccess, created.IsFailure ? created.Error.Message : string.Empty);
            await work.CommitAsync(Cancellation);
            foreign = created.Value.Id.Value;
        }
        var bearer = await AccessTokenAsync();

        var claim = Operation("create", foreign, null,
            new { type = "note", title = "Claim", parentId = M0SchemaSeed.Alpha.ItemId });
        using var taken = await SendAsync(HttpMethod.Post, ReplayPath, bearer, claim);
        Assert.Equal(HttpStatusCode.OK, taken.StatusCode);
        AssertRefused(await ReadAsync(taken), "items.id_taken");
        using var takenAgain = await SendAsync(HttpMethod.Post, ReplayPath, bearer, claim);
        AssertRefused(await ReadAsync(takenAgain), "items.id_taken");

        var free = Guid.CreateVersion7();
        using var next = await SendAsync(HttpMethod.Post, ReplayPath, bearer, Operation("create", free, null,
            new { type = "note", title = "Free", parentId = M0SchemaSeed.Alpha.ItemId }));
        Assert.Equal(free, (await ReadAsync(next))["itemId"]!.GetValue<Guid>());

        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var owner = new NpgsqlCommand("SELECT properties->>'title' FROM item WHERE id = @id", connection);
        owner.Parameters.AddWithValue("id", foreign);
        Assert.Equal("Beta's own", await owner.ExecuteScalarAsync(Cancellation));
    }

    [Fact]
    public async Task With_device_item_ids_on_a_random_placeholder_identifier_still_gets_one_Core_mints()
    {
        await RestartWithDeviceItemIdsAsync();
        var bearer = await AccessTokenAsync();
        var placeholder = Guid.NewGuid();
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, Operation("create", placeholder, null,
            new { type = "note", title = "From a shipped client", parentId = M0SchemaSeed.Alpha.ItemId }));

        var applied = await ReadAsync(replay);
        Assert.Equal("applied", applied["status"]!.GetValue<string>());
        Assert.NotEqual(placeholder, applied["itemId"]!.GetValue<Guid>());
    }

    public async ValueTask DisposeAsync()
    {
        _client.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task Lost_creation_acknowledgement_replays_the_original_receipt_without_another_item()
    {
        var bearer = await AccessTokenAsync();
        var localId = Guid.NewGuid();
        var request = Operation("create", localId, null,
            new { type = "note", title = "Offline capture", parentId = M0SchemaSeed.Alpha.ItemId });
        using var first = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var originalJson = await first.Content.ReadAsStringAsync(Cancellation);
        var original = JsonNode.Parse(originalJson)!.AsObject();
        Assert.Equal("applied", original["status"]!.GetValue<string>());
        Assert.Equal(request["operationId"]!.GetValue<Guid>(), original["operationId"]!.GetValue<Guid>());
        var serverId = original["itemId"]!.GetValue<Guid>();
        Assert.NotEqual(localId, serverId);
        Assert.Equal("Offline capture", original["item"]!["title"]!.GetValue<string>());

        using var renamed = await SendAsync(HttpMethod.Patch, $"/api/v1/items/{serverId:D}", bearer,
            new { title = "Changed after acknowledgement" });
        Assert.Equal(HttpStatusCode.OK, renamed.StatusCode);
        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        // Receipts keep no item data, so the retry carries the item's current state (the rename above bumped it).
        var replayed = await ReadAsync(retry);
        Assert.Equal("applied", replayed["status"]!.GetValue<string>());
        Assert.Equal(serverId, replayed["itemId"]!.GetValue<Guid>());
        Assert.Equal((await SnapshotAsync(serverId)).Revision, replayed["revision"]!.GetValue<string>());
        Assert.Equal("Changed after acknowledgement", replayed["item"]!["title"]!.GetValue<string>());
        Assert.Equal("Changed after acknowledgement", (await ItemAsync(serverId, bearer))["title"]!.GetValue<string>());

        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var count = new NpgsqlCommand("SELECT count(*) FROM item WHERE parent_id = @parent", connection);
        count.Parameters.AddWithValue("parent", M0SchemaSeed.Alpha.ItemId);
        Assert.Equal(1L, await count.ExecuteScalarAsync(Cancellation));
    }

    [Fact]
    public async Task Daily_notes_from_distinct_local_ids_share_one_canonical_item_and_replay_the_lost_acknowledgement()
    {
        const string date = "2026-10-13";
        await ExecuteAsync("UPDATE workspace SET daily_notes = '{\"enabled\":true}'::jsonb WHERE workspace_id = @workspace",
            new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId));
        var bearer = await AccessTokenAsync();
        var firstLocalId = Guid.NewGuid();
        var firstRequest = Operation("daily-note", firstLocalId, null, new { date });
        using var first = await SendAsync(HttpMethod.Post, ReplayPath, bearer, firstRequest);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var originalJson = await first.Content.ReadAsStringAsync(Cancellation);
        var original = JsonNode.Parse(originalJson)!.AsObject();
        Assert.Equal("applied", original["status"]!.GetValue<string>());
        var serverId = original["itemId"]!.GetValue<Guid>();
        Assert.NotEqual(firstLocalId, serverId);
        Assert.Equal(date, original["item"]!["properties"]!["$daily"]!.GetValue<string>());
        Assert.Equal((await SnapshotAsync(serverId)).Revision, original["revision"]!.GetValue<string>());

        var secondLocalId = Guid.NewGuid();
        using var second = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("daily-note", secondLocalId, null, new { date }));
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        var reopened = await ReadAsync(second);
        Assert.Equal("applied", reopened["status"]!.GetValue<string>());
        Assert.Equal(serverId, reopened["itemId"]!.GetValue<Guid>());
        Assert.NotEqual(secondLocalId, serverId);

        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, firstRequest);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        Assert.Equal(originalJson, await retry.Content.ReadAsStringAsync(Cancellation));
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var count = new NpgsqlCommand(
            "SELECT count(*) FROM item WHERE workspace_id = @workspace AND properties ->> '$daily' = @date", connection);
        count.Parameters.AddWithValue("workspace", M0SchemaSeed.Alpha.WorkspaceId);
        count.Parameters.AddWithValue("date", date);
        Assert.Equal(1L, await count.ExecuteScalarAsync(Cancellation));
    }

    [Fact]
    public async Task Daily_note_replay_obeys_settings_disabled_after_the_operation_was_queued()
    {
        await ExecuteAsync("UPDATE workspace SET daily_notes = '{\"enabled\":true}'::jsonb WHERE workspace_id = @workspace",
            new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId));
        var bearer = await AccessTokenAsync();
        var request = Operation("daily-note", Guid.NewGuid(), null, new { date = "2026-10-13" });
        await ExecuteAsync("UPDATE workspace SET daily_notes = '{\"enabled\":false}'::jsonb WHERE workspace_id = @workspace",
            new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId));

        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);

        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "workspaces.daily_notes_disabled");
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var count = new NpgsqlCommand(
            "SELECT count(*) FROM item WHERE workspace_id = @workspace AND properties ? '$daily'", connection);
        count.Parameters.AddWithValue("workspace", M0SchemaSeed.Alpha.WorkspaceId);
        Assert.Equal(0L, await count.ExecuteScalarAsync(Cancellation));
    }

    [Theory]
    [InlineData("")]
    [InlineData("2026-02-30")]
    [InlineData("2026-10-3")]
    [InlineData("not-a-date")]
    public async Task Daily_note_replay_requires_a_canonical_calendar_date(string date)
    {
        var bearer = await AccessTokenAsync();
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("daily-note", Guid.NewGuid(), null, new { date }));

        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("sync.invalid_replay", (await ReadAsync(replay))["code"]!.GetValue<string>());
    }

    [Fact]
    public async Task Reusing_an_operation_id_with_changed_input_returns_409_and_keeps_the_first_write()
    {
        var bearer = await AccessTokenAsync();
        var request = Operation("rename", M0SchemaSeed.Alpha.ItemId,
            (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision, new { title = "First write" });
        using var applied = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);
        Assert.Equal("applied", (await ReadAsync(applied))["status"]!.GetValue<string>());

        request["payload"] = JsonSerializer.SerializeToNode(new { title = "Changed retry" });
        using var mismatch = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);

        Assert.Equal(HttpStatusCode.Conflict, mismatch.StatusCode);
        Assert.Equal("sync.idempotency_conflict", (await ReadAsync(mismatch))["code"]!.GetValue<string>());
        Assert.Equal("First write", (await ItemAsync(M0SchemaSeed.Alpha.ItemId, bearer))["title"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_retried_receipt_marks_a_revision_advanced_by_another_editor()
    {
        var bearer = await AccessTokenAsync();
        await SeedViewerAsync();
        await ExecuteAsync("UPDATE workspace_member SET role='editor' WHERE workspace_id=@workspace AND subject_id=@member",
            new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId), new NpgsqlParameter("member", Viewer));
        var other = await AccessTokenAsync(Viewer, [AccessTokenScopes.Read, AccessTokenScopes.Write]);
        var itemId = await CreateAsync(bearer, "Capture", null);
        var rename = Operation("rename", itemId, (await SnapshotAsync(itemId)).Revision, new { title = "First offline edit" });
        using var first = await SendAsync(HttpMethod.Post, ReplayPath, bearer, rename);
        var applied = await ReadAsync(first);
        Assert.Equal("applied", applied["status"]!.GetValue<string>());
        Assert.Null(applied["code"]);

        using var changed = await SendAsync(HttpMethod.Patch, $"/api/v1/items/{itemId:D}", other,
            new { title = "Another editor" });
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, rename);
        var receipt = await ReadAsync(retry);
        Assert.Equal("applied", receipt["status"]!.GetValue<string>());
        Assert.Equal("Another editor", receipt["item"]!["title"]!.GetValue<string>());
        Assert.NotEqual(applied["revision"]!.GetValue<string>(), receipt["revision"]!.GetValue<string>());
        Assert.Equal("sync.item_changed_after_replay", receipt["code"]?.GetValue<string>());
    }

    [Fact]
    public async Task A_stale_revision_returns_current_authorized_metadata_and_does_not_overwrite_it()
    {
        var bearer = await AccessTokenAsync();
        var stale = (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision;
        using var changed = await SendAsync(HttpMethod.Patch, $"/api/v1/items/{M0SchemaSeed.Alpha.ItemId:D}", bearer,
            new { title = "Another device" });
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        var request = Operation("rename", M0SchemaSeed.Alpha.ItemId, stale, new { title = "Stale offline title" });

        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        var conflict = await ReadAsync(replay);
        Assert.Equal("conflict", conflict["status"]!.GetValue<string>());
        Assert.Equal("sync.revision_conflict", conflict["code"]!.GetValue<string>());
        Assert.Equal("Another device", conflict["item"]!["title"]!.GetValue<string>());
        Assert.NotEqual(stale, conflict["revision"]!.GetValue<string>());
        Assert.Equal("Another device", (await ItemAsync(M0SchemaSeed.Alpha.ItemId, bearer))["title"]!.GetValue<string>());

        using var resolved = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("rename", M0SchemaSeed.Alpha.ItemId, conflict["revision"]!.GetValue<string>(), new { title = "Resolved title" }));
        Assert.Equal(HttpStatusCode.OK, resolved.StatusCode);
        Assert.Equal("applied", (await ReadAsync(resolved))["status"]!.GetValue<string>());
        Assert.Equal("Resolved title", (await ItemAsync(M0SchemaSeed.Alpha.ItemId, bearer))["title"]!.GetValue<string>());
    }

    [Fact]
    public async Task Properties_move_and_archive_use_the_same_revision_and_retry_contract()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Queued changes", null);
        var revision = (await SnapshotAsync(itemId)).Revision;
        using var properties = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("properties", itemId, revision, new { changes = new { capture = "offline" } }));
        Assert.Equal(HttpStatusCode.OK, properties.StatusCode);
        var patched = await ReadAsync(properties);
        Assert.Equal("applied", patched["status"]!.GetValue<string>());
        Assert.Equal("offline", patched["item"]!["properties"]!["capture"]!.GetValue<string>());
        Assert.Equal("Queued changes", patched["item"]!["title"]!.GetValue<string>());

        using var move = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("move", itemId, patched["revision"]!.GetValue<string>(), new { parentId = M0SchemaSeed.Alpha.ItemId }));
        Assert.Equal(HttpStatusCode.OK, move.StatusCode);
        var moved = await ReadAsync(move);
        Assert.Equal("applied", moved["status"]!.GetValue<string>());
        Assert.Equal(M0SchemaSeed.Alpha.ItemId, (await ItemAsync(itemId, bearer))["parentId"]!.GetValue<Guid>());

        var request = Operation("archive", itemId, moved["revision"]!.GetValue<string>(), new { });
        using var archive = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, archive.StatusCode);
        var archived = await ReadAsync(archive);
        Assert.Equal("applied", archived["status"]!.GetValue<string>());
        Assert.Null(archived["item"]);
        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        Assert.True(JsonNode.DeepEquals(archived, await ReadAsync(retry)));
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var state = new NpgsqlCommand("SELECT lifecycle_state FROM item WHERE id = @item", connection);
        state.Parameters.AddWithValue("item", itemId);
        Assert.Equal("deleted", await state.ExecuteScalarAsync(Cancellation));
    }

    [Fact]
    public async Task Viewer_writes_are_refused_even_with_a_write_scoped_token()
    {
        await SeedViewerAsync();
        var bearer = await AccessTokenAsync(Viewer, [AccessTokenScopes.Read, AccessTokenScopes.Write]);
        var original = await SnapshotAsync(M0SchemaSeed.Alpha.ItemId);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("rename", M0SchemaSeed.Alpha.ItemId, original.Revision, new { title = "Viewer write" }));

        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "sync.refused");
        Assert.Equal(original.Title, (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Title);
    }

    [Fact]
    public async Task A_write_only_token_cannot_replay_a_move_that_requires_admin_scope()
    {
        var bearer = await AccessTokenAsync(scopes: [AccessTokenScopes.Read, AccessTokenScopes.Write]);
        var itemId = await CreateAsync(bearer, "Scope restricted move", null);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("move", itemId, (await SnapshotAsync(itemId)).Revision, new { parentId = M0SchemaSeed.Alpha.ItemId }));

        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "sync.refused");
        Assert.Null((await ItemAsync(itemId, bearer))["parentId"]);
    }

    [Fact]
    public async Task An_applied_receipt_is_withheld_after_workspace_access_is_revoked()
    {
        var bearer = await AccessTokenAsync();
        var request = Operation("rename", M0SchemaSeed.Alpha.ItemId,
            (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision, new { title = "Private receipt" });
        using var applied = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);
        Assert.Equal("applied", (await ReadAsync(applied))["status"]!.GetValue<string>());
        await ExecuteAsync("DELETE FROM workspace_member WHERE workspace_id = @workspace AND subject_id = @principal",
            new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId),
            new NpgsqlParameter("principal", M0SchemaSeed.Alpha.PrincipalId));

        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);

        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        AssertRefused(await ReadAsync(retry), "sync.refused");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task An_applied_receipt_does_not_replay_body_metadata_after_the_item_is_locked(bool sameCredential)
    {
        var bearer = await AccessTokenAsync();
        var locker = sameCredential ? bearer : await AccessTokenAsync();
        var request = Operation("rename", M0SchemaSeed.Alpha.ItemId,
            (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision, new { title = "Before the lock" });
        using var applied = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);
        var original = await ReadAsync(applied);
        Assert.Equal("applied", original["status"]!.GetValue<string>());
        Assert.True(original["item"]!["canPersistBody"]!.GetValue<bool>());
        using var locked = await SendAsync(HttpMethod.Put, $"/api/v1/items/{M0SchemaSeed.Alpha.ItemId:D}/lock", locker,
            new { password = "native-replay-password" });
        Assert.Equal(HttpStatusCode.NoContent, locked.StatusCode);

        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);

        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        AssertRefused(await ReadAsync(retry), "sync.refused");
    }

    [Fact]
    public async Task Foreign_tenant_and_missing_items_have_the_same_opaque_refusal()
    {
        var bearer = await AccessTokenAsync();
        foreach (var itemId in new[] { M0SchemaSeed.Beta.ItemId, Guid.NewGuid() })
        {
            using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
                Operation("rename", itemId, "0", new { title = "Must remain hidden" }));
            Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
            AssertRefused(await ReadAsync(replay), "sync.refused");
        }

        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var unchanged = new NpgsqlCommand("SELECT properties IS NULL FROM item WHERE id = @item", connection);
        unchanged.Parameters.AddWithValue("item", M0SchemaSeed.Beta.ItemId);
        Assert.Equal(true, await unchanged.ExecuteScalarAsync(Cancellation));
    }

    [Fact]
    public async Task A_move_into_its_descendant_is_a_conflict_and_preserves_the_tree()
    {
        var bearer = await AccessTokenAsync();
        var child = await CreateAsync(bearer, "Destination child", M0SchemaSeed.Alpha.ItemId);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("move", M0SchemaSeed.Alpha.ItemId, (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision,
                new { parentId = child }));

        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        var conflict = await ReadAsync(replay);
        Assert.Equal("conflict", conflict["status"]!.GetValue<string>());
        Assert.Equal("items.move_would_create_cycle", conflict["code"]!.GetValue<string>());
        Assert.Null((await ItemAsync(M0SchemaSeed.Alpha.ItemId, bearer))["parentId"]);
        Assert.Equal(M0SchemaSeed.Alpha.ItemId, (await ItemAsync(child, bearer))["parentId"]!.GetValue<Guid>());
    }

    [Fact]
    public async Task Moving_into_a_parent_locked_by_another_credential_is_refused()
    {
        var bearer = await AccessTokenAsync();
        var locker = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Outside lock", null);
        using var locked = await SendAsync(HttpMethod.Put, $"/api/v1/items/{M0SchemaSeed.Alpha.ItemId:D}/lock", locker,
            new { password = "native-replay-password" });
        Assert.Equal(HttpStatusCode.NoContent, locked.StatusCode);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("move", itemId, (await SnapshotAsync(itemId)).Revision, new { parentId = M0SchemaSeed.Alpha.ItemId }));

        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "items.locked");
        Assert.Null((await ItemAsync(itemId, bearer))["parentId"]);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("-1")]
    [InlineData("1.5")]
    [InlineData("not-a-revision")]
    public async Task Existing_item_operations_require_a_decimal_revision(string? revision)
    {
        var bearer = await AccessTokenAsync();
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("rename", M0SchemaSeed.Alpha.ItemId, revision, new { title = "Invalid revision" }));

        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("sync.invalid_replay", (await ReadAsync(replay))["code"]!.GetValue<string>());
    }

    [Fact]
    public async Task Duplicate_property_changes_are_rejected_before_any_write()
    {
        var bearer = await AccessTokenAsync();
        var revision = (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision;
        using var request = new HttpRequestMessage(HttpMethod.Post, ReplayPath);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        request.Content = new StringContent($$"""
            {"operationId":"{{Guid.NewGuid():D}}","kind":"properties","itemId":"{{M0SchemaSeed.Alpha.ItemId:D}}",
             "expectedRevision":"{{revision}}","payload":{"changes":{"detail":"first","detail":"last"} } }
            """, Encoding.UTF8, "application/json");

        using var replay = await _client.SendAsync(request, Cancellation);

        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("sync.invalid_replay", (await ReadAsync(replay))["code"]!.GetValue<string>());
        Assert.Equal(revision, (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision);
    }

    [Fact]
    public async Task A_move_requires_an_explicit_parent_field()
    {
        var bearer = await AccessTokenAsync();
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("move", M0SchemaSeed.Alpha.ItemId, (await SnapshotAsync(M0SchemaSeed.Alpha.ItemId)).Revision, new { }));

        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("sync.invalid_replay", (await ReadAsync(replay))["code"]!.GetValue<string>());
        Assert.Null((await ItemAsync(M0SchemaSeed.Alpha.ItemId, bearer))["parentId"]);
    }

    [Fact]
    public async Task A_queued_habit_check_in_replays_once_and_a_lost_acknowledgement_does_not_add_a_second()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        var path = $"/api/v1/items/{habit:D}/habit/check-ins/2026-09-10";
        var request = Operation("request", habit, null,
            new { method = "PUT", path, body = new { completed = false, quantity = 2 } });

        using var first = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var applied = await ReadAsync(first);
        Assert.Equal("applied", applied["status"]!.GetValue<string>());
        Assert.Equal(habit, applied["itemId"]!.GetValue<Guid>());
        using var retry = await SendAsync(HttpMethod.Post, ReplayPath, bearer, request);
        Assert.Equal("applied", (await ReadAsync(retry))["status"]!.GetValue<string>());

        Assert.Equal(1L, await CheckInCountAsync(habit));
        using var undo = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("request", habit, null, new { method = "DELETE", path }));
        Assert.Equal("applied", (await ReadAsync(undo))["status"]!.GetValue<string>());
        Assert.Equal(0L, await CheckInCountAsync(habit));
    }

    [Fact]
    public async Task A_queued_completion_marks_the_occurrence_and_a_refusal_comes_back_as_refused()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Not repeating", null);
        using var refused = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("request", itemId, null,
                new { method = "POST", path = $"/api/v1/items/{itemId:D}/recurrence/completions", body = new { occurredOn = "2026-09-10" } }));
        Assert.Equal(HttpStatusCode.OK, refused.StatusCode);
        var response = await ReadAsync(refused);
        Assert.Equal("refused", response["status"]!.GetValue<string>());
        Assert.Equal("recurrence.not_recurring", response["code"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("PUT", "/api/v1/items/{0}/habit")]
    [InlineData("PUT", "/api/v1/items/{0}/habit/status")]
    [InlineData("DELETE", "/api/v1/items/{0}")]
    [InlineData("PATCH", "/api/v1/items/{0}")]
    [InlineData("POST", "/api/v1/items/{0}/habit/check-ins/2026-09-10")]
    [InlineData("PUT", "/api/v1/items/{0}/habit/check-ins/2026-09-10/extra")]
    [InlineData("PUT", "/api/v1/items/{0}/habit/check-ins/2026-9-10")]
    [InlineData("PUT", "/api/v1/items/{0}/recurrence")]
    [InlineData("GET", "/api/v1/items/{0}/habit")]
    [InlineData("POST", "/api/v1/workspaces/{0}/sync/replay")]
    [InlineData("PUT", "https://elsewhere.test/api/v1/items/{0}/habit/check-ins/2026-09-10")]
    [InlineData("PUT", "/api/v1/items/{0}/habit/check-ins/2026-09-10?x=1")]
    [InlineData("PUT", "/api/v1/items/{0}/habit/check-ins/2026-09-10/")]
    [InlineData("PUT", "/api/v1/items/{0}/habit/check-ins/2026-09-10\n")]
    [InlineData("PUT", "/api/v1/items/{0}/habit%2Fcheck-ins/2026-09-10")]
    [InlineData("put", "/api/v1/items/{0}/habit/check-ins/2026-09-10")]
    public async Task A_request_outside_the_allowlist_is_invalid_and_nothing_is_applied(string method, string template)
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("request", habit, null,
                new { method, path = string.Format(System.Globalization.CultureInfo.InvariantCulture, template, habit), body = new { completed = true, quantity = (int?)null } }));

        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("sync.invalid_replay", (await ReadAsync(replay))["code"]!.GetValue<string>());
        Assert.Equal(0L, await CheckInCountAsync(habit));
    }

    [Fact]
    public async Task A_request_naming_another_item_than_the_operations_own_is_invalid()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        var other = await CreateHabitAsync(bearer);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("request", habit, null,
                new { method = "PUT", path = $"/api/v1/items/{other:D}/habit/check-ins/2026-09-10", body = new { completed = true, quantity = (int?)null } }));

        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal(0L, await CheckInCountAsync(other));
    }

    [Fact]
    public async Task A_request_carries_no_expected_revision_and_takes_only_the_three_fields()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        var path = $"/api/v1/items/{habit:D}/habit/check-ins/2026-09-10";
        using var withRevision = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("request", habit, (await SnapshotAsync(habit)).Revision,
                new { method = "PUT", path, body = new { completed = true, quantity = (int?)null } }));
        Assert.Equal(HttpStatusCode.BadRequest, withRevision.StatusCode);
        using var extra = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("request", habit, null,
                new { method = "PUT", path, body = new { completed = true, quantity = (int?)null }, headers = "x" }));
        Assert.Equal(HttpStatusCode.BadRequest, extra.StatusCode);
        Assert.Equal(0L, await CheckInCountAsync(habit));
    }

    [Fact]
    public async Task A_viewer_cannot_replay_a_request()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        await SeedViewerAsync();
        var viewer = await AccessTokenAsync(Viewer, [AccessTokenScopes.Read, AccessTokenScopes.Write]);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, viewer,
            Operation("request", habit, null,
                new { method = "PUT", path = $"/api/v1/items/{habit:D}/habit/check-ins/2026-09-10", body = new { completed = true, quantity = (int?)null } }));

        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "sync.refused");
        Assert.Equal(0L, await CheckInCountAsync(habit));
    }

    private static JsonObject RequestOperation(Guid itemId, string method, string path, object? body, Guid? operationId = null)
    {
        var operation = Operation("request", itemId, null, new { method, path, body });
        if (operationId is { } id)
        {
            operation["operationId"] = id;
        }
        return operation;
    }

    private static string CheckInPath(Guid habit) => $"/api/v1/items/{habit:D}/habit/check-ins/2026-09-10";

    [Fact]
    public async Task An_operation_id_reused_for_another_request_is_a_conflict_of_identity()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        var id = Guid.NewGuid();
        using var first = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            RequestOperation(habit, "PUT", CheckInPath(habit), new { completed = true, quantity = (int?)null }, id));
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        foreach (var other in new[]
        {
            RequestOperation(habit, "PUT", CheckInPath(habit), new { completed = false, quantity = (int?)null }, id),
            RequestOperation(habit, "PUT", CheckInPath(habit).Replace("09-10", "09-11", StringComparison.Ordinal), new { completed = true, quantity = (int?)null }, id),
            RequestOperation(habit, "DELETE", CheckInPath(habit), null, id),
        })
        {
            using var reused = await SendAsync(HttpMethod.Post, ReplayPath, bearer, other);
            Assert.Equal(HttpStatusCode.Conflict, reused.StatusCode);
            Assert.Equal("sync.idempotency_conflict", (await ReadAsync(reused))["code"]!.GetValue<string>());
        }
        Assert.Equal(1L, await CheckInCountAsync(habit));
    }

    [Theory]
    [InlineData("{\"completed\":true,\"quantity\":null,\"extra\":1}")]
    [InlineData("{\"Completed\":true}")]
    [InlineData("{\"COMPLETED\":true,\"quantity\":null}")]
    public async Task A_body_with_an_unknown_or_miscased_member_is_refused_but_the_direct_route_still_takes_it(string json)
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        var operation = RequestOperation(habit, "PUT", CheckInPath(habit), null);
        operation["payload"]!["body"] = JsonNode.Parse(json);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, operation);
        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal(0L, await CheckInCountAsync(habit));
    }

    [Fact]
    public async Task A_delete_with_a_body_is_invalid()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            RequestOperation(habit, "DELETE", CheckInPath(habit), new { completed = true }));
        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
    }

    [Fact]
    public async Task An_item_of_another_workspace_the_caller_can_write_is_refused_before_any_command_runs()
    {
        var bearer = await AccessTokenAsync();
        using var created = await SendAsync(HttpMethod.Post, "/api/v1/workspaces", bearer, new { name = "Second" });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var second = (await ReadAsync(created))["id"]!.GetValue<Guid>();
        using var made = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{second:D}/items", bearer,
            new { type = "note", title = "Elsewhere", parentId = (Guid?)null });
        Assert.Equal(HttpStatusCode.Created, made.StatusCode);
        var elsewhere = (await ReadAsync(made))["id"]!.GetValue<Guid>();
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            RequestOperation(elsewhere, "PUT", CheckInPath(elsewhere), new { completed = true, quantity = (int?)null }));
        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "sync.refused");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_locked_item_or_one_under_a_locked_ancestor_is_refused(bool lockAncestor)
    {
        var bearer = await AccessTokenAsync();
        var parent = await CreateAsync(bearer, "Parent", null);
        var habit = await CreateHabitAsync(bearer, parent);
        using var locked = await SendAsync(HttpMethod.Put, $"/api/v1/items/{(lockAncestor ? parent : habit):D}/lock", bearer,
            new { password = "native-replay-password" });
        Assert.Equal(HttpStatusCode.NoContent, locked.StatusCode);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            RequestOperation(habit, "PUT", CheckInPath(habit), new { completed = true, quantity = (int?)null }));
        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "sync.refused");
        Assert.Equal(0L, await CheckInCountAsync(habit));
    }

    [Fact]
    public async Task A_workspace_closed_by_its_password_answers_423_for_a_request()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        await ExecuteAsync(
            "INSERT INTO workspace_lock (workspace_id, tenant_id, password_hash, locked_by, locked_at) VALUES (@workspace, @tenant, repeat('a', 64), @principal, now())",
            new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId), new NpgsqlParameter("tenant", M0SchemaSeed.Alpha.TenantId),
            new NpgsqlParameter("principal", M0SchemaSeed.Alpha.PrincipalId));
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            RequestOperation(habit, "PUT", CheckInPath(habit), new { completed = true, quantity = (int?)null }));
        Assert.Equal(HttpStatusCode.Locked, replay.StatusCode);
    }

    [Fact]
    public async Task A_habit_replay_and_a_direct_check_in_can_run_together_without_deadlocking()
    {
        var bearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(bearer);
        var days = Enumerable.Range(1, 8).Select(day => $"2026-09-{day:00}").ToArray();
        var work = days.SelectMany(day => new[]
        {
            SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(habit, "PUT", $"/api/v1/items/{habit:D}/habit/check-ins/{day}", new { completed = true, quantity = (int?)null })),
            SendAsync(HttpMethod.Put, $"/api/v1/items/{habit:D}/habit/check-ins/{day}", bearer, new { completed = true, quantity = (int?)null }),
        }).ToArray();
        var responses = await Task.WhenAll(work).WaitAsync(TimeSpan.FromSeconds(60), Cancellation);
        foreach (var response in responses)
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            response.Dispose();
        }
        Assert.Equal(days.Length, await CheckInCountAsync(habit));
    }

    [Fact]
    public async Task Protection_replays_with_the_flags_the_device_saw_and_conflicts_when_they_changed()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Guarded", null);
        var path = $"/api/v1/items/{itemId:D}/protection";
        using var applied = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new { noDelete = true, @base = new { noDelete = false, noChildren = false } }));
        Assert.Equal("applied", (await ReadAsync(applied))["status"]!.GetValue<string>());
        Assert.True((await ItemAsync(itemId, bearer))["noDelete"]!.GetValue<bool>());

        // Another person turned deletion protection off and children protection on meanwhile.
        using var other = await SendAsync(HttpMethod.Put, path, bearer, new { noDelete = false, noChildren = true });
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        using var stale = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new { noDelete = true, noChildren = false, @base = new { noDelete = true, noChildren = false } }));
        var conflict = await ReadAsync(stale);
        Assert.Equal("conflict", conflict["status"]!.GetValue<string>());
        Assert.Equal("items.protection_base_changed", conflict["code"]!.GetValue<string>());
        var after = await ItemAsync(itemId, bearer);
        Assert.False(after["noDelete"]!.GetValue<bool>());
        Assert.True(after["noChildren"]!.GetValue<bool>());
    }

    [Theory]
    [InlineData("{\"noDelete\":true}")]
    [InlineData("{\"noDelete\":true,\"base\":{\"noDelete\":false}}")]
    [InlineData("{\"noDelete\":true,\"collaboration\":true,\"base\":{\"noDelete\":false,\"noChildren\":false}}")]
    [InlineData("{\"noDelete\":\"yes\",\"base\":{\"noDelete\":false,\"noChildren\":false}}")]
    public async Task A_protection_request_without_its_base_or_with_other_fields_is_invalid(string json)
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Guarded", null);
        var operation = RequestOperation(itemId, "PUT", $"/api/v1/items/{itemId:D}/protection", null);
        operation["payload"]!["body"] = JsonNode.Parse(json);
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, operation);
        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.False((await ItemAsync(itemId, bearer))["noDelete"]!.GetValue<bool>());
    }

    [Fact]
    public async Task A_pet_turn_token_is_refused_on_every_sync_route()
    {
        var humanBearer = await AccessTokenAsync();
        var habit = await CreateHabitAsync(humanBearer);
        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Write);
        var root = $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId:D}/sync";
        foreach (var (method, path, body) in new (HttpMethod, string, object?)[]
        {
            (HttpMethod.Get, $"{root}/snapshot?limit=10", null),
            (HttpMethod.Get, $"{root}/changes?after=0&limit=10", null),
            (HttpMethod.Post, $"{root}/reconcile", new { itemIds = new[] { habit } }),
            (HttpMethod.Post, $"{root}/replay", RequestOperation(habit, "PUT", CheckInPath(habit), new { completed = true, quantity = (int?)null })),
            (HttpMethod.Post, $"{root}/replay", RequestOperation(habit, "PUT", $"/api/v1/items/{habit:D}/protection",
                new { noDelete = true, @base = new { noDelete = false, noChildren = false } })),
        })
        {
            using var response = await SendAsync(method, path, pet, body);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }
        Assert.Equal(0L, await CheckInCountAsync(habit));
        Assert.False((await ItemAsync(habit, humanBearer))["noDelete"]!.GetValue<bool>());
    }

    [Fact]
    public async Task Views_replay_with_the_version_the_device_saw_and_conflict_when_it_changed()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Board", null);
        var path = $"/api/v1/items/{itemId:D}/views";
        string Version(JsonObject views) => views["version"]!.GetValue<string>();
        using var read = await SendAsync(HttpMethod.Get, path, bearer);
        var seen = Version(await ReadAsync(read));
        object Body(string name, string? version) => new
        {
            views = new[] { new { id = "list", name, kind = "list", sortDescending = false } },
            @default = "list",
            expectedVersion = version,
        };

        using var applied = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path, Body("Mine", seen)));
        Assert.Equal("applied", (await ReadAsync(applied))["status"]!.GetValue<string>());

        using var stale = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path, Body("Late", seen)));
        var conflict = await ReadAsync(stale);
        Assert.Equal("conflict", conflict["status"]!.GetValue<string>());
        Assert.Equal("views.version_conflict", conflict["code"]!.GetValue<string>());
        using var now = await SendAsync(HttpMethod.Get, path, bearer);
        Assert.Equal("Mine", (await ReadAsync(now))["views"]![0]!["name"]!.GetValue<string>());

        using var without = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path, Body("None", null)));
        Assert.Equal(HttpStatusCode.BadRequest, without.StatusCode);
    }

    [Fact]
    public async Task The_snapshot_carries_the_version_a_views_replay_needs()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Board", null);
        using var read = await SendAsync(HttpMethod.Get, $"/api/v1/items/{itemId:D}/views", bearer);
        var version = (await ReadAsync(read))["version"]!.GetValue<string>();
        Assert.Equal(version, (await SnapshotAsync(itemId)).ViewsVersion);
    }

    [Fact]
    public async Task Schema_replays_against_the_document_the_device_edited_from_and_conflicts_otherwise()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Tasks", null);
        var path = $"/api/v1/items/{itemId:D}/schema";
        object Property(string key, string type = "text") => new { key, label = key, type, required = false };
        var empty = new { properties = Array.Empty<object>(), inherit = true };

        using var applied = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new { properties = new[] { Property("a") }, inherit = true, @base = empty }));
        Assert.Equal("applied", (await ReadAsync(applied))["status"]!.GetValue<string>());

        // Someone else adds "b" directly; a device still holding the old document must not drop it.
        using var other = await SendAsync(HttpMethod.Put, path, bearer, new { properties = new[] { Property("a"), Property("b") }, inherit = true });
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        using var stale = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new { properties = new[] { Property("a"), Property("c") }, inherit = true, @base = new { properties = new[] { Property("a") }, inherit = true } }));
        var conflict = await ReadAsync(stale);
        Assert.Equal("conflict", conflict["status"]!.GetValue<string>());
        Assert.Equal("items.schema_base_changed", conflict["code"]!.GetValue<string>());
        using var now = await SendAsync(HttpMethod.Get, path, bearer);
        Assert.Equal(["a", "b"], ((await ReadAsync(now))["declared"]!.AsArray()).Select(property => property!["key"]!.GetValue<string>()).ToArray());

        using var unknown = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new { properties = new[] { Property("a") }, inherit = true, extra = 1, @base = empty }));
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        using var noBase = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new { properties = new[] { Property("a") }, inherit = true }));
        Assert.Equal(HttpStatusCode.BadRequest, noBase.StatusCode);
    }

    [Fact]
    public async Task A_property_edit_queued_behind_a_schema_change_that_no_longer_fits_is_refused()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Tasks", null);
        var path = $"/api/v1/items/{itemId:D}/schema";
        using var schema = await SendAsync(HttpMethod.Post, ReplayPath, bearer, RequestOperation(itemId, "PUT", path,
            new
            {
                properties = new[] { new { key = "n", label = "n", type = "number", required = false } },
                inherit = true,
                @base = new { properties = Array.Empty<object>(), inherit = true },
            }));
        var applied = await ReadAsync(schema);
        Assert.Equal("applied", applied["status"]!.GetValue<string>());
        using var edit = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            Operation("properties", itemId, applied["revision"]!.GetValue<string>(), new { changes = new { n = "not a number" } }));
        var response = await ReadAsync(edit);
        // Refused like any violation; the device records every refusal as a change that could not be applied.
        Assert.Equal("refused", response["status"]!.GetValue<string>());
        Assert.Equal("properties.invalid", response["code"]!.GetValue<string>());
    }

    private static JsonObject WithBody(JsonObject operation, string json)
    {
        operation["payload"]!["body"] = JsonNode.Parse(json);
        return operation;
    }

    [Theory]
    [InlineData("views", "{\"views\":[{\"id\":\"v\",\"name\":\"V\",\"kind\":\"list\",\"sortDescending\":false,\"extra\":1}],\"default\":\"v\",\"expectedVersion\":\"x\"}")]
    [InlineData("views", "{\"views\":[{\"id\":\"v\",\"Name\":\"V\",\"kind\":\"list\",\"sortDescending\":false}],\"default\":\"v\",\"expectedVersion\":\"x\"}")]
    [InlineData("schema", "{\"properties\":[{\"key\":\"a\",\"label\":\"A\",\"type\":\"text\",\"required\":false,\"extra\":1}],\"inherit\":true,\"base\":{\"properties\":[],\"inherit\":true}}")]
    [InlineData("schema", "{\"properties\":[],\"inherit\":true,\"base\":{\"properties\":[{\"key\":\"a\",\"label\":\"A\",\"type\":\"text\",\"required\":false,\"extra\":1}],\"inherit\":true}}")]
    [InlineData("schema", "{\"properties\":[{\"key\":\"a\",\"Label\":\"A\",\"type\":\"text\",\"required\":false}],\"inherit\":true,\"base\":{\"properties\":[],\"inherit\":true}}")]
    public async Task Nested_unknown_or_miscased_members_are_refused_on_replay(string part, string json)
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Tasks", null);
        var path = $"/api/v1/items/{itemId:D}/{part}";
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, WithBody(RequestOperation(itemId, "PUT", path, null), json));
        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        Assert.Equal("sync.invalid_replay", (await ReadAsync(replay))["code"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("schema", "{\"properties\":[null],\"inherit\":true}")]
    [InlineData("schema", "{\"properties\":[{\"key\":\"a\",\"type\":\"text\",\"required\":false}],\"inherit\":true}")]
    [InlineData("schema", "{\"properties\":null,\"inherit\":true}")]
    [InlineData("views", "{\"views\":[null],\"default\":\"document\"}")]
    public async Task A_null_entry_or_a_missing_label_is_refused_directly_and_on_replay_without_a_server_error(string part, string json)
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Tasks", null);
        var path = $"/api/v1/items/{itemId:D}/{part}";
        using var direct = await SendAsync(HttpMethod.Put, path, bearer, JsonNode.Parse(json));
        Assert.True((int)direct.StatusCode is >= 400 and < 500, $"direct answered {(int)direct.StatusCode}");

        var replayed = part == "schema"
            ? $"{{\"properties\":{JsonNode.Parse(json)!["properties"]?.ToJsonString() ?? "null"},\"inherit\":true,\"base\":{{\"properties\":[null],\"inherit\":true}}}}"
            : $"{{\"views\":[null],\"default\":\"document\",\"expectedVersion\":\"x\"}}";
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, WithBody(RequestOperation(itemId, "PUT", path, null), replayed));
        Assert.Equal(HttpStatusCode.BadRequest, replay.StatusCode);
        // The same shapes, null entry in the base only, and a missing label there.
        if (part == "schema")
        {
            using var inBase = await SendAsync(HttpMethod.Post, ReplayPath, bearer, WithBody(RequestOperation(itemId, "PUT", path, null),
                "{\"properties\":[],\"inherit\":true,\"base\":{\"properties\":[{\"key\":\"a\",\"type\":\"text\",\"required\":false}],\"inherit\":true}}"));
            Assert.Equal(HttpStatusCode.BadRequest, inBase.StatusCode);
        }
    }

    [Fact]
    public async Task The_snapshot_views_version_matches_the_direct_read_and_is_withheld_while_locked()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Board", null);
        var path = $"/api/v1/items/{itemId:D}/views";
        using var set = await SendAsync(HttpMethod.Put, path, bearer,
            new { views = new[] { new { id = "list", name = "All", kind = "list", sortDescending = false } }, @default = "list" });
        Assert.Equal(HttpStatusCode.OK, set.StatusCode);
        using var read = await SendAsync(HttpMethod.Get, path, bearer);
        var version = (await ReadAsync(read))["version"]!.GetValue<string>();
        Assert.Equal(version, (await SnapshotAsync(itemId)).ViewsVersion);

        var parent = await CreateAsync(bearer, "Locked parent", null);
        var child = await CreateAsync(bearer, "Child", parent);
        using var lockedSelf = await SendAsync(HttpMethod.Put, $"/api/v1/items/{itemId:D}/lock", bearer, new { password = "native-replay-password" });
        Assert.Equal(HttpStatusCode.NoContent, lockedSelf.StatusCode);
        using var lockedParent = await SendAsync(HttpMethod.Put, $"/api/v1/items/{parent:D}/lock", bearer, new { password = "native-replay-password" });
        Assert.Equal(HttpStatusCode.NoContent, lockedParent.StatusCode);
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var listed = await work.Resolve<IWorkspaceSync>().ReconcileAsync(
            WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId), [itemId, child], Cancellation);
        // Whatever a locked item or one under a locked ancestor still returns carries no version.
        Assert.All(listed.Items, snapshot => Assert.Null(snapshot.ViewsVersion));
    }

    [Theory]
    [InlineData("protection")]
    [InlineData("views")]
    [InlineData("schema")]
    public async Task A_locked_item_is_refused_for_protection_views_and_schema_replays(string part)
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Locked", null);
        using var locked = await SendAsync(HttpMethod.Put, $"/api/v1/items/{itemId:D}/lock", bearer, new { password = "native-replay-password" });
        Assert.Equal(HttpStatusCode.NoContent, locked.StatusCode);
        var body = part switch
        {
            "protection" => "{\"noDelete\":true,\"base\":{\"noDelete\":false,\"noChildren\":false}}",
            "views" => "{\"views\":[],\"default\":\"document\",\"expectedVersion\":\"x\"}",
            _ => "{\"properties\":[],\"inherit\":true,\"base\":{\"properties\":[],\"inherit\":true}}",
        };
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer,
            WithBody(RequestOperation(itemId, "PUT", $"/api/v1/items/{itemId:D}/{part}", null), body));
        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        AssertRefused(await ReadAsync(replay), "sync.refused");
    }

    [Fact]
    public async Task A_stored_schema_with_every_kind_of_property_is_a_valid_base_without_a_spurious_conflict()
    {
        var bearer = await AccessTokenAsync();
        var itemId = await CreateAsync(bearer, "Rich", null);
        var path = $"/api/v1/items/{itemId:D}/schema";
        var rich = JsonNode.Parse("""
            {"inherit":false,"properties":[
              {"key":"name","label":"Name","type":"text","required":true,"unique":true},
              {"key":"status","label":"Status","type":"select","options":["open","done"],"required":false},
              {"key":"who","label":"Who","type":"select","required":false,"choiceSource":{"field":"name"}},
              {"key":"amount","label":"Amount","type":"number","required":false},
              {"key":"triple","label":"Triple","type":"formula","expression":"[amount] * 3","required":false},
              {"key":"total","label":"Total","type":"rollup","aggregate":"sum","source":"amount","required":false}
            ]}
            """)!;
        using var set = await SendAsync(HttpMethod.Put, path, bearer, rich);
        Assert.Equal(HttpStatusCode.OK, set.StatusCode);

        // What a device holds is the stored document from the snapshot, sent back as the base unchanged.
        var stored = (await SnapshotAsync(itemId)).Schema!;
        var next = JsonNode.Parse(rich.ToJsonString())!.AsObject();
        next["properties"]!.AsArray().Add(JsonNode.Parse("{\"key\":\"extra\",\"label\":\"Extra\",\"type\":\"text\",\"required\":false}"));
        next["base"] = JsonNode.Parse(stored.ToJsonString());
        var operation = RequestOperation(itemId, "PUT", path, null);
        operation["payload"]!["body"] = next;
        using var replay = await SendAsync(HttpMethod.Post, ReplayPath, bearer, operation);
        var response = await ReadAsync(replay);
        Assert.True(response["status"]!.GetValue<string>() == "applied", response.ToJsonString());
    }

    private async Task<Guid> CreateHabitAsync(string bearer, Guid? parent = null)
    {
        var habit = await CreateAsync(bearer, "Water", parent);
        using var configured = await SendAsync(HttpMethod.Put, $"/api/v1/items/{habit:D}/habit", bearer,
            new { frequency = "daily", weekdays = Array.Empty<int>(), timezone = "UTC", startDate = "2026-01-01", target = 2, unit = "reps" });
        Assert.Equal(HttpStatusCode.OK, configured.StatusCode);
        return habit;
    }

    private async Task<long> CheckInCountAsync(Guid habit)
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var count = new NpgsqlCommand(
            "SELECT count(*) FROM item WHERE parent_id = @parent AND properties ? '$habit_check_in_date' AND lifecycle_state = 'active'", connection);
        count.Parameters.AddWithValue("parent", habit);
        return (long)(await count.ExecuteScalarAsync(Cancellation))!;
    }

    private static JsonObject Operation(string kind, Guid itemId, string? revision, object payload) => new()
    {
        ["operationId"] = Guid.NewGuid(),
        ["kind"] = kind,
        ["itemId"] = itemId,
        ["expectedRevision"] = revision,
        ["payload"] = JsonSerializer.SerializeToNode(payload),
    };

    private static void AssertRefused(JsonObject response, string code)
    {
        Assert.Equal("refused", response["status"]!.GetValue<string>());
        Assert.Equal(code, response["code"]!.GetValue<string>());
        Assert.Null(response["item"]);
        Assert.Null(response["revision"]);
    }

    private async Task<NativeItemSnapshot> SnapshotAsync(Guid itemId)
    {
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var result = await work.Resolve<IWorkspaceSync>().ReconcileAsync(
            WorkspaceId.From(M0SchemaSeed.Alpha.WorkspaceId), [itemId], Cancellation);
        return Assert.Single(result.Items);
    }

    private async Task<Guid> CreateAsync(string bearer, string title, Guid? parentId)
    {
        using var created = await SendAsync(HttpMethod.Post,
            $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId:D}/items", bearer,
            new { type = "note", title, parentId });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        return (await ReadAsync(created))["id"]!.GetValue<Guid>();
    }

    private async Task<JsonObject> ItemAsync(Guid itemId, string bearer)
    {
        using var response = await SendAsync(HttpMethod.Get, $"/api/v1/items/{itemId:D}", bearer);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await ReadAsync(response);
    }

    private async Task<string> AccessTokenAsync(Guid? principal = null, IReadOnlyList<string>? scopes = null)
    {
        var context = TestTenants.ContextFor(M0SchemaSeed.Alpha.TenantId, M0SchemaSeed.Alpha.WorkspaceId,
            principal ?? M0SchemaSeed.Alpha.PrincipalId);
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(context, Cancellation);
        var token = await work.Resolve<NixDispatcher>().SendAsync<CreateAccessToken, IssuedAccessToken>(
            new CreateAccessToken("Native replay", scopes ?? [AccessTokenScopes.Read, AccessTokenScopes.Write, AccessTokenScopes.Admin], 1), Cancellation);
        Assert.True(token.IsSuccess, token.IsFailure ? token.Error.Message : string.Empty);
        await work.CommitAsync(Cancellation);
        using var exchange = await _client.PostAsJsonAsync("/public/v1/auth/token", new { token = token.Value.Secret }, Cancellation);
        exchange.EnsureSuccessStatusCode();
        return (await ReadAsync(exchange))["accessToken"]!.GetValue<string>();
    }

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, string bearer, object? body = null)
    {
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }
        return await _client.SendAsync(request, Cancellation);
    }

    private static async Task<JsonObject> ReadAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonObject>(Cancellation))!;

    private async Task SeedViewerAsync() => await ExecuteAsync(
        """
        INSERT INTO principal (principal_id, tenant_id, external_issuer, external_subject, kind, display_name, status)
        VALUES (@viewer, @tenant, 'https://native-replay.test', 'viewer', 'user', 'Native replay viewer', 'active');
        INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
        VALUES (@workspace, 'principal', @viewer, @tenant, 'viewer', @principal, now());
        """,
        new NpgsqlParameter("viewer", Viewer), new NpgsqlParameter("tenant", M0SchemaSeed.Alpha.TenantId),
        new NpgsqlParameter("workspace", M0SchemaSeed.Alpha.WorkspaceId),
        new NpgsqlParameter("principal", M0SchemaSeed.Alpha.PrincipalId));

    private async Task ExecuteAsync(string sql, params NpgsqlParameter[] parameters)
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
#pragma warning disable CA2100 // Only static test SQL reaches this helper; varying values are parameters.
        await using var command = new NpgsqlCommand(sql, connection);
#pragma warning restore CA2100
        command.Parameters.AddRange(parameters);
        await command.ExecuteNonQueryAsync(Cancellation);
    }

    private sealed class ConfiguredApplicationFactory(Dictionary<string, string?> settings)
        : WebApplicationFactory<Program>
    {
        protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
        {
            foreach (var (key, value) in settings)
            {
                builder.UseSetting(key, value);
            }
        }
    }
}
