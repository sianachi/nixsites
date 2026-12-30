using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Nix.Abstractions;
using Nix.Abstractions.Notifications;
using Nix.Abstractions.Workers;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Locks;
using Nix.Domain.Notifications;
using Nix.Domain.Tenancy;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;

namespace Nix.Persistence.Notifications;

/// <summary>
/// Reads and updates a principal's own inbox, and creates notifications on a recipient's behalf.
/// </summary>
/// <remarks>
/// <see cref="INotificationWriter.CreateAsync"/> takes its tenant from the current session, the
/// same as <see cref="PrincipalPreferencesStore"/> and every other principal-scoped store; the
/// caller supplies which principal the notification is for, and row-level security's <c>WITH
/// CHECK</c> refuses the insert if that principal does not match the session that opened it -
/// fail-closed, the same guarantee <c>Rls_refuses_a_forged_owner_on_insert</c> proves for
/// pet_preferences.
/// </remarks>
public sealed class NotificationStore(
    NixDbContext db,
    INixSessionContextAccessor session,
    IPushSubscriptionStore pushSubscriptions,
    IWorkerJobStore workerJobs,
    IConfiguration configuration,
    CredentialSessionContext credential,
    AccessTokenSessionContext scope,
    TimeProvider clock) : INotificationStore, INotificationWriter
{
    private const string VapidPublicKeyConfigurationKey = "Nix:Push:VapidPublicKey";
    /// <inheritdoc />
    public async Task<NotificationPage> ListAsync(TenantId tenantId, PrincipalId principalId, long? afterSeq, bool unreadOnly, int limit, CancellationToken cancellationToken)
    {
        // Notification text carries item titles. One about a workspace behind a password this
        // credential has not opened is withheld, whatever the workspace was when it was written;
        // an invitation names only the workspace, which the list shows anyway.
        var credentialId = credential.CredentialId;
        var now = clock.GetUtcNow();
        var query = db.Set<Notification>().AsNoTracking()
            .Where(row => row.TenantId == tenantId && row.PrincipalId == principalId)
            .Where(row => row.SnoozedUntil == null || row.SnoozedUntil <= now)
            .Where(row => row.WorkspaceId == null
                || row.Kind == NotificationKind.Invitation
                || !db.Set<WorkspaceLock>().Any(closed => closed.TenantId == row.TenantId
                    && closed.WorkspaceId == row.WorkspaceId
                    && !(credentialId != null && db.Set<WorkspaceUnlock>().Any(opened =>
                        opened.TenantId == closed.TenantId && opened.WorkspaceId == closed.WorkspaceId
                        && opened.CredentialId == credentialId && opened.ExpiresAt > now))));
        if (unreadOnly)
        {
            query = query.Where(row => row.ReadAt == null);
        }

        if (afterSeq is { } cursor)
        {
            query = query.Where(row => row.Seq < cursor);
        }

        // One row past the page tells whether another page exists, so the last page never hands
        // out a cursor that leads to an empty one.
        // shortcut: a snoozed notification keeps its original place in the list (the cursor is the
        // row's Seq), so it can return below the fold; re-sort by return time with a new cursor and index if that bites.
        var fetched = await query.OrderByDescending(row => row.Seq).Take(limit + 1).ToListAsync(cancellationToken).ConfigureAwait(false);
        var items = fetched.Count > limit ? fetched.GetRange(0, limit) : fetched;
        var nextCursor = fetched.Count > limit ? items[^1].Seq.ToString(System.Globalization.CultureInfo.InvariantCulture) : null;
        if (scope.IsPetTurn)
        {
            // Notification text carries item titles, so a pet turn gets none about an item withheld from pets.
            // shortcut: one probe per row and a page that can come back short; fold the predicate into the query if pets page through long inboxes.
            var shown = new List<Notification>(items.Count);
            foreach (var row in items)
            {
                if (row.ItemId is not { } about || !await db.Database
                    .SqlQueryRaw<bool>(PetWithholdSql.IsWithheld, NixParameter.Uuid("tenant_id", tenantId.Value), NixParameter.Uuid("item_id", about.Value))
                    .SingleAsync(cancellationToken).ConfigureAwait(false))
                {
                    shown.Add(row);
                }
            }

            items = shown;
        }

        var (unread, revision) = await SummaryAsync(tenantId, principalId, cancellationToken).ConfigureAwait(false);
        return new NotificationPage(items, nextCursor, unread, revision, await MarkableTasksAsync(tenantId, items, cancellationToken).ConfigureAwait(false));
    }

    // Mark done acts on the item itself, so it is offered only for a one-off task that is still open:
    // completing a recurring one would close the whole series, and a finished one has nothing to do.
    private async Task<IReadOnlySet<ItemId>> MarkableTasksAsync(TenantId tenantId, List<Notification> items, CancellationToken cancellationToken)
    {
        var due = items.Where(row => row.Kind == NotificationKind.Reminder && row.ItemId is not null
            && row.DedupeKey.StartsWith("due:", StringComparison.Ordinal)).Select(row => row.ItemId!.Value).Distinct().ToList();
        if (due.Count == 0)
        {
            return new HashSet<ItemId>();
        }

        var tasks = await db.Set<Item>().AsNoTracking()
            .Where(item => item.TenantId == tenantId && due.Contains(item.Id) && item.Recurrence == null)
            .Select(item => new { item.Id, item.Properties })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return tasks.Where(task => !IsComplete(task.Properties)).Select(task => task.Id).ToHashSet();
    }

    private static bool IsComplete(string? properties)
    {
        try
        {
            return System.Text.Json.Nodes.JsonNode.Parse(properties ?? "{}") is System.Text.Json.Nodes.JsonObject bag
                && bag["completion"] is System.Text.Json.Nodes.JsonValue value && value.TryGetValue<bool>(out var done) && done;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <inheritdoc />
    public async Task<(int Unread, long Revision)> SummaryAsync(TenantId tenantId, PrincipalId principalId, CancellationToken cancellationToken)
    {
        // One statement, so the unread count and the revision come from the same snapshot. The
        // count is served by the partial index on unread rows; the revision is one primary-key probe.
        var summary = await db.Database.SqlQuery<InboxSummary>($"""
            SELECT
                (SELECT count(*)::int FROM notification
                  WHERE tenant_id = {tenantId.Value} AND principal_id = {principalId.Value} AND read_at IS NULL
                    AND (snoozed_until IS NULL OR snoozed_until <= {clock.GetUtcNow()})
                    AND (workspace_id IS NULL OR kind = 'invitation'
                         OR NOT EXISTS (
                            SELECT 1 FROM workspace_lock closed
                            WHERE closed.tenant_id = notification.tenant_id
                              AND closed.workspace_id = notification.workspace_id
                              AND NOT EXISTS (
                                SELECT 1 FROM workspace_unlock opened
                                WHERE opened.tenant_id = closed.tenant_id
                                  AND opened.workspace_id = closed.workspace_id
                                  AND opened.credential_id = {credential.CredentialId ?? Guid.Empty}
                                  AND opened.expires_at > {clock.GetUtcNow()})))) AS "Unread",
                COALESCE((SELECT revision FROM notification_inbox
                  WHERE tenant_id = {tenantId.Value} AND principal_id = {principalId.Value}), 0) AS "Revision"
            """).SingleAsync(cancellationToken).ConfigureAwait(false);
        return (summary.Unread, summary.Revision);
    }

    /// <inheritdoc />
    public async Task<Notification?> GetAsync(TenantId tenantId, PrincipalId principalId, Guid notificationId, CancellationToken cancellationToken) =>
        await db.Set<Notification>().AsNoTracking()
            .SingleOrDefaultAsync(row => row.TenantId == tenantId && row.PrincipalId == principalId && row.Id == notificationId, cancellationToken)
            .ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<bool> MarkReadAsync(TenantId tenantId, PrincipalId principalId, Guid notificationId, CancellationToken cancellationToken)
    {
        var updated = await db.Set<Notification>()
            .Where(row => row.TenantId == tenantId && row.PrincipalId == principalId && row.Id == notificationId && row.ReadAt == null)
            .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.ReadAt, DateTimeOffset.UtcNow), cancellationToken)
            .ConfigureAwait(false);
        if (updated == 1)
        {
            await BumpRevisionAsync(tenantId, principalId, cancellationToken).ConfigureAwait(false);
            return true;
        }

        return await db.Set<Notification>().AsNoTracking()
            .AnyAsync(row => row.TenantId == tenantId && row.PrincipalId == principalId && row.Id == notificationId, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task<bool> SnoozeAsync(TenantId tenantId, PrincipalId principalId, Guid notificationId, DateTimeOffset? until, CancellationToken cancellationToken)
    {
        // Unread again either way: a snooze brings the notification back to be seen, and a null
        // `until` is the undo of a snooze or of a mark-read.
        var updated = await db.Set<Notification>()
            .Where(row => row.TenantId == tenantId && row.PrincipalId == principalId && row.Id == notificationId)
            .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.SnoozedUntil, until).SetProperty(row => row.ReadAt, (DateTimeOffset?)null), cancellationToken)
            .ConfigureAwait(false);
        if (updated == 0)
        {
            return false;
        }

        await BumpRevisionAsync(tenantId, principalId, cancellationToken).ConfigureAwait(false);
        return true;
    }

    /// <inheritdoc />
    public async Task MarkAllReadAsync(TenantId tenantId, PrincipalId principalId, CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var updated = await db.Set<Notification>()
            .Where(row => row.TenantId == tenantId && row.PrincipalId == principalId && row.ReadAt == null
                && (row.SnoozedUntil == null || row.SnoozedUntil <= now)) // hidden snoozed rows stay unread
            .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.ReadAt, now), cancellationToken)
            .ConfigureAwait(false);
        if (updated > 0)
        {
            await BumpRevisionAsync(tenantId, principalId, cancellationToken).ConfigureAwait(false);
        }
    }

    /// <inheritdoc />
    public Task<NotificationWriteResult> CreateAsync(
        PrincipalId principal,
        NotificationKind kind,
        string title,
        string body,
        ItemId? itemId,
        WorkspaceId? workspaceId,
        string dedupeKey,
        CancellationToken cancellationToken) =>
        CreateCoreAsync(principal, kind, title, body, itemId, workspaceId, dedupeKey, null, cancellationToken);

    /// <inheritdoc />
    public Task<NotificationWriteResult> CreatePetDecisionAsync(
        PrincipalId principal,
        ItemId itemId,
        WorkspaceId workspaceId,
        NotificationPetDecisionTarget target,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(target);
        return CreateCoreAsync(principal, NotificationKind.System,
            target.IsQuestion ? "Companion has a question" : "Companion needs approval",
            "Open the companion dialog to continue.",
            itemId, workspaceId, $"pet-run:{target.RunId:D}:attention:{target.DecisionId:D}", target, cancellationToken);
    }

    private async Task<NotificationWriteResult> CreateCoreAsync(
        PrincipalId principal,
        NotificationKind kind,
        string title,
        string body,
        ItemId? itemId,
        WorkspaceId? workspaceId,
        string dedupeKey,
        NotificationPetDecisionTarget? petDecision,
        CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(dedupeKey);
        var context = session.Current ?? throw new InvalidOperationException("A session is required.");
        if (context.PrincipalId != principal)
        {
            // Row-level security would refuse this insert anyway; saying so here gives the caller
            // a clear programming error instead of an opaque policy violation from the database.
            throw new InvalidOperationException("A notification is written from a session scoped to its recipient.");
        }

        var id = Guid.CreateVersion7();
        var createdAt = DateTimeOffset.UtcNow;
        var kindText = NotificationKindStorage.ToText(kind);
        Guid? itemIdValue = itemId.HasValue ? itemId.Value.Value : null;
        Guid? workspaceIdValue = workspaceId.HasValue ? workspaceId.Value.Value : null;

        // ON CONFLICT DO NOTHING makes this idempotent per (tenant, principal, dedupe key): a
        // redelivered trigger or a retried worker call lands on the row that already exists
        // instead of a second one, and the affected-row count says which happened.
        var inserted = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO notification (tenant_id, id, principal_id, kind, title, body, item_id, workspace_id,
                created_at, dedupe_key, pet_run_id, pet_decision_id, pet_decision_is_question)
            VALUES ({context.TenantId.Value}, {id}, {principal.Value}, {kindText}, {title}, {body},
                {itemIdValue}, {workspaceIdValue}, {createdAt}, {dedupeKey}, {petDecision?.RunId},
                {petDecision?.DecisionId}, {petDecision?.IsQuestion})
            ON CONFLICT (tenant_id, principal_id, dedupe_key) DO NOTHING
            """, cancellationToken).ConfigureAwait(false);
        if (inserted == 1)
        {
            await BumpRevisionAsync(context.TenantId, principal, cancellationToken).ConfigureAwait(false);
            if (petDecision is null)
            {
                await EnqueuePushAsync(context.TenantId, principal, id, workspaceId, cancellationToken).ConfigureAwait(false);
            }
        }

        var row = await db.Set<Notification>().AsNoTracking()
            .SingleAsync(row => row.TenantId == context.TenantId && row.PrincipalId == principal && row.DedupeKey == dedupeKey, cancellationToken)
            .ConfigureAwait(false);
        return new NotificationWriteResult(row, inserted == 1);
    }

    /// <inheritdoc />
    public async Task<bool> ClaimPushAsync(TenantId tenantId, PrincipalId principalId, Guid notificationId, CancellationToken cancellationToken) =>
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE notification
               SET push_attempted_at = clock_timestamp()
             WHERE tenant_id = {tenantId.Value} AND principal_id = {principalId.Value} AND id = {notificationId}
               AND push_attempted_at IS NULL AND pet_run_id IS NULL
            """, cancellationToken).ConfigureAwait(false) == 1;

    // A push is enqueued only for a newly created notification (never a deduplicated one), only
    // when the recipient has a device to push to, and only when push is configured at all - an
    // unconfigured Nix:Push:VapidPublicKey means the inbox still works and push stays unavailable
    // (ADR-0051 section 5 and its consequences). The job rides the same transaction as the
    // notification insert above: both commit together, or neither does.
    private async Task EnqueuePushAsync(
        TenantId tenantId,
        PrincipalId principal,
        Guid notificationId,
        WorkspaceId? workspaceId,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(configuration[VapidPublicKeyConfigurationKey]))
        {
            return;
        }

        var devices = await pushSubscriptions.ListAsync(tenantId, principal, cancellationToken).ConfigureAwait(false);
        if (devices.Count == 0)
        {
            return;
        }

        var payload = JsonSerializer.Serialize(
            new NotifyPushJobPayload(notificationId),
            NotifyPushJobJsonContext.Default.NotifyPushJobPayload);
        await workerJobs.CreateAsync(
            tenantId,
            principal,
            workspaceId,
            "notify.push",
            $"notify:{notificationId:D}",
            payload,
            cancellationToken).ConfigureAwait(false);
    }

    // Every change to an inbox bumps its counter in the same transaction; the row lock orders the
    // bumps by commit, which is what lets a watcher trust "revision greater than what I saw".
    internal async Task MarkDirectMessagesReadAsync(Guid conversation, long through, CancellationToken cancellationToken)
    {
        var actor = session.Current ?? throw new InvalidOperationException("A session is required.");
        var prefix = $"direct-message:{conversation:D}:";
        var updated = await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE notification n SET read_at = clock_timestamp(), snoozed_until = NULL
            FROM direct_message m
            WHERE n.tenant_id = {actor.TenantId.Value} AND n.principal_id = {actor.PrincipalId.Value}
              AND n.read_at IS NULL AND m.tenant_id = n.tenant_id AND m.conversation_id = {conversation}
              AND m.position <= {through} AND n.dedupe_key = {prefix} || m.id::text
            """, cancellationToken).ConfigureAwait(false);
        if (updated > 0)
        {
            await BumpRevisionAsync(actor.TenantId, actor.PrincipalId, cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task BumpRevisionAsync(TenantId tenantId, PrincipalId principalId, CancellationToken cancellationToken)
    {
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO notification_inbox (tenant_id, principal_id, revision)
            VALUES ({tenantId.Value}, {principalId.Value}, 1)
            ON CONFLICT (tenant_id, principal_id) DO UPDATE SET revision = notification_inbox.revision + 1
            """, cancellationToken).ConfigureAwait(false);
        db.MarkBrowserChange();
    }

    [System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812:Avoid uninstantiated internal classes", Justification = "EF Core materialises SqlQuery rows through reflection.")]
    private sealed record InboxSummary(int Unread, long Revision);
}
