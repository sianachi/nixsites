using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

/// <summary>Preview, save, conflict and undo through the public structure endpoint and Postgres.</summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class StructureChangesHttpTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private SiteHttpHost _host = null!;
    private string _owner = null!;
    private Guid _folder;
    private Guid _child;
    private string _baseVersion = null!;

    private string Endpoint => $"/api/v1/items/{_folder}/structure-changes";

    private static object Schema(params string[] options) => new
    {
        inherit = true,
        properties = new[] { new { key = "status", label = "Status", type = "select", options, required = false } },
    };

    private static object Original => Schema("To do", "Doing", "Done");

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        _host = SiteHttpHost.Create(fixture);
        _owner = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        _folder = await CreateAsync(M0SchemaSeed.Alpha.ItemId, "Launch plan");
        await DeclareAsync(_folder);
        _child = await CreateAsync(_folder, "Publish guide", "Doing");
        _baseVersion = (await ReadAsync(_folder, "/views"))["version"]!.GetValue<string>();
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    [Fact]
    public async Task A_many_to_one_move_updates_descendants_and_views_and_undo_restores_each_original_value()
    {
        var nested = await CreateAsync(_child, "Edit captions", "To do");
        var shadow = await CreateAsync(_folder, "Independent", "Doing");
        await DeclareAsync(shadow);

        var preview = await ChangeAsync(Merge());
        Assert.False(preview["truncated"]!.GetValue<bool>());
        var row = Assert.Single(preview["items"]!.AsArray(), entry => entry!["id"]!.GetValue<Guid>() == nested);
        Assert.Equal(2, row!["depth"]!.GetValue<int>());
        Assert.Equal("To do", row["before"]!["status"]!.GetValue<string>());
        Assert.Equal("Done", row["after"]!["status"]!.GetValue<string>());
        Assert.Equal("Doing", await StatusAsync(_child));
        Assert.Equal("To do", await StatusAsync(nested));

        var result = await ChangeAsync(Merge(preview["version"]!.GetValue<string>()));
        Assert.Equal("Done", await StatusAsync(_child));
        Assert.Equal("Done", await StatusAsync(nested));
        Assert.Equal("Doing", await StatusAsync(shadow));
        Assert.Equal("board", (await ReadAsync(_folder, "/views"))["default"]!.GetValue<string>());

        using var edit = await _host.SendAsync(HttpMethod.Patch, $"/api/v1/items/{_child}/properties", _owner,
            new { properties = new { memo = "Keep this later edit" } });
        edit.EnsureSuccessStatusCode();
        var undoToken = result["undoToken"]!.GetValue<string>();
        await ChangeAsync(new { undoToken });
        Assert.Equal("Doing", await StatusAsync(_child));
        Assert.Equal("Keep this later edit", (await ReadAsync(_child))["properties"]!["memo"]!.GetValue<string>());
        Assert.Equal("To do", await StatusAsync(nested));
        Assert.Equal("Doing", await StatusAsync(shadow));
        Assert.Equal(_baseVersion, (await ReadAsync(_folder, "/views"))["version"]!.GetValue<string>());
        Assert.Equal(3, (await ReadAsync(_folder, "/schema"))["declared"]![0]!["options"]!.AsArray().Count);
    }

    [Fact]
    public async Task A_rename_prepared_before_apply_cannot_put_back_the_original_property_bag()
    {
        var cancellation = TestContext.Current.CancellationToken;
        await using var writer = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, cancellation);
        var tree = writer.Resolve<IItemTree>();
        var original = await tree.FindAsync(ItemId.From(_child), cancellation);
        Assert.NotNull(original);
        var renamed = ItemProperties.WithTitle(original.Properties, "A later rename");

        var preview = await ChangeAsync(Merge());
        await ChangeAsync(Merge(preview["version"]!.GetValue<string>()));

        Assert.False(await tree.TryUpdatePropertiesAsync(original, renamed,
            TestTenants.AlphaContext.PrincipalId, DateTimeOffset.UtcNow, cancellation));
        await writer.CommitAsync(cancellation);
        Assert.Equal("Done", await StatusAsync(_child));
    }

    [Fact]
    public async Task A_required_fill_preserves_existing_values_and_undo_cannot_overwrite_a_later_edit()
    {
        var empty = await CreateAsync(_folder, "Unassigned status");
        object Fill(string? expectedPreview = null) => new
        {
            baseSchema = Original,
            schema = new
            {
                inherit = true,
                properties = new[]
                {
                    new { key = "status", label = "Status", type = "select", options = new[] { "To do", "Doing", "Done" }, required = true },
                },
            },
            views = new { expectedVersion = _baseVersion, views = Array.Empty<object>() },
            fills = new { status = "To do" },
            apply = expectedPreview is not null,
            expectedPreview,
        };

        var preview = await ChangeAsync(Fill());
        var row = Assert.Single(preview["items"]!.AsArray(), entry => entry!["id"]!.GetValue<Guid>() == empty);
        Assert.Null(row!["before"]!["status"]);
        Assert.Equal("To do", row["after"]!["status"]!.GetValue<string>());
        var result = await ChangeAsync(Fill(preview["version"]!.GetValue<string>()));
        Assert.Equal("Doing", await StatusAsync(_child));
        Assert.Equal("To do", await StatusAsync(empty));

        using var updated = await _host.SendAsync(HttpMethod.Patch, $"/api/v1/items/{empty}/properties", _owner,
            new { properties = new { status = "Done" } });
        updated.EnsureSuccessStatusCode();
        using var stale = await _host.SendAsync(HttpMethod.Post, Endpoint, _owner,
            new { undoToken = result["undoToken"]!.GetValue<string>() });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("Done", await StatusAsync(empty));
        Assert.True((await ReadAsync(_folder, "/schema"))["declared"]![0]!["required"]!.GetValue<bool>());
    }

    [Fact]
    public async Task An_edit_after_preview_refuses_the_whole_change()
    {
        var preview = await ChangeAsync(Merge());
        using var updated = await _host.SendAsync(HttpMethod.Patch, $"/api/v1/items/{_child}/properties", _owner,
            new { properties = new { status = "To do" } });
        updated.EnsureSuccessStatusCode();

        using var stale = await _host.SendAsync(HttpMethod.Post, Endpoint, _owner, Merge(preview["version"]!.GetValue<string>()));
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("To do", await StatusAsync(_child));
        Assert.Equal(_baseVersion, (await ReadAsync(_folder, "/views"))["version"]!.GetValue<string>());
        Assert.Equal(3, (await ReadAsync(_folder, "/schema"))["declared"]![0]!["options"]!.AsArray().Count);
    }

    [Fact]
    public async Task A_closed_branch_is_not_exposed_and_no_partial_migration_can_be_saved()
    {
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var locked = await _host.SendAsync(HttpMethod.Put, $"/api/v1/items/{_child}/lock",
            _owner, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        using var preview = await _host.SendAsync(HttpMethod.Post, Endpoint, other, Merge());
        preview.EnsureSuccessStatusCode();
        using var result = await SiteHttpHost.JsonAsync(preview);
        Assert.True(result.RootElement.GetProperty("truncated").GetBoolean());
        Assert.DoesNotContain("Publish guide", result.RootElement.GetRawText(), StringComparison.Ordinal);
        using var apply = await _host.SendAsync(HttpMethod.Post, Endpoint, other,
            Merge(result.RootElement.GetProperty("version").GetString()));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, apply.StatusCode);
        Assert.Equal("Doing", await StatusAsync(_child));

        using var closed = await _host.SendAsync(HttpMethod.Post, $"/api/v1/items/{_child}/structure-changes", other, Merge());
        Assert.Equal(HttpStatusCode.Locked, closed.StatusCode);
    }

    [Fact]
    public async Task Another_tenant_cannot_preview_the_subtree_or_redeliver_an_undo()
    {
        var stranger = await _host.InteractiveTokenAsync(TestTenants.BetaContext);
        using var denied = await _host.SendAsync(HttpMethod.Post, Endpoint, stranger, Merge());
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
        Assert.DoesNotContain("Publish guide", await denied.Content.ReadAsStringAsync(TestContext.Current.CancellationToken), StringComparison.Ordinal);

        var preview = await ChangeAsync(Merge());
        var applied = await ChangeAsync(Merge(preview["version"]!.GetValue<string>()));
        using var undo = await _host.SendAsync(HttpMethod.Post, Endpoint, stranger,
            new { undoToken = applied["undoToken"]!.GetValue<string>() });
        Assert.Equal(HttpStatusCode.NotFound, undo.StatusCode);
        Assert.Equal("Done", await StatusAsync(_child));
    }

    private object Merge(string? expectedPreview = null) => new
    {
        baseSchema = Original,
        schema = Schema("Done"),
        views = new
        {
            expectedVersion = _baseVersion,
            @default = "board",
            views = new[] { new { id = "board", name = "Launch", kind = "board", groupBy = "status", sortDescending = false } },
        },
        choices = new[] { new { key = "status", from = "Doing", to = "Done" }, new { key = "status", from = "To do", to = "Done" } },
        apply = expectedPreview is not null,
        expectedPreview,
    };

    private async Task DeclareAsync(Guid item)
    {
        using var response = await _host.SendAsync(HttpMethod.Put, $"/api/v1/items/{item}/schema", _owner, Original);
        response.EnsureSuccessStatusCode();
    }

    private async Task<Guid> CreateAsync(Guid parentId, string title, string? status = null)
    {
        using var response = await _host.SendAsync(HttpMethod.Post,
            $"/api/v1/workspaces/{M0SchemaSeed.Alpha.WorkspaceId}/items", _owner,
            new { type = "note", parentId, title, properties = status is null ? null : new { status } });
        response.EnsureSuccessStatusCode();
        using var created = await SiteHttpHost.JsonAsync(response);
        return created.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<JsonObject> ReadAsync(Guid id, string suffix = "")
    {
        using var response = await _host.SendAsync(HttpMethod.Get, $"/api/v1/items/{id}{suffix}", _owner);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonObject>(TestContext.Current.CancellationToken))!;
    }

    private async Task<string> StatusAsync(Guid id) => (await ReadAsync(id))["properties"]!["status"]!.GetValue<string>();

    private async Task<JsonObject> ChangeAsync(object request)
    {
        using var response = await _host.SendAsync(HttpMethod.Post, Endpoint, _owner, request);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return (await response.Content.ReadFromJsonAsync<JsonObject>(TestContext.Current.CancellationToken))!;
    }
}
