using Nix.Abstractions;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Items;
using Nix.Domain.Notifications;
using Nix.Domain.Primitives;
using Nix.Domain.Scheduling;
using Nix.Persistence.Bookmarks;
using Nix.Persistence.Scheduling;

namespace Nix.Features.Bookmarks;

/// <summary>One explicit personal reminder. The scheduler queues it in the same transaction as the save.</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class ChatReminderSource(ChatFollowUpStore store, ChatSourceAccess access,
    INotificationWriter notifications, IPrincipalPreferencesStore preferences, MutedContainerChecker muted) : ITriggerSource
{
    internal const string SourceName = "chat.reminder";
    private const string Prefix = "chat-reminder:";
    public string Name => SourceName;
    public TriggerKind Kind => TriggerKind.Reminder;
    public bool IsPlanned => false;
    public Task<TriggerPlan> PlanAsync(PlanWindow window, CancellationToken cancellationToken) =>
        Task.FromResult(TriggerPlan.Empty);

    internal static string Key(Guid id, DateTimeOffset when) =>
        FormattableString.Invariant($"{Prefix}{id:D}:{when.UtcTicks}");

    internal static Guid? FollowUpId(string key) =>
        key.StartsWith(Prefix, StringComparison.Ordinal) && key.Length > Prefix.Length + 37
        && key[Prefix.Length + 36] == ':' && Guid.TryParseExact(key.AsSpan(Prefix.Length, 36), "D", out var id) ? id : null;

    public async Task<TriggerOutcome> FireAsync(DueTrigger trigger, CancellationToken cancellationToken)
    {
        if (trigger.RuleId is not { } id || trigger.WorkspaceId is not { } workspace)
        {
            return TriggerOutcome.Skipped("malformed");
        }

        // A leased occurrence may race a cancellation, move or group departure. Check all of them
        // in this recipient's unit of work before writing even a generic notification.
        var saved = await store.LockAsync(id, cancellationToken).ConfigureAwait(false);
        if (saved?.RemindAt is not { } when || saved.WorkspaceId != workspace.Value || Key(id, when) != trigger.DedupeKey
            || !await access.MayReadAsync(saved.Address, cancellationToken).ConfigureAwait(false))
        {
            return TriggerOutcome.Skipped("unavailable");
        }

        ItemId? item = null;
        if (saved.Kind is "group" or "thread")
        {
            item = ItemId.From(Guid.Parse(saved.MessageId));
            var settings = await preferences.FindAsync(trigger.TenantId, trigger.PrincipalId, cancellationToken).ConfigureAwait(false);
            if (settings is not null && await muted.IsMutedAsync(item.Value.Value, settings.MutedContainerIds, cancellationToken).ConfigureAwait(false))
            {
                return TriggerOutcome.Skipped("muted");
            }
        }

        await notifications.CreateAsync(trigger.PrincipalId, NotificationKind.Reminder, "Message reminder",
            "Open the message in Chats.", item, workspace, trigger.DedupeKey, cancellationToken).ConfigureAwait(false);
        return TriggerOutcome.Fired("chat_reminder");
    }
}
