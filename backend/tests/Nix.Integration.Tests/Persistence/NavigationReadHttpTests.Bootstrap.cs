using System.Net;
using System.Text.Json.Nodes;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    private const string Bootstrap = "/api/v1/me/bootstrap";

    [Fact]
    public async Task BootstrapIncludesOnlyAPermittedSelectionAndMatchesTheIndividualReads()
    {
        var path = $"{Bootstrap}?workspaceId={TestTenants.AlphaWorkspace:D}";
        await AssertInteractiveOnlyAsync(path);
        var response = await ReadAsync(path);
        foreach (var (section, legacy) in new[]
        {
            ("principal", "/api/v1/me"), ("workspaces", "/api/v1/workspaces"),
            ("bookmarks", "/api/v1/me/bookmarks"), ("uiSettings", "/api/v1/me/ui-settings"),
            ("arrangement", "/api/v1/me/workspace-arrangement"), ("petSettings", "/api/v1/me/pets/settings"),
            ("inbox", "/api/v1/me/notifications"), ("initialWorkspace", $"{Workspace}/open"),
        })
        {
            Assert.True(JsonNode.DeepEquals(response[section], await ReadAsync(legacy)), section);
        }

        Assert.Null((await ReadAsync(Bootstrap))["initialWorkspace"]);
        Assert.Null((await ReadAsync($"{Bootstrap}?workspaceId={TestTenants.BetaWorkspace:D}"))["initialWorkspace"]);
        Assert.Null((await ReadAsync($"{Bootstrap}?workspaceId={Guid.NewGuid():D}"))["initialWorkspace"]);
        using var invalid = await _host.SendAsync(HttpMethod.Get, $"{Bootstrap}?workspaceId=oops", _session);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
    }

    [Fact]
    public async Task AClosedSelectionCannotLeakThroughBootstrap()
    {
        var row = await WriteAsync(HttpMethod.Post, "/api/v1/workspaces", new { name = "Locked selection" });
        var space = $"/api/v1/workspaces/{row["id"]}";
        _ = await WriteAsync(HttpMethod.Post, $"{space}/items", new { type = "note", title = "Invisible content" });
        using var password = await _host.SendAsync(HttpMethod.Put, $"{space}/password", _session,
            new { password = "another test password" });
        password.EnsureSuccessStatusCode();
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var closed = await ReadAsync($"{Bootstrap}?workspaceId={row["id"]}", other);
        Assert.Null(closed["initialWorkspace"]);
        Assert.DoesNotContain("Invisible content", closed.ToJsonString(), StringComparison.Ordinal);
        Assert.True(JsonNode.DeepEquals(closed["workspaces"], await ReadAsync("/api/v1/workspaces", other)));
    }
}
