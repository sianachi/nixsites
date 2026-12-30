using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Messaging;
using Nix.Persistence.Collaboration;

namespace Nix.Features.Collaboration;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Scoped dependency injection.")]
internal sealed class CollaborationQueries(IVisibleItems visible, IPermissionResolver permissions, ActivityStore activity,
    ReviewStore reviews, AccessRequests access, AccessTokenSessionContext scope, IWorkspaceReadValidation validation) :
    IQueryHandler<ReadVisitSummary, VisitSummary?>,
    IQueryHandler<ReadActivity, Result<ActivityPage>>,
    IQueryHandler<ReadCollaboration, Result<CollaborationInfo>>,
    IQueryHandler<CheckPageReviews, bool>
{
    // Called only inside the authorized item opening, before its final visibility recheck.
    public async ValueTask<VisitSummary?> HandleAsync(ReadVisitSummary query, CancellationToken cancellationToken)
    {
        if (scope.IsPetTurn || !ReviewablePage.Includes(query.Item.Type))
        {
            return null;
        }
        var events = await activity.SinceVisitAsync(query.Item, ItemSettings.Read(query.Item.Settings).Comments, cancellationToken).ConfigureAwait(false);
        return events.Count == 0 ? null : new VisitSummary(events[0].Seq, events[0].After, Math.Min(events.Count, 50), events.Count > 50,
            events.Take(50).Select(entry => entry.Name).Distinct(StringComparer.Ordinal).Take(5).ToArray());
    }

    public async ValueTask<Result<ActivityPage>> HandleAsync(ReadActivity query, CancellationToken cancellationToken)
    {
        if (query.Filter is not ("activity" or "inbox" or "mentions" or "assignments" or "reviews" or "following"
            or "replies" or "snoozed" or "done" or "decisions" or "edits" or "unseen") || query.Before <= 0
            || query.After.HasValue && (query.After < 0 || query.Item is null || query.Filter != "unseen"))
        {
            return Result.Failure<ActivityPage>(CollaborationErrors.Invalid);
        }
        if (!await permissions.CanReadWorkspaceAsync(query.Workspace, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<ActivityPage>(CollaborationErrors.Missing);
        }
        if (query.Item is { } item)
        {
            var source = await visible.FindAsync(item, ItemAccess.Read, cancellationToken, lockedDetail: "Unlock the note.").ConfigureAwait(false);
            if (source.IsFailure || source.Value.WorkspaceId != query.Workspace)
            {
                return Result.Failure<ActivityPage>(CollaborationErrors.Missing);
            }
        }
        var canManage = !scope.IsPetTurn && scope.MayAdminister
            && await permissions.CanManageWorkspaceAsync(query.Workspace, cancellationToken).ConfigureAwait(false);
        var canComment = !scope.IsPetTurn && scope.MayWrite
            && await permissions.CanCommentWorkspaceAsync(query.Workspace, cancellationToken).ConfigureAwait(false);
        var entries = await activity.ListAsync(query.Workspace, query.Item?.Value, query.Before ?? long.MaxValue,
            query.Filter, query.Person, query.Since?.ToUniversalTime(), query.After, cancellationToken).ConfigureAwait(false);
        var requests = canManage && query.Item is null && query.Before is null && query.Filter == "inbox"
            ? await access.PendingAsync(query.Workspace, cancellationToken).ConfigureAwait(false) : [];
        if (!await validation.RecheckAsync(query.Workspace, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<ActivityPage>(CollaborationErrors.Missing);
        }
        return Result.Success(new ActivityPage(entries.Take(50).ToArray(), entries.Count > 50 ? entries[49].Seq : null,
            requests, canManage, canComment));
    }

    public async ValueTask<Result<CollaborationInfo>> HandleAsync(ReadCollaboration query, CancellationToken cancellationToken)
    {
        var found = await visible.FindAsync(query.Item, ItemAccess.Read, cancellationToken, lockedDetail: "Unlock the note.").ConfigureAwait(false);
        if (scope.IsPetTurn || found.IsFailure || !ReviewablePage.Includes(found.Value.Type))
        {
            return Result.Failure<CollaborationInfo>(CollaborationErrors.Missing);
        }
        var item = found.Value;
        var version = await reviews.VersionAsync(item.Id, item.WorkspaceId, cancellationToken).ConfigureAwait(false);
        if (version is null)
        {
            return Result.Failure<CollaborationInfo>(CollaborationErrors.Missing);
        }
        var review = (await reviews.CurrentAsync(item.WorkspaceId, [item.Id.Value], cancellationToken).ConfigureAwait(false)).SingleOrDefault();
        var response = new CollaborationInfo(version.Stamp, version.HeadSeq,
            await activity.FollowingAsync(item.Id, cancellationToken).ConfigureAwait(false),
            scope.MayWrite && await permissions.CanCommentWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false),
            scope.MayWrite && await permissions.CanWriteWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false),
            scope.MayAdminister && await permissions.CanManageWorkspaceAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false),
            ItemSettings.Read(item.Settings).Comments ? await activity.ThreadsAsync(item, cancellationToken).ConfigureAwait(false) : [],
            review, review?.Status(version.Stamp) ?? "draft");
        var current = await visible.FindAsync(query.Item, ItemAccess.Read, cancellationToken, lockedDetail: "Unlock the note.").ConfigureAwait(false);
        if (current.IsFailure || current.Value.WorkspaceId != item.WorkspaceId ||
            ItemSettings.Read(current.Value.Settings).Comments != ItemSettings.Read(item.Settings).Comments ||
            !await validation.RecheckAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<CollaborationInfo>(CollaborationErrors.Missing);
        }
        return Result.Success(response);
    }

    public async ValueTask<bool> HandleAsync(CheckPageReviews query, CancellationToken cancellationToken)
    {
        var pages = query.Pages.ToDictionary(page => page.Id.Value);
        var current = await reviews.CurrentAsync(query.Workspace, pages.Keys.ToArray(), cancellationToken).ConfigureAwait(false);
        return current.All(review => review.Status(PageVersion.From(pages[review.ItemId]).Stamp) == "approved");
    }
}
