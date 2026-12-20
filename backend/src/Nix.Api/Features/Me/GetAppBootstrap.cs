using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Contracts;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Bookmarks;
using Nix.Features.BrowserAuth;
using Nix.Features.Notifications;
using Nix.Features.Pets;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Workspaces;

namespace Nix.Features.CurrentUser;

internal sealed record GetAppBootstrap(WorkspaceId? Selected, bool CanCheckRuns)
    : IQuery<Result<AppBootstrapResponse>>;

internal sealed record AppBootstrapResponse(
    CurrentPrincipalResponse Principal,
    CursorPage<WorkspaceResponse> Workspaces,
    UiSettingsResponse UiSettings,
    PetSettingsResponse PetSettings,
    WorkspaceArrangementResponse Arrangement,
    ShelfResponse? Bookmarks,
    NotificationsPageResponse Inbox,
    WorkspaceOpenResponse? InitialWorkspace);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetAppBootstrapHandler(
    NixDispatcher dispatcher, CurrentPrincipalProjection profile, IBookmarkShelf bookmarks,
    IWorkspaceReadValidation validation)
    : IQueryHandler<GetAppBootstrap, Result<AppBootstrapResponse>>
{
    private const int BookmarkLimit = 128;

    public async ValueTask<Result<AppBootstrapResponse>> HandleAsync(
        GetAppBootstrap query, CancellationToken cancellationToken)
    {
        var caller = await profile.ReadAsync(cancellationToken).ConfigureAwait(false);
        if (caller.IsFailure)
        {
            return Result.Failure<AppBootstrapResponse>(caller.Error);
        }

        const int limit = CursorPaging.DefaultLimit;
        var rows = await dispatcher.QueryAsync<ListWorkspaces, IReadOnlyList<WorkspaceSnapshot>>(
            new ListWorkspaces(null, null, limit + 1), cancellationToken).ConfigureAwait(false);
        var workspaces = ListWorkspacesEndpoint.Page(rows, limit);
        var ui = await dispatcher.QueryAsync<GetUiSettings, UiSettingsResponse>(
            new(), cancellationToken).ConfigureAwait(false);
        var pets = await dispatcher.QueryAsync<GetPetSettings, PetSettingsResponse>(
            new(), cancellationToken).ConfigureAwait(false);
        var arrangement = await dispatcher.QueryAsync<GetWorkspaceArrangement, WorkspaceArrangementResponse>(
            new(), cancellationToken).ConfigureAwait(false);
        var inbox = await dispatcher.QueryAsync<GetNotifications, NotificationsPageResponse>(
            new(null, false), cancellationToken).ConfigureAwait(false);

        ShelfResponse? shelf = null;
        if (await bookmarks.CountAsync(cancellationToken).ConfigureAwait(false) <= BookmarkLimit)
        {
            var result = await dispatcher.QueryAsync<GetShelf, Result<ShelfResults>>(
                new(), cancellationToken).ConfigureAwait(false);
            if (result.IsFailure)
            {
                return Result.Failure<AppBootstrapResponse>(result.Error);
            }
            if (result.Value.Items.Count <= BookmarkLimit)
            {
                shelf = GetShelfEndpoint.ToResponse(result.Value);
            }
        }

        // A missing, unlisted or closed selection takes the normal workspace
        // selection/password path. Do not probe arbitrary supplied identifiers.
        WorkspaceOpenResponse? initial = null;
        if (query.Selected is { } id && rows.Take(limit).Any(row =>
            row.Id == id && row.PendingInvitationId is null && !row.Closed && row.LifecycleState == "active"))
        {
            var open = await dispatcher.QueryAsync<GetWorkspaceOpen, Result<WorkspaceOpenResponse>>(
                new(id, query.CanCheckRuns), cancellationToken).ConfigureAwait(false);
            if (!open.IsFailure)
            {
                initial = open.Value;
            }
        }

        var latest = await dispatcher.QueryAsync<ListWorkspaces, IReadOnlyList<WorkspaceSnapshot>>(
            new ListWorkspaces(null, null, limit + 1), cancellationToken).ConfigureAwait(false);
        if (!rows.Select(Access).SequenceEqual(latest.Select(Access))
            || !await validation.RecheckAsync(null, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<AppBootstrapResponse>(WorkspaceErrors.NotFound());
        }

        static (WorkspaceId, Guid?, bool, bool, bool, bool, string) Access(WorkspaceSnapshot row) =>
            (row.Id, row.PendingInvitationId, row.Closed, row.CanManageMembers, row.CanRename, row.CanLeave, row.LifecycleState);

        return Result.Success(new AppBootstrapResponse(
            caller.Value, workspaces, ui, pets, arrangement, shelf, inbox, initial));
    }
}

internal static class GetAppBootstrapEndpoint
{
    internal static async Task<Results<Ok<AppBootstrapResponse>, ProblemHttpResult>> Handle(
        HttpContext context, [FromServices] NixDispatcher dispatcher, [FromServices] BrowserAccess browser,
        Guid? workspaceId = null)
    {
        var selected = workspaceId is { } id && id != Guid.Empty ? WorkspaceId.From(id) : (WorkspaceId?)null;
        var canCheckRuns = selected is not null
            && await GetWorkspaceOpenEndpoint.CanCheckRunsAsync(context, browser).ConfigureAwait(false);
        var result = await dispatcher.QueryAsync<GetAppBootstrap, Result<AppBootstrapResponse>>(
            new GetAppBootstrap(selected, canCheckRuns), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<AppBootstrapResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => TypedResults.Problem(MeEndpoints.Problem(context, error)));
    }
}
