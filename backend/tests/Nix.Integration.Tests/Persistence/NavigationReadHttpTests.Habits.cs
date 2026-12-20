using System.Net;
using System.Text.Json.Nodes;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    [Fact]
    public async Task TrackerBatchPreservesCalendarsProgressAndTheOrderOfRequests()
    {
        var ids = new List<string>();
        foreach (var zone in new[] { "UTC", "America/New_York", "Asia/Tokyo", "Europe/Berlin" })
        {
            var item = await WriteAsync(HttpMethod.Post, $"{Workspace}/items", new { type = "note", title = zone });
            var id = item["id"]!.ToString();
            ids.Add(id);
            var path = $"/api/v1/items/{id}/habit";
            _ = await WriteAsync(HttpMethod.Put, path, new
            {
                frequency = "daily",
                weekdays = Array.Empty<int>(),
                timezone = zone,
                startDate = "2024-01-01",
                target = 2,
                unit = "times",
            });
            _ = await WriteAsync(HttpMethod.Put, $"{path}/check-ins/2024-02-29", new { completed = false, quantity = 1 });
        }

        ids.Add(ids[0]);
        var range = "from=2024-01-01&to=2024-12-31";
        var request = $"{Workspace}/habits?ids={string.Join(',', ids)}&{range}";
        await AssertInteractiveOnlyAsync(request);
        var batch = (await ReadAsync(request))["entries"]!.AsArray();
        Assert.Equal(ids.Count, batch.Count);
        for (var i = 0; i < ids.Count; i++)
        {
            Assert.Equal(ids[i], batch[i]!["habitId"]!.ToString());
            Assert.Null(batch[i]!["error"]);
            var single = await ReadAsync($"/api/v1/items/{ids[i]}/habit?{range}");
            Assert.True(JsonNode.DeepEquals(single, batch[i]!["tracker"]));
        }

        using var undo = await _host.SendAsync(HttpMethod.Delete, $"/api/v1/items/{ids[0]}/habit/check-ins/2024-02-29", _session);
        undo.EnsureSuccessStatusCode();
        var refreshed = (await ReadAsync(request))["entries"]![0]!["tracker"]!;
        Assert.Empty(refreshed["checkIns"]!.AsArray());
    }

    [Fact]
    public async Task TrackersHideClosedOrUnreachableRowsAndBoundTheRangeAndFanout()
    {
        var id = M0SchemaSeed.Alpha.ItemId;
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var path = $"{Workspace}/habits?from=2024-01-01&to=2024-01-30&ids=";
        var before = (await ReadAsync($"{path}{id:D}", other))["entries"]![0]!;
        Assert.Equal("habits.not_configured", before["error"]!.ToString());
        using var locked = await _host.SendAsync(HttpMethod.Put, $"{Item}/lock", _session, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        var rows = (await ReadAsync($"{path}{id:D},{M0SchemaSeed.Beta.ItemId:D},{Guid.NewGuid():D}", other))["entries"]!.AsArray();
        Assert.Equal(3, rows.Count);
        Assert.All(rows, entry =>
        {
            Assert.Null(entry!["tracker"]);
            Assert.Equal("unavailable", entry["error"]!.ToString());
        });

        foreach (var invalid in new[] { path, $"{path}nope", $"{path}{Guid.Empty:D}", $"{path}{string.Join(',', Enumerable.Repeat(id, 51))}",
            $"{Workspace}/habits?ids={id:D}&from=2024-01-01&to=2025-01-01",
            $"{Workspace}/habits?ids={id:D}&from=2024-01-02&to=2024-01-01",
            $"{Workspace}/habits?ids={string.Join(',', Enumerable.Repeat(id, 11))}&from=2024-01-01&to=2024-12-31" })
        {
            using var response = await _host.SendAsync(HttpMethod.Get, invalid, _session);
            Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        }
    }
}
