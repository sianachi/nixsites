using System.Net;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    [Fact]
    public async Task PathContainsOnlyConnectedActiveLevelsInSiblingOrder()
    {
        var root = M0SchemaSeed.Alpha.ItemId;
        var parent = (await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Folder", parentId = root }))["id"]!.GetValue<Guid>();
        var sibling = (await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Neighbor", parentId = parent }))["id"]!.GetValue<Guid>();
        var leaf = (await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Leaf", parentId = parent }))["id"]!.GetValue<Guid>();
        var path = $"/api/v1/items/{leaf:D}/path";
        await AssertInteractiveOnlyAsync(path);
        var data = await ReadAsync(path);
        Assert.Equal(new[] { root, parent, leaf }, data["path"]!.AsArray().Select(n => n!["id"]!.GetValue<Guid>()).ToArray());
        Assert.False(data["truncated"]!.GetValue<bool>());
        Assert.Equal(new[] { sibling, leaf }, data["siblings"]!.AsArray()
            .Where(n => n!["parentId"]!.GetValue<Guid>() == parent).Select(n => n!["id"]!.GetValue<Guid>()).ToArray());
        Assert.Null(data["nextCursor"]);
        var seq = data["siblings"]![0]!["seq"]!.ToString();
        var rest = await ReadAsync($"{path}?cursor={parent:N}.{seq}");
        Assert.Equal(leaf, rest["siblings"]![0]!["id"]!.GetValue<Guid>());
        using var cursor = await _host.SendAsync(HttpMethod.Get, $"{path}?cursor={Guid.NewGuid():N}.1", _session);
        Assert.Equal(HttpStatusCode.Conflict, cursor.StatusCode);
        using var otherTenant = await _host.SendAsync(HttpMethod.Get, $"/api/v1/items/{M0SchemaSeed.Beta.ItemId:D}/path", _session);
        Assert.Equal(HttpStatusCode.NotFound, otherTenant.StatusCode);
        using var locked = await _host.SendAsync(HttpMethod.Put, $"{Item}/lock", _session, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var denied = await _host.SendAsync(HttpMethod.Get, path, other);
        Assert.Equal(HttpStatusCode.Locked, denied.StatusCode);
        Assert.DoesNotContain("Neighbor", await denied.Content.ReadAsStringAsync(Cancellation), StringComparison.Ordinal);
        Assert.Empty((await ReadAsync($"{Item}/path", other))["siblings"]!.AsArray());
    }
}
