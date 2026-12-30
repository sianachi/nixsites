using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Contracts;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Collaboration;
using Nix.Features.Comments;
using Nix.Features.Locks;
using Nix.Features.Properties;
using Nix.Features.Search;
using Nix.Features.Views;
using Nix.Messaging;

namespace Nix.Features.Items;

internal sealed record GetItemOpen(ItemId ItemId) : IQuery<Result<ItemOpenResponse>>;

internal sealed record BacklinkSummaryResponse(int Count, bool Truncated);

/// <summary>
/// One authorized item and its first page. A closed lock withholds the protected sections.
/// CommentsDeferred means the full list is needed before starting the revision watch.
/// </summary>
internal sealed record ItemOpenResponse(
    ItemResponse Item,
    ItemLockResponse Lock,
    CursorPage<ItemResponse>? Children,
    EffectiveSchemaResponse? Schema,
    ContainerViewsResponse? Views,
    BacklinkSummaryResponse? Backlinks,
    CommentsResponse? Comments,
    bool CommentsDeferred,
    VisitSummary? Activity = null);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetItemOpenHandler(
    NixDispatcher dispatcher,
    IItemTree tree,
    IItemLocks locks,
    ISchemaResolver schemas,
    IItemSearch search,
    IPermissionResolver permissions,
    IWorkspaceReadValidation validation,
    CommentHandler thread,
    INoteComments comments) : IQueryHandler<GetItemOpen, Result<ItemOpenResponse>>
{
    private const int CommentLimit = 128;
    private const int CommentTextLimit = 32 * 1024;

    public async ValueTask<Result<ItemOpenResponse>> HandleAsync(GetItemOpen query, CancellationToken cancellationToken)
    {
        var id = query.ItemId;
        var existing = await dispatcher.QueryAsync<GetItem, Result<Item>>(
            new GetItem(id), cancellationToken).ConfigureAwait(false);
        if (existing.IsFailure)
        {
            return Result.Failure<ItemOpenResponse>(existing.Error);
        }

        var item = existing.Value;
        var gate = await locks.GetStateAsync(id, cancellationToken).ConfigureAwait(false);
        ItemOpenResponse response;
        if (gate.Locked && gate.UnlockedUntil is null)
        {
            var row = await ItemProjection.SingleAsync(item, dispatcher, tree, cancellationToken).ConfigureAwait(false);
            response = new ItemOpenResponse(row, LockMapping.ToResponse(gate), null, null, null, null, null, false);
        }
        else
        {
            // GetItem established an active visible path, membership and workspace grant.
            // Check the body grant before any protected data, then recheck both at exit.
            if (!await locks.MayReadBodyAsync(id, cancellationToken).ConfigureAwait(false))
            {
                return Result.Failure<ItemOpenResponse>(ItemErrors.Locked($"Item {id} is locked. Unlock it to see what is inside."));
            }

            var sections = await SectionsAsync(item, gate, cancellationToken).ConfigureAwait(false);
            if (sections.IsFailure)
            {
                return sections;
            }

            response = sections.Value;
        }

        // A read-committed transaction can span a move, membership change or grant expiry.
        // Discard the projection if its scope changed while its sections were being read.
        var current = await dispatcher.QueryAsync<GetItem, Result<Item>>(
            new GetItem(id), cancellationToken).ConfigureAwait(false);
        if (current.IsFailure)
        {
            return Result.Failure<ItemOpenResponse>(current.Error);
        }

        if (current.Value.WorkspaceId != item.WorkspaceId || current.Value.ParentId != item.ParentId
            || !await validation.RecheckAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<ItemOpenResponse>(ItemErrors.NotFound($"No item {id} is visible."));
        }

        var latest = await locks.GetStateAsync(id, cancellationToken).ConfigureAwait(false);
        if (latest != gate || (response.Children is not null && !await locks.MayReadBodyAsync(id, cancellationToken).ConfigureAwait(false)))
        {
            return Result.Failure<ItemOpenResponse>(ItemErrors.Locked($"Item {id} changed its lock. Check the lock again."));
        }

        return Result.Success(response);
    }

    private async ValueTask<Result<ItemOpenResponse>> SectionsAsync(
        Item item, ItemLockState gate, CancellationToken cancellationToken)
    {
        var id = item.Id;
        const int limit = ListItemsHandler.MaximumPageSize;
        var page = await tree.ListChildrenAsync(item.WorkspaceId, id, false, null, limit, cancellationToken)
            .ConfigureAwait(false);
        var effective = await schemas.ResolveForItemAsync(id, cancellationToken).ConfigureAwait(false);
        var schema = GetEffectiveSchemaHandler.Project(item, effective);
        var (row, children) = await ItemProjection.WithPageAsync(
            item, page, limit, effective, dispatcher, tree, cancellationToken).ConfigureAwait(false);
        var views = await GetContainerViewsHandler.ProjectAsync(
            item, schemas, search, permissions, cancellationToken, effective).ConfigureAwait(false);
        var links = await dispatcher.QueryAsync<GetBacklinks, Result<BacklinkResults>>(
            new GetBacklinks(id, GetBacklinksHandler.DefaultLimit), cancellationToken).ConfigureAwait(false);
        if (links.IsFailure)
        {
            return Result.Failure<ItemOpenResponse>(links.Error);
        }

        CommentsResponse? snapshot = null;
        if (item.Type == "note" && await comments.CountAsync(id, cancellationToken).ConfigureAwait(false) <= CommentLimit)
        {
            var initial = await thread.ReadForCallerAsync(item, cancellationToken).ConfigureAwait(false);
            if (FitsInline(initial))
            {
                snapshot = initial;
                row = row with { Settings = row.Settings with { Comments = initial.Enabled, Suggesting = initial.Suggesting } };
            }
        }

        return Result.Success(new ItemOpenResponse(
            row, LockMapping.ToResponse(gate), children,
            PropertyMapping.ToResponse(schema.Effective, schema.Declared),
            ViewMapping.ToResponse(views),
            new BacklinkSummaryResponse(links.Value.Backlinks.Count, links.Value.Truncated),
            snapshot, item.Type == "note" && snapshot is null,
            ReviewablePage.Includes(item.Type) ? await dispatcher.QueryAsync<ReadVisitSummary, VisitSummary?>(
                new ReadVisitSummary(item), cancellationToken).ConfigureAwait(false) : null));
    }

    private static bool FitsInline(CommentsResponse snapshot)
    {
        var remaining = CommentTextLimit;
        var count = 0;
        foreach (var thread in snapshot.Threads)
        {
            remaining -= (thread.Quote?.Length ?? 0) + (thread.AnchorStart?.Length ?? 0) + (thread.AnchorEnd?.Length ?? 0);
            foreach (var entry in thread.Comments)
            {
                remaining -= entry.Body.Length + entry.AuthorName.Length + (entry.ImportedAuthor?.Length ?? 0)
                    + (entry.MentionIds.Count * 36);
                if (++count > CommentLimit || remaining < 0)
                {
                    return false;
                }
            }
        }

        return true;
    }
}

internal static class GetItemOpenEndpoint
{
    internal static async Task<Results<Ok<ItemOpenResponse>, ProblemHttpResult>> Handle(
        Guid itemId, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.QueryAsync<GetItemOpen, Result<ItemOpenResponse>>(
            new GetItemOpen(ItemId.From(itemId)), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<ItemOpenResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => TypedResults.Problem(ItemEndpoints.Problem(context, error)));
    }
}
