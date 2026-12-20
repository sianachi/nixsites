using System.Net;
using System.Text.Json.Nodes;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    [Fact]
    public async Task WorkspaceOpenMatchesLegacySummariesAndFirstPageAndIsHumanOnly()
    {
        await AssertInteractiveOnlyAsync($"{Workspace}/open");
        var open = await ReadAsync($"{Workspace}/open");
        Assert.True(JsonNode.DeepEquals(await ReadAsync(Workspace), open["workspace"]));
        Assert.True(JsonNode.DeepEquals(await ReadAsync($"{Workspace}/items?limit=200"), open["roots"]));
        Assert.True(JsonNode.DeepEquals(await ReadAsync($"{Workspace}/templates"), open["templates"]));
        Assert.False(open["templatesDeferred"]!.GetValue<bool>());
        var runs = await ReadAsync($"{Workspace}/pet-runs");
        Assert.Equal(!runs["enabled"]!.GetValue<bool>(), open["petRunsDisabled"]!.GetValue<bool>());

        foreach (var id in new[] { Guid.NewGuid(), TestTenants.BetaWorkspace })
        {
            using var missing = await _host.SendAsync(HttpMethod.Get, $"/api/v1/workspaces/{id:D}/open", _session);
            Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        }
    }

    [Fact]
    public async Task WorkspaceOpenRequiresAnActiveGrantForThisCredential()
    {
        var row = await WriteAsync(HttpMethod.Post, "/api/v1/workspaces", new { name = "Private" });
        var space = $"/api/v1/workspaces/{row["id"]}";
        _ = await WriteAsync(HttpMethod.Post, $"{space}/items", new { type = "note", title = "Protected root" });
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var body = new { password = "a synthetic password" };
        using var password = await _host.SendAsync(HttpMethod.Put, $"{space}/password", _session, body);
        password.EnsureSuccessStatusCode();
        using var closed = await _host.SendAsync(HttpMethod.Get, $"{space}/open", other);
        Assert.Equal(HttpStatusCode.NotFound, closed.StatusCode);
        Assert.DoesNotContain("Protected root", await closed.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
        using var unlock = await _host.SendAsync(HttpMethod.Post, $"{space}/unlock", other, body);
        unlock.EnsureSuccessStatusCode();
        var opened = await ReadAsync($"{space}/open", other);
        Assert.True(JsonNode.DeepEquals(await ReadAsync($"{space}/items?limit=200", other), opened["roots"]));
        Assert.False(opened["petRunsDisabled"]!.GetValue<bool>());
        using var relock = await _host.SendAsync(HttpMethod.Delete, $"{space}/unlock", other);
        relock.EnsureSuccessStatusCode();
        using var denied = await _host.SendAsync(HttpMethod.Get, $"{space}/open", other);
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
    }
}
