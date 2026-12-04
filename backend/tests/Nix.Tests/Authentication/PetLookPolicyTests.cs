using Microsoft.AspNetCore.Http;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;

namespace Nix.Tests.Authentication;

/// <summary>[SEC] What the look token (a 60-second, workspace-bound read credential the browser worker draws one view with) may call.</summary>
public sealed class PetLookPolicyTests
{
    private static readonly Guid Workspace = Guid.Parse("33333333-3333-4333-8333-333333333333");
    private static readonly TenantId Tenant = TenantId.From(Guid.Parse("11111111-1111-4111-8111-111111111111"));
    private static readonly PrincipalId Principal = PrincipalId.From(Guid.Parse("22222222-2222-4222-8222-222222222222"));
    private const string Item = "/api/v1/items/55555555-5555-4555-8555-555555555555";

    [Theory]
    [InlineData("GET", Item)]
    [InlineData("GET", Item + "/views")]
    [InlineData("GET", Item + "/schema")]
    [InlineData("GET", Item + "/query")]
    [InlineData("GET", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333")]
    [InlineData("GET", "/api/v1/workspaces")]
    [InlineData("POST", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333/query")]
    [InlineData("POST", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333/query/aggregate")]
    [InlineData("GET", "/api/v1/me")]
    public void It_reaches_what_drawing_a_view_needs(string method, string path) =>
        Assert.True(PetTurnPolicy.Allows(Request(method, path), Token()));

    [Theory]
    [InlineData("PATCH", Item)]
    [InlineData("DELETE", Item)]
    [InlineData("PUT", Item + "/views")]
    [InlineData("POST", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333/items")]
    [InlineData("POST", Item + "/move")]
    [InlineData("POST", "/api/v1/search/mentions")]
    public void It_can_never_pass_a_write(string method, string path) =>
        Assert.False(PetTurnPolicy.Allows(Request(method, path), Token()));

    [Theory]
    [InlineData("GET", "/api/v1/workspaces/44444444-4444-4444-8444-444444444444")]
    [InlineData("GET", "/api/v1/workspaces/44444444-4444-4444-8444-444444444444/items")]
    [InlineData("POST", "/api/v1/workspaces/44444444-4444-4444-8444-444444444444/query")]
    public void It_is_refused_another_workspace(string method, string path) =>
        Assert.False(PetTurnPolicy.Allows(Request(method, path), Token()));

    [Theory]
    [InlineData("GET", "/api/v1/me/tokens")]
    [InlineData("GET", "/api/v1/me/security")]
    [InlineData("GET", "/api/v1/me/pets/settings")]
    [InlineData("GET", "/api/v1/tenant/people")]
    [InlineData("GET", "/api/v1/tenant/settings")]
    [InlineData("GET", "/api/v1/exports/formats")]
    [InlineData("GET", "/api/v1/exports/11111111-1111-4111-8111-111111111111/download")]
    [InlineData("GET", "/api/v1/imports/11111111-1111-4111-8111-111111111111")]
    [InlineData("GET", "/api/v1/sites/operators")]
    [InlineData("GET", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333/members")]
    [InlineData("GET", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333/chats")]
    [InlineData("GET", "/api/v1/workspaces/33333333-3333-4333-8333-333333333333/invitations")]
    [InlineData("GET", Item + "/body")]
    [InlineData("GET", Item + "/file/download")]
    [InlineData("GET", Item + "/file")]
    [InlineData("GET", Item + "/look")]
    [InlineData("POST", "/auth/session")]
    [InlineData("POST", "/public/v1/auth/token")]
    public void It_is_refused_every_route_outside_the_list(string method, string path) =>
        Assert.False(PetTurnPolicy.Allows(Request(method, path), Token()));

    private static ValidatedPetTurnToken Token() =>
        new(Tenant, Principal, Guid.NewGuid(), PetTurnMode.Read, LookWorkspace: Workspace);

    private static HttpRequest Request(string method, string path)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = method;
        context.Request.Path = path;
        return context.Request;
    }

}
