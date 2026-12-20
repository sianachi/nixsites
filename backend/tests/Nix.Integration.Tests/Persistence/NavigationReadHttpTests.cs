using System.Net;
using System.Text.Json.Nodes;
using Nix.Domain.Identity;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed partial class NavigationReadHttpTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private static string Item => $"/api/v1/items/{M0SchemaSeed.Alpha.ItemId:D}";
    private static string Workspace => $"/api/v1/workspaces/{TestTenants.AlphaWorkspace:D}";
    private SiteHttpHost _host = null!;
    private string _session = null!;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        _host = SiteHttpHost.Create(fixture);
        _session = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
    }

    public ValueTask DisposeAsync() => _host.DisposeAsync();

    private async Task<JsonNode> ReadAsync(string path, string? session = null)
    {
        using var result = await _host.SendAsync(HttpMethod.Get, path, session ?? _session);
        result.EnsureSuccessStatusCode();
        return JsonNode.Parse(await result.Content.ReadAsStringAsync(Cancellation))!;
    }

    private async Task<JsonNode> WriteAsync(HttpMethod method, string path, object body)
    {
        using var result = await _host.SendAsync(method, path, _session, body);
        result.EnsureSuccessStatusCode();
        return JsonNode.Parse(await result.Content.ReadAsStringAsync(Cancellation))!;
    }

    private async Task AssertInteractiveOnlyAsync(string path)
    {
        using var anonymous = await _host.Client.GetAsync(new Uri(path, UriKind.Relative), Cancellation);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        var token = await _host.TokenAsync(TestTenants.AlphaContext, [AccessTokenScopes.Read, AccessTokenScopes.Write]);
        var pet = _host.PetTurnToken(TestTenants.AlphaContext);
        foreach (var credential in new[] { token, pet })
        {
            foreach (var target in new[] { path, path.Replace("?", "/?", StringComparison.Ordinal) + (path.Contains('?', StringComparison.Ordinal) ? "" : "/") })
            {
                using var denied = await _host.SendAsync(HttpMethod.Get, target, credential);
                Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            }
        }
    }

    [Fact]
    public async Task OpenItemMatchesEachPublicProjectionAndRequiresAnInteractiveSession()
    {
        var note = await WriteAsync(HttpMethod.Post, $"{Workspace}/items", new { type = "note", title = "Parent" });
        var parent = note["id"]!.GetValue<Guid>();
        var root = $"/api/v1/items/{parent:D}";
        await WriteAsync(HttpMethod.Put, $"{root}/settings", new { comments = true });
        await AssertInteractiveOnlyAsync($"{root}/open");
        _ = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Child", parentId = parent });
        _ = await WriteAsync(HttpMethod.Post, $"{root}/comments", new { body = "Review this", anchor = new { quote = "marker" } });
        var open = await ReadAsync($"{root}/open");
        foreach (var (field, url) in new[]
        {
            ("item", root), ("schema", $"{root}/schema"), ("lock", $"{root}/lock"), ("views", $"{root}/views"),
            ("children", $"{Workspace}/items?parentId={parent:D}&limit=200"),
            ("comments", $"{root}/comments"),
        })
        {
            Assert.True(JsonNode.DeepEquals(open[field], await ReadAsync(url)), field);
        }

        var links = await ReadAsync($"{root}/backlinks");
        Assert.Equal(links["backlinks"]!.AsArray().Count, open["backlinks"]!["count"]!.GetValue<int>());
        Assert.True(JsonNode.DeepEquals(links["truncated"], open["backlinks"]!["truncated"]));
        Assert.False(open["commentsDeferred"]!.GetValue<bool>());
        Assert.Null(open["body"]);
        using var otherTenant = await _host.SendAsync(HttpMethod.Get, $"/api/v1/items/{M0SchemaSeed.Beta.ItemId:D}/open", _session);
        Assert.Equal(HttpStatusCode.NotFound, otherTenant.StatusCode);
        using var missing = await _host.SendAsync(HttpMethod.Get, $"/api/v1/items/{Guid.NewGuid():D}/open", _session);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }

    [Fact]
    public async Task ClosedItemReturnsOnlyVisibleMetadataAndHidesEverythingUnderIt()
    {
        var child = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Under lock", parentId = M0SchemaSeed.Alpha.ItemId });
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var locked = await _host.SendAsync(HttpMethod.Put, $"{Item}/lock", _session, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        var closed = await ReadAsync($"{Item}/open", other);
        Assert.True(closed["lock"]!["locked"]!.GetValue<bool>());
        Assert.Null(closed["lock"]!["unlockedUntil"]);
        foreach (var section in new[] { "children", "schema", "views", "comments", "backlinks" })
        {
            Assert.Null(closed[section]);
        }

        var path = $"/api/v1/items/{child["id"]}/open";
        using var refused = await _host.SendAsync(HttpMethod.Get, path, other);
        Assert.Equal(HttpStatusCode.Locked, refused.StatusCode);
        Assert.DoesNotContain("Under lock", await refused.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
        Assert.Equal("Under lock", (await ReadAsync(path))["item"]!["title"]!.GetValue<string>());
    }

    [Fact]
    public async Task CommentsOffAndDeferredSnapshotsAreDistinctAndNeverAdvanceTheWatchEarly()
    {
        var note = await WriteAsync(HttpMethod.Post, $"{Workspace}/items", new { type = "note", title = "Comments" });
        var root = $"/api/v1/items/{note["id"]}";
        await WriteAsync(HttpMethod.Put, $"{root}/settings", new { comments = false });
        var off = await ReadAsync($"{root}/open");
        Assert.False(off["commentsDeferred"]!.GetValue<bool>());
        Assert.True(JsonNode.DeepEquals(off["comments"], await ReadAsync($"{root}/comments")));
        Assert.False(off["comments"]!["enabled"]!.GetValue<bool>());

        await WriteAsync(HttpMethod.Put, $"{root}/settings", new { comments = true });
        for (var i = 0; i < 4; i++)
        {
            _ = await WriteAsync(HttpMethod.Post, $"{root}/comments", new { body = new string('x', 9_000) });
        }

        using var result = await _host.SendAsync(HttpMethod.Get, $"{root}/open", _session);
        result.EnsureSuccessStatusCode();
        Assert.True(result.Headers.CacheControl?.NoStore);
        var open = JsonNode.Parse(await result.Content.ReadAsStringAsync(Cancellation))!;
        Assert.True(open["commentsDeferred"]!.GetValue<bool>());
        Assert.Null(open["comments"]);
        Assert.Equal(4, (await ReadAsync($"{root}/comments"))["threads"]!.AsArray().Count);
    }
}
