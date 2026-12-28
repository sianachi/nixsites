using Nix.Abstractions;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Notifications;
using Nix.Domain.Scheduling;
using Nix.Persistence.DirectMessages;

namespace Nix.Features.DirectMessages;

internal sealed class DirectMessageNoticeSource(DirectMessageStore messages, INotificationWriter notifications) : ITriggerSource
{
    private const string Prefix = "direct-message:";

    public string Name => "direct-message.posted";

    public TriggerKind Kind => TriggerKind.System;

    public bool IsPlanned => false;

    public Task<TriggerPlan> PlanAsync(PlanWindow window, CancellationToken cancellationToken) =>
        Task.FromResult(TriggerPlan.Empty);

    internal static Guid? ConversationId(string dedupeKey) =>
        dedupeKey.StartsWith(Prefix, StringComparison.Ordinal)
        && dedupeKey.Length == Prefix.Length + 73
        && Guid.TryParseExact(dedupeKey.AsSpan(Prefix.Length, 36), "D", out var id) ? id : null;

    public async Task<TriggerOutcome> FireAsync(DueTrigger trigger, CancellationToken cancellationToken)
    {
        if (trigger.SourceItemId is not { } id || trigger.WorkspaceId is not { } workspace || trigger.RuleId is not { } message
            || !await messages.LockAsync(workspace, id, cancellationToken).ConfigureAwait(false)
            || !await messages.IsUnreadAsync(workspace, id, message, cancellationToken).ConfigureAwait(false))
        {
            return TriggerOutcome.Skipped("unreadable");
        }

        await notifications.CreateAsync(trigger.PrincipalId, NotificationKind.Message, "New direct message",
            "Open Chats to read it.", null, trigger.WorkspaceId, trigger.DedupeKey, cancellationToken).ConfigureAwait(false);
        return TriggerOutcome.Fired("direct_message_notified");
    }
}
