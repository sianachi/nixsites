using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Features.Tokens;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// <c>GET /api/v1/items/{id}/graph</c> through the real pipeline: the subtree and its reference
/// edges, and none of what the workspace graph also withholds.
/// </summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class ItemGraphHttpTests : IAsyncLifetime
{
    private static readonly Guid WorkspaceA = M0SchemaSeed.Alpha.WorkspaceId;
    private static readonly Guid WorkspaceB = new("6a4a4000-3333-4333-8333-6a4a40000001");
    private static readonly Guid Viewer = new("6a4a4000-3333-4333-8333-6a4a40000002");

    private readonly NixPostgresFixture _fixture;
    private WebApplicationFactory<Program> _factory = null!;
    private HttpClient _client = null!;

    private string _owner = null!;
    private Guid _root, _a, _b, _folder, _inFolder, _outside, _farOutside, _incoming, _withheld, _underWithheld, _linkedFromFolder, _otherWorkspace;

    public ItemGraphHttpTests(NixPostgresFixture fixture) => _fixture = fixture;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await _fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(_fixture);
        string signingKey;
        using (var key = ECDsa.Create(ECCurve.NamedCurves.nistP256))
        {
            signingKey = key.ExportECPrivateKeyPem();
        }

        _factory = new ConfiguredApplicationFactory(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Nix"] = _fixture.ApplicationConnectionString,
            [SelfIssuedTokenService.IssuerConfigurationKey] = "https://core.item-graph-http.test",
            [SelfIssuedTokenService.AudienceConfigurationKey] = "nix",
            [SelfIssuedTokenService.KeyIdConfigurationKey] = "item-graph-http-key",
            [SelfIssuedTokenService.SigningKeyConfigurationKey] = signingKey,
        });
        _client = _factory.CreateClient();

        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var owner = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        await ExecuteAsync($$"""
            INSERT INTO workspace (workspace_id, tenant_id, name, version_retention_days, coalesce_window_min, storage_quota_bytes, created_at)
            VALUES ({{RawSql.Literal(WorkspaceB)}}, {{tenant}}, 'Other workspace', 30, 10, 1073741824, now());
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({{RawSql.Literal(WorkspaceB)}}, 'principal', {{owner}}, {{tenant}}, 'owner', {{owner}}, now());
            INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status, deprovisioned_at)
            VALUES ({{RawSql.Literal(Viewer)}}, {{tenant}}, 'item-graph-viewer', 'user', 'Viewer', 'item-graph-viewer@example.test', 'active', NULL);
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({{RawSql.Literal(WorkspaceA)}}, 'principal', {{RawSql.Literal(Viewer)}}, {{tenant}}, 'editor', {{owner}}, now());
            """);

        var admin = await AccessTokenAsync("item-graph-owner", M0SchemaSeed.Alpha.PrincipalId, admin: true);
        _root = await CreateItemAsync(admin, WorkspaceA, "Root");
        _a = await CreateItemAsync(admin, WorkspaceA, "A", _root);
        _b = await CreateItemAsync(admin, WorkspaceA, "B", _a);
        _folder = await CreateItemAsync(admin, WorkspaceA, "Locked folder", _root);
        _inFolder = await CreateItemAsync(admin, WorkspaceA, "Inside the lock", _folder);
        _withheld = await CreateItemAsync(admin, WorkspaceA, "Withheld", _root);
        _underWithheld = await CreateItemAsync(admin, WorkspaceA, "Under withheld", _withheld);
        _linkedFromFolder = await CreateItemAsync(admin, WorkspaceA, "Linked from the locked body");
        _outside = await CreateItemAsync(admin, WorkspaceA, "Outside");
        _farOutside = await CreateItemAsync(admin, WorkspaceA, "Far outside");
        _incoming = await CreateItemAsync(admin, WorkspaceA, "Links in");
        _otherWorkspace = await CreateItemAsync(admin, WorkspaceB, "Other workspace");

        await ExecuteAsync($"UPDATE item SET settings = '{{\"withholdFromPets\": true}}'::jsonb WHERE id = '{_withheld}'");
        await ExecuteAsync($$"""
            INSERT INTO item_link (tenant_id, source_item_id, target_item_id, occurrences, seq)
            VALUES
                ({{tenant}}, '{{_a}}', '{{_b}}', 2, 1),
                ({{tenant}}, '{{_a}}', '{{_outside}}', 1, 1),
                ({{tenant}}, '{{_incoming}}', '{{_b}}', 1, 1),
                ({{tenant}}, '{{_outside}}', '{{_farOutside}}', 1, 1),
                ({{tenant}}, '{{_a}}', '{{_inFolder}}', 1, 1),
                ({{tenant}}, '{{_a}}', '{{_otherWorkspace}}', 1, 1),
                ({{tenant}}, '{{_a}}', '{{_withheld}}', 1, 1),
                ({{tenant}}, '{{_folder}}', '{{_linkedFromFolder}}', 1, 1);
            """);

        using var lockResponse = await SendAsync(HttpMethod.Put, $"/api/v1/items/{_folder}/lock", admin, new { password = "hunter22" });
        Assert.True(lockResponse.IsSuccessStatusCode, lockResponse.StatusCode.ToString());
        _owner = await AccessTokenAsync("item-graph-fresh", M0SchemaSeed.Alpha.PrincipalId, admin: true);
    }

    public async ValueTask DisposeAsync()
    {
        _client.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task The_whole_subtree_is_drawn_without_what_sits_under_a_closed_lock_or_outside_it()
    {
        var graph = await GraphAsync(_owner, _root);

        Assert.Equal(
            new HashSet<Guid> { _root, _a, _b, _folder, _withheld, _underWithheld },
            Nodes(graph));
        Assert.Equal(
            new HashSet<(Guid, Guid)> { (_a, _b), (_a, _withheld) },
            Links(graph));
        Assert.Empty(graph.GetProperty("neighbourIds").EnumerateArray());
        Assert.False(graph.GetProperty("nodesTruncated").GetBoolean());
    }

    [Fact]
    public async Task Depth_cuts_the_subtree_and_the_edges_into_what_it_cut()
    {
        var graph = await GraphAsync(_owner, _root, "depth=1");

        Assert.Equal(new HashSet<Guid> { _root, _a, _folder, _withheld }, Nodes(graph));
        Assert.DoesNotContain((_a, _b), Links(graph));

        var root = await GraphAsync(_owner, _a, "depth=1");
        Assert.Equal(new HashSet<Guid> { _a, _b }, Nodes(root));
    }

    [Fact]
    public async Task Neighbours_are_off_by_default_and_one_hop_in_the_same_workspace_when_asked_for()
    {
        var without = await GraphAsync(_owner, _a);
        Assert.Equal(new HashSet<Guid> { _a, _b }, Nodes(without));
        Assert.Empty(without.GetProperty("neighbourIds").EnumerateArray());

        var with = await GraphAsync(_owner, _a, "neighbours=true");
        Assert.Equal(new HashSet<Guid> { _a, _b, _outside, _incoming, _withheld }, Nodes(with));
        Assert.Equal(
            new HashSet<Guid> { _outside, _incoming, _withheld },
            with.GetProperty("neighbourIds").EnumerateArray().Select(id => id.GetGuid()).ToHashSet());

        // Edges into the subtree both ways; not the edge between two neighbours, not the second
        // hop, not the other workspace and not the item under the closed lock.
        Assert.Equal(
            new HashSet<(Guid, Guid)> { (_a, _b), (_a, _outside), (_incoming, _b), (_a, _withheld) },
            Links(with));
    }

    [Fact]
    public async Task A_pet_turn_draws_nothing_withheld_from_pets_and_cannot_root_a_graph_there()
    {
        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Read);

        var graph = await GraphAsync(pet, _root);
        Assert.DoesNotContain(_withheld, Nodes(graph));
        Assert.DoesNotContain(_underWithheld, Nodes(graph));
        Assert.DoesNotContain(Links(graph), link => link.Item1 == _withheld || link.Item2 == _withheld);

        var neighbours = await GraphAsync(pet, _a, "neighbours=true");
        Assert.DoesNotContain(_withheld, Nodes(neighbours));
        Assert.DoesNotContain(_withheld, neighbours.GetProperty("neighbourIds").EnumerateArray().Select(id => id.GetGuid()));

        using var refused = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_withheld}/graph", pet);
        Assert.Equal(HttpStatusCode.NotFound, refused.StatusCode);
    }

    [Fact]
    public async Task An_item_under_a_closed_lock_is_refused_as_reading_it_is_and_the_locked_folder_draws_alone()
    {
        using var inside = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_inFolder}/graph", _owner);
        Assert.False(inside.IsSuccessStatusCode);

        var folder = await GraphAsync(_owner, _folder);
        Assert.Equal(new HashSet<Guid> { _folder }, Nodes(folder));
    }

    [Fact]
    public async Task An_item_the_caller_may_not_read_is_not_found()
    {
        var viewer = await AccessTokenAsync("item-graph-viewer", Viewer);

        using var response = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_otherWorkspace}/graph", viewer);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("items.not_found", await HttpProblem.CodeAsync(response));
    }

    [Fact]
    public async Task A_graph_view_with_positions_round_trips_and_bad_options_are_refused()
    {
        var views = """
            {"views":[{"id":"map","name":"Map","kind":"graph","columns":[],"groupOrder":[],"sortDescending":false,
              "graph":{"depth":3,"includeNeighbours":true,"types":["note"],"colorBy":"status",
                "positions":[{"itemId":"6a4a4000-3333-4333-8333-6a4a40000010","x":-12.5,"y":40}]}}],
             "default":"map"}
            """;

        views = views.Replace("6a4a4000-3333-4333-8333-6a4a40000010", _a.ToString("D"), StringComparison.Ordinal);
        using (var put = await SendRawAsync(HttpMethod.Put, $"/api/v1/items/{_root}/views", views))
        {
            Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        }

        using var get = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_root}/views", _owner);
        using var body = JsonDocument.Parse(await get.Content.ReadAsStringAsync(Cancellation));
        var view = body.RootElement.GetProperty("views").EnumerateArray().Single();
        Assert.Equal("graph", view.GetProperty("kind").GetString());
        var graph = view.GetProperty("graph");
        Assert.Equal(3, graph.GetProperty("depth").GetInt32());
        Assert.True(graph.GetProperty("includeNeighbours").GetBoolean());
        Assert.Equal("status", graph.GetProperty("colorBy").GetString());
        var position = graph.GetProperty("positions").EnumerateArray().Single();
        Assert.Equal(-12.5, position.GetProperty("x").GetDouble());
        Assert.Equal(40, position.GetProperty("y").GetDouble());

        foreach (var bad in new[]
        {
            "{\"depth\":0}",
            "{\"positions\":[{\"itemId\":\"6a4a4000-3333-4333-8333-6a4a40000010\",\"x\":1,\"y\":1},{\"itemId\":\"6a4a4000-3333-4333-8333-6a4a40000010\",\"x\":2,\"y\":2}]}",
            "{\"positions\":[{\"itemId\":\"6a4a4000-3333-4333-8333-6a4a40000010\",\"x\":1e12,\"y\":1}]}",
        })
        {
            var refused = "{\"views\":[{\"id\":\"map\",\"name\":\"Map\",\"kind\":\"graph\",\"columns\":[],\"groupOrder\":[],\"sortDescending\":false,\"graph\":"
                + bad + "}],\"default\":\"map\"}";
            using var response = await SendRawAsync(HttpMethod.Put, $"/api/v1/items/{_root}/views", refused);
            Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        }
    }

    [Fact]
    public async Task The_locked_folder_s_body_links_draw_no_neighbour_and_no_edge_while_the_lock_is_closed()
    {
        var graph = await GraphAsync(_owner, _root, "neighbours=true");

        Assert.DoesNotContain(_linkedFromFolder, Nodes(graph));
        Assert.DoesNotContain(_linkedFromFolder, graph.GetProperty("neighbourIds").EnumerateArray().Select(id => id.GetGuid()));
        Assert.DoesNotContain(Links(graph), link => link.Item1 == _folder || link.Item2 == _folder);
    }

    [Fact]
    public async Task Saved_positions_list_only_the_items_the_reader_can_see_and_a_filtered_save_keeps_the_rest()
    {
        var opener = await AccessTokenAsync("item-graph-opener", M0SchemaSeed.Alpha.PrincipalId, admin: true);
        using (var unlock = await SendAsync(HttpMethod.Post, $"/api/v1/items/{_folder}/unlock", opener, new { password = "hunter22" }))
        {
            Assert.True(unlock.IsSuccessStatusCode, unlock.StatusCode.ToString());
        }

        using (var saved = await SendRawAsync(HttpMethod.Put, $"/api/v1/items/{_root}/views", PositionsViews(_a, _inFolder, _withheld, _underWithheld), opener))
        {
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        }

        Assert.Equal(
            new HashSet<Guid> { _a, _inFolder, _withheld, _underWithheld },
            await PositionIdsAsync(opener));

        // The lock is closed for this credential: the item inside it is not listed.
        Assert.Equal(new HashSet<Guid> { _a, _withheld, _underWithheld }, await PositionIdsAsync(_owner));

        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Read);
        Assert.Equal(new HashSet<Guid> { _a }, await PositionIdsAsync(pet));

        // Saving the list the reader saw does not delete what it could not see.
        using (var resaved = await SendRawAsync(HttpMethod.Put, $"/api/v1/items/{_root}/views", PositionsViews(_a), _owner))
        {
            Assert.Equal(HttpStatusCode.OK, resaved.StatusCode);
        }

        Assert.Equal(new HashSet<Guid> { _a, _inFolder }, await PositionIdsAsync(opener));
    }

    [Fact]
    public async Task An_item_reference_is_drawn_beside_a_text_link_with_its_id_and_leaves_when_removed()
    {
        var older = await AddReferenceAsync(_a, _b, "supports");
        var newest = await AddReferenceAsync(_a, _b, "cites");
        var rootToA = await AddReferenceAsync(_root, _a);

        var graph = await GraphAsync(_owner, _root);
        var links = KindedLinks(graph);

        // The text link a to b stays; the two references between the pair collapse to the newest.
        Assert.Contains((_a, _b, "link", (Guid?)null), links);
        Assert.Contains((_a, _b, "reference", (Guid?)newest), links);
        Assert.DoesNotContain(links, link => link.Item4 == older);
        Assert.Contains((_root, _a, "reference", (Guid?)rootToA), links);

        using (var removed = await SendAsync(HttpMethod.Delete, $"/api/v1/items/{_root}/references/{rootToA}", _owner))
        {
            Assert.True(removed.IsSuccessStatusCode, removed.StatusCode.ToString());
        }

        Assert.DoesNotContain(KindedLinks(await GraphAsync(_owner, _root)), link => link.Item3 == "reference" && link.Item1 == _root);
    }

    [Fact]
    public async Task A_reference_to_a_hidden_or_foreign_item_is_not_drawn_and_leaks_nothing()
    {
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var workspace = RawSql.Literal(WorkspaceA);
        var principal = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        await ExecuteAsync($$"""
            INSERT INTO item_reference (id, tenant_id, workspace_id, holder_item_id, target_item_id, created_by, created_at)
            VALUES
                (gen_random_uuid(), {{tenant}}, {{workspace}}, '{{_a}}', '{{_inFolder}}', {{principal}}, now()),
                (gen_random_uuid(), {{tenant}}, {{workspace}}, '{{_inFolder}}', '{{_a}}', {{principal}}, now()),
                (gen_random_uuid(), {{tenant}}, {{workspace}}, '{{_a}}', '{{_otherWorkspace}}', {{principal}}, now()),
                (gen_random_uuid(), {{tenant}}, {{workspace}}, '{{_a}}', '{{_withheld}}', {{principal}}, now()),
                (gen_random_uuid(), {{tenant}}, {{workspace}}, '{{_a}}', '{{_outside}}', {{principal}}, now()),
                (gen_random_uuid(), {{tenant}}, {{workspace}}, '{{_outside}}', '{{_farOutside}}', {{principal}}, now());
            """);

        foreach (var query in new[] { null, "neighbours=true" })
        {
            var text = (await GraphAsync(_owner, _root, query)).GetRawText();
            Assert.DoesNotContain(_inFolder.ToString("D"), text, StringComparison.Ordinal);
            Assert.DoesNotContain(_otherWorkspace.ToString("D"), text, StringComparison.Ordinal);
        }

        var drawn = KindedLinks(await GraphAsync(_owner, _a, "neighbours=true"));
        Assert.Contains((_a, _outside, "reference", (Guid?)drawn.Single(link => link.Item2 == _outside && link.Item3 == "reference").Item4), drawn);
        Assert.DoesNotContain(drawn, link => link.Item2 == _farOutside);
        Assert.Contains(drawn, link => link.Item2 == _withheld && link.Item3 == "reference");

        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Read);
        var petText = (await GraphAsync(pet, _a, "neighbours=true")).GetRawText();
        Assert.DoesNotContain(_withheld.ToString("D"), petText, StringComparison.Ordinal);
        Assert.DoesNotContain(_inFolder.ToString("D"), petText, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_pet_turn_sees_no_withheld_title_or_id_in_the_reference_lists_and_cannot_remove_from_a_withheld_holder()
    {
        var toWithheld = await AddReferenceAsync(_a, _withheld);
        var fromWithheld = await AddReferenceAsync(_withheld, _a);
        var plain = await AddReferenceAsync(_a, _b);
        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Write);

        // The owner sees both; the pet sees only the plain edge.
        using (var all = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_a}/references", _owner))
        {
            Assert.Contains("Withheld", await all.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
        }

        using (var held = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_a}/references", pet))
        {
            var text = await held.Content.ReadAsStringAsync(Cancellation);
            Assert.Equal(HttpStatusCode.OK, held.StatusCode);
            Assert.DoesNotContain("Withheld", text, StringComparison.Ordinal);
            Assert.DoesNotContain(_withheld.ToString("D"), text, StringComparison.Ordinal);
            Assert.Contains(plain.ToString("D"), text, StringComparison.Ordinal);
        }

        using (var by = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_a}/referenced-by", pet))
        {
            var text = await by.Content.ReadAsStringAsync(Cancellation);
            Assert.Equal(HttpStatusCode.OK, by.StatusCode);
            Assert.DoesNotContain(_withheld.ToString("D"), text, StringComparison.Ordinal);
            Assert.DoesNotContain(fromWithheld.ToString("D"), text, StringComparison.Ordinal);
        }

        using (var remove = await SendAsync(HttpMethod.Delete, $"/api/v1/items/{_withheld}/references/{fromWithheld}", pet))
        {
            Assert.Equal(HttpStatusCode.NotFound, remove.StatusCode);
        }

        using var ownerRemove = await SendAsync(HttpMethod.Delete, $"/api/v1/items/{_withheld}/references/{fromWithheld}", _owner);
        Assert.True(ownerRemove.IsSuccessStatusCode, "the reference must have survived the pet's attempt");
        Assert.NotEqual(toWithheld, fromWithheld);
    }

    [Fact]
    public async Task A_reference_between_two_closed_locks_draws_no_edge_until_the_holder_s_lock_is_opened()
    {
        var admin = await AccessTokenAsync("item-graph-two-locks", M0SchemaSeed.Alpha.PrincipalId, admin: true);
        var second = await CreateItemAsync(admin, WorkspaceA, "Second locked folder", _root);
        using (var lockResponse = await SendAsync(HttpMethod.Put, $"/api/v1/items/{second}/lock", admin, new { password = "hunter22" }))
        {
            Assert.True(lockResponse.IsSuccessStatusCode, lockResponse.StatusCode.ToString());
        }

        await ExecuteAsync($$"""
            INSERT INTO item_reference (id, tenant_id, workspace_id, holder_item_id, target_item_id, created_by, created_at)
            VALUES (gen_random_uuid(), {{RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}}, {{RawSql.Literal(WorkspaceA)}}, '{{_folder}}', '{{second}}',
                    {{RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId)}}, now());
            """);
        var fresh = await AccessTokenAsync("item-graph-two-locks-reader", M0SchemaSeed.Alpha.PrincipalId, admin: true);

        using (var closed = await SendAsync(HttpMethod.Get, $"/api/v1/workspaces/{WorkspaceA:D}/graph", fresh))
        {
            Assert.DoesNotContain((_folder, second), Links(JsonDocument.Parse(await closed.Content.ReadAsStringAsync(Cancellation)).RootElement));
        }

        Assert.DoesNotContain((_folder, second), Links(await GraphAsync(fresh, _root)));

        foreach (var id in new[] { _folder, second })
        {
            using var unlock = await SendAsync(HttpMethod.Post, $"/api/v1/items/{id}/unlock", fresh, new { password = "hunter22" });
            Assert.True(unlock.IsSuccessStatusCode, unlock.StatusCode.ToString());
        }

        Assert.Contains((_folder, second), Links(await GraphAsync(fresh, _root)));
        using var opened = await SendAsync(HttpMethod.Get, $"/api/v1/workspaces/{WorkspaceA:D}/graph", fresh);
        Assert.Contains((_folder, second), Links(JsonDocument.Parse(await opened.Content.ReadAsStringAsync(Cancellation)).RootElement));
    }

    [Fact]
    public async Task Sync_pages_list_only_the_graph_positions_the_reader_can_see()
    {
        var opener = await AccessTokenAsync("item-graph-sync-opener", M0SchemaSeed.Alpha.PrincipalId, admin: true);
        using (var unlock = await SendAsync(HttpMethod.Post, $"/api/v1/items/{_folder}/unlock", opener, new { password = "hunter22" }))
        {
            Assert.True(unlock.IsSuccessStatusCode, unlock.StatusCode.ToString());
        }

        using (var saved = await SendRawAsync(HttpMethod.Put, $"/api/v1/items/{_root}/views", PositionsViews(_a, _inFolder), opener))
        {
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        }

        async Task<HashSet<Guid>> SyncedAsync(string bearer, string path)
        {
            using var response = await SendAsync(HttpMethod.Get, $"/api/v1/workspaces/{WorkspaceA:D}/sync/{path}", bearer);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
            var root = body.RootElement.GetProperty("items").EnumerateArray().Single(item => item.GetProperty("id").GetGuid() == _root);
            return root.GetProperty("views").GetProperty("views").EnumerateArray().Single().GetProperty("graph").GetProperty("positions")
                .EnumerateArray().Select(position => position.GetProperty("itemId").GetGuid()).ToHashSet();
        }

        Assert.Equal(new HashSet<Guid> { _a, _inFolder }, await SyncedAsync(opener, "snapshot"));
        Assert.Equal(new HashSet<Guid> { _a }, await SyncedAsync(_owner, "snapshot"));
    }

    private async Task<Guid> AddReferenceAsync(Guid holder, Guid target, string? role = null)
    {
        using var response = await SendAsync(HttpMethod.Post, $"/api/v1/items/{holder}/references", _owner, new { targetItemId = target, role });
        Assert.True(response.IsSuccessStatusCode, response.StatusCode.ToString());
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        await Task.Delay(5, Cancellation);
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private static HashSet<(Guid, Guid, string, Guid?)> KindedLinks(JsonElement graph) =>
        graph.GetProperty("links").EnumerateArray()
            .Select(link => (
                link.GetProperty("sourceId").GetGuid(),
                link.GetProperty("targetId").GetGuid(),
                link.GetProperty("kind").GetString()!,
                link.GetProperty("referenceId").ValueKind == JsonValueKind.Null ? (Guid?)null : link.GetProperty("referenceId").GetGuid()))
            .ToHashSet();

    private static string PositionsViews(params Guid[] items) =>
        "{\"views\":[{\"id\":\"map\",\"name\":\"Map\",\"kind\":\"graph\",\"columns\":[],\"groupOrder\":[],\"sortDescending\":false,\"graph\":{\"positions\":["
        + string.Join(',', items.Select((item, index) => $"{{\"itemId\":\"{item:D}\",\"x\":{index},\"y\":1}}"))
        + "]}}],\"default\":\"map\"}";

    private async Task<HashSet<Guid>> PositionIdsAsync(string bearer)
    {
        using var get = await SendAsync(HttpMethod.Get, $"/api/v1/items/{_root}/views", bearer);
        Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        using var body = JsonDocument.Parse(await get.Content.ReadAsStringAsync(Cancellation));
        var graph = body.RootElement.GetProperty("views").EnumerateArray().Single().GetProperty("graph");
        return graph.TryGetProperty("positions", out var positions)
            ? positions.EnumerateArray().Select(position => position.GetProperty("itemId").GetGuid()).ToHashSet()
            : [];
    }

    private async Task<JsonElement> GraphAsync(string bearer, Guid item, string? query = null)
    {
        using var response = await SendAsync(HttpMethod.Get, $"/api/v1/items/{item}/graph" + (query is null ? string.Empty : "?" + query), bearer);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.Clone();
    }

    private static HashSet<Guid> Nodes(JsonElement graph) =>
        graph.GetProperty("nodes").EnumerateArray().Select(node => node.GetProperty("id").GetGuid()).ToHashSet();

    private static HashSet<(Guid, Guid)> Links(JsonElement graph) =>
        graph.GetProperty("links").EnumerateArray()
            .Select(link => (link.GetProperty("sourceId").GetGuid(), link.GetProperty("targetId").GetGuid()))
            .ToHashSet();

    private async Task ExecuteAsync(string sql)
    {
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, sql);
        }
    }

    private async Task<Guid> CreateItemAsync(string bearer, Guid workspace, string title, Guid? parent = null)
    {
        using var response = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{workspace:D}/items", bearer, new { type = "note", title, parentId = parent });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<string> AccessTokenAsync(string name, Guid principal, bool admin = false)
    {
        await using var work = await _fixture.Application.BeginUnitOfWorkAsync(
            TestTenants.ContextFor(TestTenants.Alpha, TestTenants.AlphaWorkspace, principal),
            Cancellation);
        var result = await work.Resolve<NixDispatcher>().SendAsync<CreateAccessToken, IssuedAccessToken>(
            new CreateAccessToken(name, admin ? [AccessTokenScopes.Read, AccessTokenScopes.Write, AccessTokenScopes.Admin] : [AccessTokenScopes.Read, AccessTokenScopes.Write], 1),
            Cancellation);
        Assert.True(result.IsSuccess, result.IsFailure ? result.Error.Message : string.Empty);
        await work.CommitAsync(Cancellation);
        using var exchange = await _client.PostAsJsonAsync(
            "/public/v1/auth/token",
            new { token = result.Value.Secret },
            Cancellation);
        exchange.EnsureSuccessStatusCode();
        using var body = JsonDocument.Parse(await exchange.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("accessToken").GetString()!;
    }

    private async Task<HttpResponseMessage> SendRawAsync(HttpMethod method, string path, string json, string? bearer = null)
    {
        using var request = new HttpRequestMessage(method, path)
        {
            Content = new StringContent(json, System.Text.Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer ?? _owner);
        return await _client.SendAsync(request, Cancellation);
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

    private sealed class ConfiguredApplicationFactory(Dictionary<string, string?> settings) : WebApplicationFactory<Program>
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
