using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Http;
using Nix.Persistence.Workspaces;

namespace Nix.Features.PetWeb;

/// <summary>A page a pet asks to read.</summary>
/// <param name="Url">A public http or https address without a port.</param>
/// <param name="Approved">A person in the app approved this exact read. Ignored for a pet's own token.</param>
internal sealed record PetWebReadRequest(string Url, bool Approved = false);

/// <summary>A search a pet asks to run.</summary>
/// <param name="Query">What to search for, at most 512 characters.</param>
/// <param name="Approved">A person in the app approved this exact search. Ignored for a pet's own token.</param>
internal sealed record PetWebSearchRequest(string Query, bool Approved = false);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(PetWebReadRequest))]
[JsonSerializable(typeof(PetWebSearchRequest))]
[JsonSerializable(typeof(PetWebPage))]
[JsonSerializable(typeof(PetWebSearchResults))]
internal sealed partial class PetWebJsonContext : JsonSerializerContext;

/// <summary>
/// [SEC] Web reads for pets in chats and threads. Only a person's session or a pet's own turn token may
/// call these, never an access token. The workspace switch (<c>off</c> by default, <c>ask</c> or <c>on</c>)
/// is read here on every call, and only an owner in a signed-in session changes it. With <c>ask</c> the call
/// must carry a person's approval, which a pet's token cannot give, so the app shows the card first.
/// </summary>
internal static class PetWebEndpoints
{
    internal static IEndpointRouteBuilder MapPetWebEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        var group = endpoints.MapGroup("/api/v1/workspaces/{workspaceId:guid}/pets/web").WithTags("Companions")
            .AddEndpointFilter(WorkspaceLocks.ClosedWorkspaceFilter.InvokeAsync)
            .RequireRateLimiting(RateLimitRefusal.QueriesPolicyName);
        group.MapPost("/read", Read).WithName("PetWebRead").WithSummary("Read a public web page as text for a companion")
            .WithDescription("Returns the page text (about 8,000 characters) and its links, marked as untrusted. Needs the workspace switch on, or ask with a person's approval.");
        group.MapPost("/search", Search).WithName("PetWebSearch").WithSummary("Search the web for a companion")
            .WithDescription("Returns result links only, marked as untrusted. Needs the workspace switch on, or ask with a person's approval.");
        return endpoints;
    }

    private static Task<IResult> Read(Guid workspaceId, PetWebReadRequest request, HttpContext http, [FromServices] AccessTokenSessionContext credential,
        [FromServices] WorkspaceAdministrationStore store, [FromServices] PetWebReader reader) =>
        Run(workspaceId, request.Approved, http, credential, store, async () => TypedResults.Json(
            await reader.ReadAsync(request.Url, http.RequestAborted).ConfigureAwait(false), PetWebJsonContext.Default.PetWebPage));

    private static Task<IResult> Search(Guid workspaceId, PetWebSearchRequest request, HttpContext http, [FromServices] AccessTokenSessionContext credential,
        [FromServices] WorkspaceAdministrationStore store, [FromServices] PetWebReader reader) =>
        Run(workspaceId, request.Approved, http, credential, store, async () => TypedResults.Json(
            await reader.SearchAsync(request.Query, http.RequestAborted).ConfigureAwait(false), PetWebJsonContext.Default.PetWebSearchResults));

    private static async Task<IResult> Run(Guid workspaceId, bool approved, HttpContext http, AccessTokenSessionContext credential,
        WorkspaceAdministrationStore store, Func<Task<IResult>> work)
    {
        http.Response.Headers.CacheControl = "no-store";
        if (!credential.IsInteractive && !credential.IsPetTurn)
        {
            return Refuse(http, 403, "pets.web_not_for_tokens", "Not allowed", "Only a person or their companion can read the web through Nix.");
        }

        if (await store.FindForResponseAsync(WorkspaceId.From(workspaceId), http.RequestAborted).ConfigureAwait(false) is not { } workspace)
        {
            return Refuse(http, 404, "workspaces.not_found", "Workspace not found", "No such workspace is visible.");
        }

        if (workspace.PetsReadWeb == "off")
        {
            return Refuse(http, 403, "pets.web_disabled", "Web reading is off", "An owner can let companions read the web in the workspace's sharing settings.");
        }

        if (workspace.PetsReadWeb == "ask" && !(approved && credential.IsInteractive && !credential.IsPetTurn))
        {
            return Refuse(http, 409, "pets.web_approval_required", "Approval needed", "This workspace asks before a companion reads the web. Approve the card in the app.");
        }

        try
        {
            return await work().ConfigureAwait(false);
        }
        catch (PetWebException refusal)
        {
            return Refuse(http, refusal.Code is "blocked" or "invalid" or "unsupported" or "too_large" ? 422 : 502, "pets.web_" + refusal.Code, "Web read refused", refusal.Message);
        }
    }

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult Refuse(HttpContext http, int status, string code, string title, string detail) =>
        TypedResults.Problem(ApiProblem.Create(http, status, code, title, detail));
}
