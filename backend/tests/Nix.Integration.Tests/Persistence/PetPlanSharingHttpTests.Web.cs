using System.Net;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class PetPlanSharingHttpTests
{
    // The workspace switch is read on every call: off refuses, ask wants the person's approval (the card), on runs with none.
    // A loopback address is refused by the egress guard, so a request that gets past the switch answers 422 pets.web_blocked without any network.
    [Theory]
    [Trait("Category", "PetWeb")]
    [InlineData("off", false, HttpStatusCode.Forbidden, "pets.web_disabled")]
    [InlineData("off", true, HttpStatusCode.Forbidden, "pets.web_disabled")]
    [InlineData("ask", false, HttpStatusCode.Conflict, "pets.web_approval_required")]
    [InlineData("ask", true, HttpStatusCode.UnprocessableEntity, "pets.web_blocked")]
    [InlineData("on", false, HttpStatusCode.UnprocessableEntity, "pets.web_blocked")]
    public async Task The_web_read_endpoint_follows_the_workspace_switch(string mode, bool approved, HttpStatusCode status, string code)
    {
        using var worker = new RecordingWorker();
        await using var host = CreateHost(worker);
        var browser = await SignIn(host);
        using (var set = await host.SendAsync(HttpMethod.Put, $"/api/v1/workspaces/{Workspace:D}/agent-policy", browser, new { petsReadWeb = mode }))
        {
            set.EnsureSuccessStatusCode();
        }
        using var read = await host.SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{Workspace:D}/pets/web/read", browser,
            new { url = "http://127.0.0.1/", approved });
        Assert.Equal(status, read.StatusCode);
        Assert.Equal(code, await SiteHttpHost.ProblemCodeAsync(read));
    }
}
