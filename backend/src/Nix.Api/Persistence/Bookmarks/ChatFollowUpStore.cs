using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Tenancy;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;

namespace Nix.Persistence.Bookmarks;

internal sealed record ChatAddress(Guid WorkspaceId, string Kind, Guid ConversationId, string MessageId);

internal sealed record ChatFollowUpRow(Guid Id, Guid WorkspaceId, string Kind, Guid ConversationId,
    string MessageId, DateTimeOffset? BookmarkedAt, DateTimeOffset? RemindAt, string? Preview, long? Position);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Materialized from a private SQL projection by EF Core.")]
internal sealed record StoredFollowUp(Guid Id, Guid WorkspaceId, string Kind, Guid ConversationId,
    string MessageId, DateTimeOffset? BookmarkedAt, DateTimeOffset? RemindAt)
{
    public ChatAddress Address => new(WorkspaceId, Kind, ConversationId, MessageId);
}

/// <summary>Private addresses only. Read the current preview under the reader's session on every visit.</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class ChatFollowUpStore(NixDbContext database, NixSqlExecutor sql, INixSessionContextAccessor session,
    CredentialSessionContext credential, TimeProvider clock)
{
    private NixSessionContext Actor => session.Current ?? throw new InvalidOperationException("A session is required.");

    internal async Task<List<ChatFollowUpRow>> ListAsync(IReadOnlyList<WorkspaceId> workspaces, Guid[] pets,
        Guid? before, CancellationToken stop)
    {
        var actor = Actor;
        if (workspaces.Count == 0)
        {
            return [];
        }

        return await database.Database.SqlQueryRaw<ChatFollowUpRow>(BookmarkSql.ListChatFollowUps,
            NixParameter.Uuid("tenant_id", actor.TenantId.Value), NixParameter.Uuid("principal_id", actor.PrincipalId.Value),
            NixParameter.UuidArray("workspace_ids", workspaces.Select(id => id.Value).ToArray()),
            NixParameter.UuidArray("pets", pets), NixParameter.Uuid("before", before),
            await LockFilterParameters.ClosedLocksAsync(sql, actor.TenantId, credential, clock, stop).ConfigureAwait(false))
            .ToListAsync(stop).ConfigureAwait(false);
    }

    internal Task<bool> CanReadDirectAsync(ChatAddress address, Guid message, CancellationToken stop) =>
        database.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1 FROM direct_message m
                JOIN direct_conversation c ON c.tenant_id = m.tenant_id AND c.id = m.conversation_id
                WHERE m.tenant_id = {Actor.TenantId.Value} AND c.workspace_id = {address.WorkspaceId}
                  AND m.conversation_id = {address.ConversationId} AND m.id = {message}
            ) AS "Value"
            """).SingleAsync(stop);

    internal async Task<StoredFollowUp?> LockAsync(Guid id, CancellationToken stop)
    {
        var actor = Actor;
        var rows = await database.Database.SqlQuery<StoredFollowUp>($"""
            SELECT id AS "Id", workspace_id AS "WorkspaceId", kind AS "Kind", conversation_id AS "ConversationId",
                   message_id AS "MessageId", bookmarked_at AS "BookmarkedAt", remind_at AS "RemindAt"
            FROM chat_follow_up
            WHERE tenant_id = {actor.TenantId.Value} AND principal_id = {actor.PrincipalId.Value} AND id = {id}
            FOR UPDATE
            """).ToListAsync(stop).ConfigureAwait(false);
        return rows.SingleOrDefault();
    }

    // The two switches are independent. Concurrent saves combine instead of a bookmark overwriting
    // the reminder. Never change an existing bookmark's timestamp on an idempotent retry.
    internal async Task<Guid> SetAsync(ChatAddress address, DateTimeOffset? remindAt, CancellationToken stop)
    {
        var actor = Actor;
        var id = Guid.CreateVersion7();
        DateTimeOffset? kept = remindAt is null ? clock.GetUtcNow() : null;
        var ids = await database.Database.SqlQuery<Guid>($"""
            INSERT INTO chat_follow_up AS f
                (tenant_id, principal_id, workspace_id, id, kind, conversation_id, message_id, bookmarked_at, remind_at)
            VALUES ({actor.TenantId.Value}, {actor.PrincipalId.Value}, {address.WorkspaceId}, {id}, {address.Kind},
                    {address.ConversationId}, {address.MessageId}, {kept}::timestamptz, {remindAt}::timestamptz)
            ON CONFLICT (tenant_id, principal_id, workspace_id, kind, conversation_id, message_id)
            DO UPDATE SET bookmarked_at = coalesce(f.bookmarked_at, EXCLUDED.bookmarked_at),
                          remind_at = coalesce(EXCLUDED.remind_at, f.remind_at)
            RETURNING id AS "Value"
            """).ToListAsync(stop).ConfigureAwait(false);
        return ids.Single();
    }

    internal async Task<Guid?> ClearAsync(ChatAddress address, bool bookmark, CancellationToken stop)
    {
        var actor = Actor;
        var ids = await database.Database.SqlQuery<Guid>($"""
            SELECT id AS "Value" FROM chat_follow_up
            WHERE tenant_id = {actor.TenantId.Value} AND principal_id = {actor.PrincipalId.Value}
              AND workspace_id = {address.WorkspaceId} AND kind = {address.Kind}
              AND conversation_id = {address.ConversationId} AND message_id = {address.MessageId}
            FOR UPDATE
            """).ToListAsync(stop).ConfigureAwait(false);
        if (ids.Count == 0)
        {
            return null;
        }

        var id = ids[0];
        var removed = await database.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM chat_follow_up
            WHERE tenant_id = {actor.TenantId.Value} AND principal_id = {actor.PrincipalId.Value} AND id = {id}
              AND (CASE WHEN {bookmark} THEN remind_at ELSE bookmarked_at END) IS NULL
            """, stop).ConfigureAwait(false);
        if (removed == 0)
        {
            await database.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE chat_follow_up
                SET bookmarked_at = CASE WHEN {bookmark} THEN NULL ELSE bookmarked_at END,
                    remind_at = CASE WHEN {bookmark} THEN remind_at ELSE NULL END
                WHERE tenant_id = {actor.TenantId.Value} AND principal_id = {actor.PrincipalId.Value} AND id = {id}
                """, stop).ConfigureAwait(false);
        }

        return id;
    }

    // ScheduledTriggerStore.CancelForRuleAsync is specifically for automation rules.
    internal Task CancelPendingAsync(Guid id, string? keep, CancellationToken stop) =>
        database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE scheduled_trigger SET status = 'cancelled', updated_at = clock_timestamp()
            WHERE tenant_id = {Actor.TenantId.Value} AND principal_id = {Actor.PrincipalId.Value}
              AND kind = 'reminder' AND source = 'chat.reminder' AND rule_id = {id}
              AND status = 'pending' AND dedupe_key IS DISTINCT FROM {keep}::text
            """, stop);
}
