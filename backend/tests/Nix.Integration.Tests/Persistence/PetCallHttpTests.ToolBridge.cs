using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Nix.Features.Pets;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class PetCallHttpTests
{
    private const string GuideToolId = "fixture-guide-tool";
    private const string ApprovedToolResult = "The fixture task is due tomorrow.";

    [Fact]
    public async Task A_call_tool_claim_and_its_result_are_bound_to_the_originating_browser_and_allowed_scope()
    {
        using var worker = CreateToolWorker();
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext);
        var secondBrowser = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var call = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        var root = M0SchemaSeed.Alpha.ItemId;
        var connect = new PetCallRequest("connect", call.CallId, Offer: Offer, WorkspaceAccess: true, RootItemId: root,
            ReadOnly: true, TimeZone: "Pacific/Auckland", Today: new DateOnly(2026, 12, 31));
        foreach (var zone in new[] { "", "UTC\ncontent", new string('a', 65) })
        {
            using var invalid = await SendAsync(host, owner, connect with { TimeZone = zone });
            Assert.Equal(HttpStatusCode.UnprocessableEntity, invalid.StatusCode);
        }
        await CallAsync(host, owner, connect);
        var started = Assert.Single(worker.Requests, entry => entry.Operation == "connect").Body;
        Assert.Equal("Pacific/Auckland", started.GetProperty("timeZone").GetString());
        Assert.Equal("2026-12-31", started.GetProperty("today").GetString());
        var heartbeat = new PetCallRequest("status", call.CallId, WorkspaceAccess: true, RootItemId: root, ReadOnly: true,
            Today: new DateOnly(2027, 1, 1));
        await AssertMissingAsync(host, secondBrowser, heartbeat);
        var asking = await CallAsync(host, owner, heartbeat);
        Assert.Equal("2027-01-01", Assert.Single(worker.Requests, entry => entry.Operation == "status").Body.GetProperty("today").GetString());
        Assert.Equal(GuideToolId, asking.ToolId);

        var prompt = new PetCallRequest("prompt", call.CallId, ToolId: GuideToolId, Content: "427",
            WorkspaceAccess: true, RootItemId: root, ReadOnly: true);
        await AssertMissingAsync(host, secondBrowser, prompt);
        foreach (var invalid in new[] { prompt with { Content = "yes" }, prompt with { Content = "427 approve" },
            prompt with { ClaimId = Guid.NewGuid() }, prompt with { Outcome = "confirmed" } })
        {
            using var rejected = await SendAsync(host, owner, invalid);
            Assert.Equal(HttpStatusCode.UnprocessableEntity, rejected.StatusCode);
        }
        Assert.False((await CallAsync(host, owner, prompt)).Claimed);
        var spoken = Assert.Single(worker.Requests, entry => entry.Operation == "prompt");
        Assert.Equal("427", spoken.Body.GetProperty("code").GetString());
        Assert.Equal(GuideToolId, spoken.Body.GetProperty("toolId").GetString());
        Assert.Equal(root, spoken.Body.GetProperty("rootItemId").GetGuid());

        var claimId = Guid.NewGuid();
        var claim = new PetCallRequest("claim", call.CallId, ToolId: GuideToolId, ClaimId: claimId,
            WorkspaceAccess: true, RootItemId: root, ReadOnly: true);
        await AssertMissingAsync(host, secondBrowser, claim);
        using (var missingClaimId = await SendAsync(host, owner, claim with { ClaimId = null }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, missingClaimId.StatusCode);
        }
        using (var invalidClaimId = await SendAsync(host, owner, claim with { ClaimId = Guid.Empty }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, invalidClaimId.StatusCode);
        }
        using (var outsideScope = await SendAsync(host, owner, claim with { RootItemId = M0SchemaSeed.Beta.ItemId }))
        {
            Assert.Equal(HttpStatusCode.NotFound, outsideScope.StatusCode);
        }
        Assert.DoesNotContain(worker.Requests, entry => entry.Operation == "claim");
        Assert.False((await CallAsync(host, owner, claim with { ReadOnly = false })).Claimed);
        Assert.True((await CallAsync(host, owner, claim)).Claimed);

        var answer = claim with { Operation = "status", Outcome = "confirmed", ToolResult = ApprovedToolResult };
        using (var noClaim = await SendAsync(host, owner, answer with { ClaimId = null }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, noClaim.StatusCode);
        }
        using (var noScope = await SendAsync(host, owner, answer with { WorkspaceAccess = false }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, noScope.StatusCode);
        }
        using (var malformed = await SendAsync(host, owner, answer with { ToolResult = "fixture\0data" }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, malformed.StatusCode);
        }
        await AssertMissingAsync(host, secondBrowser, answer);
        Assert.DoesNotContain(worker.Requests, CarriesToolResult);

        Assert.Equal("active", (await CallAsync(host, owner, answer)).State);
        var forwardedClaim = Assert.Single(worker.Requests, entry => entry.Operation == "claim" && entry.Body.GetProperty("readOnly").GetBoolean());
        Assert.Equal(claimId, forwardedClaim.Body.GetProperty("claimId").GetGuid());
        var forwardedResult = Assert.Single(worker.Requests, CarriesToolResult);
        Assert.Equal(claimId, forwardedResult.Body.GetProperty("claimId").GetGuid());
        Assert.Equal(GuideToolId, forwardedResult.Body.GetProperty("toolId").GetString());
        Assert.Equal(root, forwardedResult.Body.GetProperty("rootItemId").GetGuid());
        Assert.True(forwardedResult.Body.GetProperty("readOnly").GetBoolean());
        Assert.Equal(ApprovedToolResult, forwardedResult.Body.GetProperty("toolResult").GetString());
    }

    [Theory]
    [InlineData("key")]
    [InlineData("workspace")]
    [InlineData("lease")]
    public async Task A_call_stops_before_forwarding_tool_data_after_access_or_lease_is_lost(string fence)
    {
        using var worker = CreateToolWorker();
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, await SeedWorkspaceMemberAsync());
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var call = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        var root = M0SchemaSeed.Alpha.ItemId;
        await CallAsync(host, owner, new("connect", call.CallId, Offer: Offer, WorkspaceAccess: true, RootItemId: root, ReadOnly: true));
        await CallAsync(host, owner, new("status", call.CallId, WorkspaceAccess: true, RootItemId: root, ReadOnly: true));
        var claim = new PetCallRequest("claim", call.CallId, ToolId: GuideToolId, ClaimId: Guid.NewGuid(),
            WorkspaceAccess: true, RootItemId: root, ReadOnly: true);
        Assert.True((await CallAsync(host, owner, claim)).Claimed);

        switch (fence)
        {
            case "key":
                using (var removed = await host.SendAsync(HttpMethod.Delete, Providers + "/openai/key", owner))
                {
                    Assert.Equal(HttpStatusCode.NoContent, removed.StatusCode);
                }
                break;
            case "workspace":
                await ExecuteAsync($"""
                    DELETE FROM workspace_member WHERE workspace_id = {RawSql.Literal(TestTenants.AlphaWorkspace)}
                      AND subject_id = {RawSql.Literal(MemberId)}
                    """);
                break;
            case "lease":
                await ExecuteAsync($"""
                    UPDATE pet_call SET lease_until = now() - interval '1 second' WHERE id = {RawSql.Literal(call.CallId!.Value)}
                    """);
                break;
        }

        var response = await CallAsync(host, owner, claim with { Operation = "status", Outcome = "confirmed", ToolResult = ApprovedToolResult });
        Assert.Equal("closed", response.State);
        Assert.DoesNotContain(worker.Requests, CarriesToolResult);
        Assert.Single(worker.Requests, entry => entry.Operation == "end");
    }

    private static bool CarriesToolResult(WorkerRequest entry) =>
        entry.Body.TryGetProperty("toolResult", out var toolResult) && toolResult.ValueKind == JsonValueKind.String;

    private static CallWorker CreateToolWorker() => new()
    {
        RespondToTool = entry =>
        {
            object? payload = entry.Operation switch
            {
                "prompt" => new { state = "active" },
                "claim" => new { state = "active", claimed = entry.Body.GetProperty("readOnly").GetBoolean() },
                "status" when CarriesToolResult(entry) => new { state = "active" },
                "status" => new { state = "active", toolId = GuideToolId, arguments = "{\"intent\":\"read\"}" },
                _ => null,
            };
            return payload is null ? null : new(HttpStatusCode.OK) { Content = JsonContent.Create(payload) };
        },
    };
}
