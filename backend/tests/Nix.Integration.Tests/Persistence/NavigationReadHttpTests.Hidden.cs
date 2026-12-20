using System.Net;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    [Fact]
    public async Task AClosedAncestorIsRetryableWhileReferenceResolutionReportsItMissing()
    {
        var child = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Do not disclose", parentId = M0SchemaSeed.Alpha.ItemId });
        var id = child["id"]!.GetValue<Guid>();
        var path = $"{Workspace}/hidden-item-titles?ids={id:D},{M0SchemaSeed.Alpha.ItemId:D},{Guid.NewGuid():D},{id:D},{M0SchemaSeed.Beta.ItemId:D}";
        await AssertInteractiveOnlyAsync(path);
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var locked = await _host.SendAsync(HttpMethod.Put, $"{Item}/lock", _session, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        using var legacy = await _host.SendAsync(HttpMethod.Get, $"/api/v1/items/{id:D}", other);
        Assert.Equal(HttpStatusCode.Locked, legacy.StatusCode);
        var references = await ReadAsync($"/api/v1/search/references?ids={id:D}", other);
        Assert.False(references["references"]![0]!["readable"]!.GetValue<bool>());
        var rows = (await ReadAsync(path, other))["entries"]!.AsArray();
        Assert.Equal(5, rows.Count);
        Assert.DoesNotContain("Do not disclose", rows.ToJsonString(), StringComparison.Ordinal);
        Assert.True(rows[0]!["retryable"]!.GetValue<bool>());
        Assert.Null(rows[0]!["title"]);
        Assert.Equal((await ReadAsync(Item, other))["title"]!.ToString(), rows[1]!["title"]!.ToString());
        Assert.True(System.Text.Json.Nodes.JsonNode.DeepEquals(rows[0], rows[3]));
        foreach (var index in new[] { 2, 4 })
        {
            Assert.Null(rows[index]!["title"]);
            Assert.False(rows[index]!["retryable"]!.GetValue<bool>());
        }
        Assert.Equal("Do not disclose", (await ReadAsync(path))["entries"]![0]!["title"]!.ToString());
    }

    [Fact]
    public async Task APreferenceOutsideTheOriginalWorkspaceIsCheckedInTheCurrentDestination()
    {
        var workspace = await WriteAsync(HttpMethod.Post, "/api/v1/workspaces", new { name = "Other" });
        var moved = await WriteAsync(HttpMethod.Post, $"/api/v1/workspaces/{workspace["id"]}/items",
            new { type = "note", title = "Now elsewhere" });
        var result = await ReadAsync($"{Workspace}/hidden-item-titles?ids={moved["id"]}");
        var entry = result["entries"]![0]!.AsObject();
        Assert.Equal("Now elsewhere", entry["title"]!.ToString());
        Assert.False(entry.ContainsKey("workspaceId"));
        Assert.False(entry.ContainsKey("parentId"));
        using var oversized = await _host.SendAsync(HttpMethod.Get,
            $"{Workspace}/hidden-item-titles?ids={string.Join(',', Enumerable.Repeat(M0SchemaSeed.Alpha.ItemId, 51))}", _session);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, oversized.StatusCode);
    }
}
