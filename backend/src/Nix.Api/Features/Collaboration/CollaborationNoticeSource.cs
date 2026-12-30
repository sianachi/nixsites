using Nix.Abstractions;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Items;
using Nix.Domain.Notifications;
using Nix.Domain.Primitives;
using Nix.Domain.Scheduling;
using Nix.Persistence.Collaboration;

namespace Nix.Features.Collaboration;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Scoped dependency injection.")]
internal sealed class CollaborationNoticeSource(IVisibleItems visible, ActivityStore activity, INotificationWriter notifications)
    : ITriggerSource
{
    private const string Prefix = "collaboration:";

    public string Name => "note.collaboration";
    public TriggerKind Kind => TriggerKind.System;
    public bool IsPlanned => false;

    internal static bool IsNotice(string key) => key.StartsWith(Prefix, StringComparison.Ordinal);
    internal static Guid? ThreadId(string key) =>
        IsNotice(key) && Guid.TryParse(key.AsSpan(key.LastIndexOf(':') + 1), out var thread) ? thread : null;

    public Task<TriggerPlan> PlanAsync(PlanWindow window, CancellationToken cancellationToken) =>
        Task.FromResult(TriggerPlan.Empty);

    public async Task<TriggerOutcome> FireAsync(DueTrigger trigger, CancellationToken cancellationToken)
    {
        if (trigger.SourceItemId is not { } itemGuid || trigger.RuleId is not { } id)
        {
            return TriggerOutcome.Skipped("malformed");
        }
        var lookup = await visible.FindAsync(ItemId.From(itemGuid), ItemAccess.Read, cancellationToken, lockedDetail: "locked").ConfigureAwait(false);
        if (lookup.IsFailure || !ReviewablePage.Includes(lookup.Value.Type))
        {
            return TriggerOutcome.Skipped("unreadable");
        }
        var item = lookup.Value;
        var kind = await activity.PendingNoticeAsync(item, id, ItemSettings.Read(item.Settings).Comments, cancellationToken).ConfigureAwait(false);
        var title = kind switch
        {
            "assign" => "A discussion was assigned to you",
            "invite" => item.Type == "note" ? "You were invited to join a note" : "You were invited to join a page",
            "review" => item.Type == "note" ? "A note needs your review" : "A page needs your review",
            "approve" => "A reviewer approved your version",
            "changes" => "A reviewer requested changes",
            "withdraw" => "A review was withdrawn",
            _ => null,
        };
        if (title is null)
        {
            return TriggerOutcome.Skipped("no_longer_pending");
        }
        // Neither an excerpt nor a title should survive a later lock or membership change in a push notification.
        await notifications.CreateAsync(trigger.PrincipalId, NotificationKind.Comment, title,
            "Open the item to see the details.", item.Id, item.WorkspaceId, trigger.DedupeKey, cancellationToken).ConfigureAwait(false);
        return TriggerOutcome.Fired("collaboration_notified");
    }
}
