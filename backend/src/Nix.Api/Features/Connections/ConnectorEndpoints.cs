using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Connections;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.BrowserAuth;
using Nix.Http;
using Nix.Persistence.Connections;

namespace Nix.Features.Connections;

internal static class ConnectorEndpoints
{
    internal static void AddPetConnections(this IServiceCollection services)
    {
        services.AddScoped<IConnectorStore, ConnectorStore>();
    }

    internal static void MapPetConnections(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/v1/workspaces/{workspaceId:guid}/pet-connections").WithTags("Companion Connections");
        group.MapGet("", List).WithName("ListPetConnections").WithSummary("List the owner’s scoped companion connections.");
        group.MapDelete("/{connectionId:guid}", Disconnect).WithName("DisconnectPetConnection").WithSummary("Revoke a companion connection in Nix.")
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
    }

    internal static bool Enabled(IConfiguration config, WorkspaceId workspace)
    {
        return config.GetValue<bool>("Nix:PetRuns:Enabled")
            && config.GetSection("Nix:PetRuns:AllowedWorkspaces").GetChildren()
                .Any(entry => Guid.TryParse(entry.Value, out var id) && id == workspace.Value);
    }

    private static async Task<Results<Ok<ConnectorList>, ProblemHttpResult>> List(
        Guid workspaceId, HttpContext http, [FromServices] BrowserAccess browser,
        [FromServices] IPermissionResolver permissions, [FromServices] IConnectorStore store, [FromServices] IConfiguration config)
    {
        NoStore(http);
        var token = http.RequestAborted;
        var workspace = WorkspaceId.From(workspaceId);
        if (await browser.VerifyAsync(http, requireOrigin: false).ConfigureAwait(false) is null
            || !await permissions.CanManageWorkspaceAsync(workspace, token).ConfigureAwait(false))
        {
            return Problem(http, ConnectorErrors.Missing());
        }
        var rows = await store.ListAsync(workspace, token).ConfigureAwait(false);
        return TypedResults.Ok(new ConnectorList(Enabled(config, workspace),
            [.. rows.Select(row => new ConnectorConnection(row.Id, row.Provider, row.ResourceKind, row.ResourceId, row.Actions, row.Revision))]));
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> Disconnect(
        Guid workspaceId, Guid connectionId, HttpContext http, [FromServices] BrowserAccess browser,
        [FromServices] IPermissionResolver permissions, [FromServices] IConnectorStore store)
    {
        NoStore(http);
        var workspace = WorkspaceId.From(workspaceId);
        var token = http.RequestAborted;
        if (await browser.VerifyAsync(http, requireOrigin: true).ConfigureAwait(false) is null
            || !await permissions.CanManageWorkspaceAsync(workspace, token).ConfigureAwait(false)
            || !await store.DisconnectAsync(workspace, connectionId, token).ConfigureAwait(false))
        {
            return Problem(http, ConnectorErrors.Missing());
        }
        return TypedResults.NoContent();
    }

    private static ProblemHttpResult Problem(HttpContext http, NixError error) =>
        TypedResults.Problem(ApiProblem.Create(http, StatusCodes.Status404NotFound, error.Code, "Connection unavailable", error.Message));

    private static void NoStore(HttpContext http) => http.Response.Headers.CacheControl = "no-store";
}
