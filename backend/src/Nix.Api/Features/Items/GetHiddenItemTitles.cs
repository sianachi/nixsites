using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Items;

namespace Nix.Features.Items;

internal sealed record GetHiddenItemTitles(WorkspaceId WorkspaceId, string? Ids) : IQuery<Result<HiddenItemTitlesResponse>>;

internal sealed record HiddenTitle(Guid Id, string? Title, bool Retryable);
internal sealed record HiddenItemTitlesResponse(IReadOnlyList<HiddenTitle> Entries);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetHiddenItemTitlesHandler(
    IPermissionResolver permissions, IWorkspaceReadValidation validation, HiddenTitleStore store)
    : IQueryHandler<GetHiddenItemTitles, Result<HiddenItemTitlesResponse>>
{
    public async ValueTask<Result<HiddenItemTitlesResponse>> HandleAsync(
        GetHiddenItemTitles query, CancellationToken cancellationToken)
    {
        var ids = NavigationIds.Parse(query.Ids);
        if (ids is null)
        {
            return Result.Failure<HiddenItemTitlesResponse>(
                new NixError("items.invalid_ids", "Supply 1 to 50 comma-separated item identifiers."));
        }

        if (!await permissions.CanReadWorkspaceAsync(query.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        // A preference can outlive a move. GetItem reads a moved id only if the
        // caller can still read the destination. Never return that destination.
        var workspaces = await permissions.ReadableWorkspacesAsync(cancellationToken).ConfigureAwait(false);
        var byId = await store.ReadAsync(ids, workspaces, cancellationToken).ConfigureAwait(false);
        if (!await validation.RecheckAsync(query.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        HiddenTitle Entry(ItemId id)
        {
            var visible = byId.TryGetValue(id, out var title);
            return new HiddenTitle(id.Value, title, visible && title is null);
        }

        return Result.Success(new HiddenItemTitlesResponse([.. ids.Select(Entry)]));
    }

    private static Result<HiddenItemTitlesResponse> Missing() =>
        Result.Failure<HiddenItemTitlesResponse>(WorkspaceErrors.NotFound());
}

internal static class GetHiddenItemTitlesEndpoint
{
    internal static async Task<Results<Ok<HiddenItemTitlesResponse>, ProblemHttpResult>> Handle(
        Guid workspaceId, HttpContext context, [FromServices] NixDispatcher dispatcher, string? ids = null)
    {
        var result = await dispatcher.QueryAsync<GetHiddenItemTitles, Result<HiddenItemTitlesResponse>>(
            new GetHiddenItemTitles(WorkspaceId.From(workspaceId), ids), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<HiddenItemTitlesResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => TypedResults.Problem(
                ApiProblem.Create(context, error.Code == "items.invalid_ids" ? 422 : 404, error)));
    }
}
