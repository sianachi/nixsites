using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Features.Comments;
using Nix.Messaging;

namespace Nix.Features.Notifications;

/// <summary>Last applied comment revision for one open note.</summary>
public sealed record CommentCursor(Guid ItemId, long Revision);

/// <summary>Last applied inbox revision and unread count, and up to four open notes.</summary>
public sealed record BrowserChangeRequest(long? Inbox, int? Unread, IReadOnlyList<CommentCursor> Comments);

internal sealed record ChangeFrame(string State, long? Inbox, IReadOnlyList<CommentCursor> Comments, IReadOnlyList<Guid> Denied)
{
    internal static readonly ChangeFrame Ended = new("ended", null, [], []);
    internal static readonly ChangeFrame Renew = new("renew", null, [], []);
}

internal sealed record ChangeRevisions(BrowserChangeRequest Latest, ChangeFrame Frame);
internal sealed record ReadChangeRevisions(BrowserChangeRequest Applied) : IQuery<ChangeRevisions>;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed class ReadChangeRevisionsHandler(
    INixSessionContextAccessor session,
    INotificationStore notifications,
    CommentHandler comments,
    IWorkspaceReadValidation validation) : IQueryHandler<ReadChangeRevisions, ChangeRevisions>
{
    public async ValueTask<ChangeRevisions> HandleAsync(ReadChangeRevisions query, CancellationToken cancellationToken)
    {
        var who = session.Current ?? throw new InvalidOperationException("A session is required.");
        var applied = query.Applied;
        long? inbox = null;
        int? unread = null;
        if (applied.Inbox.HasValue)
        {
            // A snooze may expire without a revision bump.
            (unread, inbox) = await notifications.SummaryAsync(who.TenantId, who.PrincipalId, cancellationToken)
                .ConfigureAwait(false);
        }

        List<Guid> denied = [];
        List<CommentCursor> visible = [];
        List<CommentCursor> changed = [];
        foreach (var cursor in applied.Comments)
        {
            var current = await comments.VisibleRevisionAsync(ItemId.From(cursor.ItemId), validation, cancellationToken)
                .ConfigureAwait(false);
            if (current is null)
            {
                denied.Add(cursor.ItemId);
                continue;
            }

            var latest = new CommentCursor(cursor.ItemId, current.Value);
            visible.Add(latest);
            if (current != cursor.Revision)
            {
                changed.Add(latest);
            }
        }

        var invalidateInbox = inbox != applied.Inbox || unread != applied.Unread;
        return new(new(inbox, unread, visible), new("ok", invalidateInbox ? inbox : null, changed, denied));
    }
}
