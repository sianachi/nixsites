using System.Net;
using System.Text.Json.Nodes;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    private async Task<string> PostMessageAsync(string parent, string text)
    {
        var posted = await WriteAsync(HttpMethod.Post, $"{parent}/messages", new { text, to = Array.Empty<Guid>() });
        return $"/api/v1/items/{posted["message"]!["id"]}";
    }

    [Fact]
    public async Task ThreadFromAReplyStaysConnectedAndRespectsMessageOrder()
    {
        var root = await PostMessageAsync(Item, "Top");
        var path = $"{root}/thread";
        await AssertInteractiveOnlyAsync(path);
        var empty = await ReadAsync(path);
        Assert.Empty(empty["replies"]!.AsArray());
        Assert.Empty(empty["turns"]!.AsArray());
        Assert.False(empty["older"]!.GetValue<bool>());

        var one = await PostMessageAsync(root, "One");
        var two = await PostMessageAsync(one, "Two");
        var three = await PostMessageAsync(root, "Three");
        var gap = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Interruption", parentId = (await ReadAsync(root))["id"]!.GetValue<Guid>() });
        var nested = await PostMessageAsync($"/api/v1/items/{gap["id"]}", "Separate");
        var thread = await ReadAsync($"{two}/thread");
        Assert.True(JsonNode.DeepEquals(thread["root"], await ReadAsync(root)));
        Assert.Equal(new[] { one, two, three },
            thread["replies"]!.AsArray().Select(row => $"/api/v1/items/{row!["id"]}").ToArray());
        Assert.Equal("Two", JsonNode.Parse(thread["replies"]![1]!["message"]!.GetValue<string>())!["text"]!.GetValue<string>());
        var separate = await ReadAsync($"{nested}/thread");
        Assert.True(JsonNode.DeepEquals(separate["root"], await ReadAsync(nested)));
        Assert.Empty(separate["replies"]!.AsArray());
        using var otherTenant = await _host.SendAsync(HttpMethod.Get, $"/api/v1/items/{M0SchemaSeed.Beta.ItemId:D}/thread", _session);
        Assert.Equal(HttpStatusCode.NotFound, otherTenant.StatusCode);
        using var notMessage = await _host.SendAsync(HttpMethod.Get, $"{Item}/thread", _session);
        Assert.Equal(HttpStatusCode.NotFound, notMessage.StatusCode);
    }

    [Fact]
    public async Task ThreadDoesNotLeakMessagesThroughAnAncestorLock()
    {
        var root = await PostMessageAsync(Item, "Never disclose");
        var child = await PostMessageAsync(root, "Hidden reply");
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var locked = await _host.SendAsync(HttpMethod.Put, $"{Item}/lock", _session, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        using var response = await _host.SendAsync(HttpMethod.Get, $"{child}/thread", other);
        Assert.Equal(HttpStatusCode.Locked, response.StatusCode);
        Assert.DoesNotContain("Hidden reply", await response.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
        Assert.Single((await ReadAsync($"{child}/thread"))["replies"]!.AsArray());
    }
}
