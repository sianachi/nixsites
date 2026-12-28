using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Tenancy;

namespace Nix.Persistence.DirectMessages;

internal sealed record DirectConversationRow(Guid Id, Guid OtherId, string OtherName,
    DateTimeOffset UpdatedAt, string? Preview, long ReadPosition, int Unread);

internal sealed record DirectMessageRow(Guid Id, long Position, string Text, bool Mine, DateTimeOffset CreatedAt);

internal sealed class DirectMessageStore(NixDbContext database, INixSessionContextAccessor session)
{
    private NixSessionContext Actor => session.Current
        ?? throw new InvalidOperationException("A direct message requires a principal context.");

    internal async Task<IReadOnlyList<DirectConversationRow>> ListAsync(
        WorkspaceId workspace, Guid? conversationId, DateTimeOffset? before, Guid? beforeId, CancellationToken stop)
    {
        var actor = Actor;
        return await database.Database.SqlQuery<DirectConversationRow>($"""
            SELECT c.id AS "Id", other.principal_id AS "OtherId", other.display_name AS "OtherName",
                   c.updated_at AS "UpdatedAt", latest.body AS "Preview",
                   CASE WHEN c.first_principal = {actor.PrincipalId.Value} THEN c.first_read ELSE c.second_read END AS "ReadPosition",
                   (SELECT count(*)::integer FROM direct_message unread
                    WHERE unread.tenant_id = c.tenant_id AND unread.conversation_id = c.id
                      AND unread.author_id <> {actor.PrincipalId.Value}
                      AND unread.position > CASE WHEN c.first_principal = {actor.PrincipalId.Value}
                                                 THEN c.first_read ELSE c.second_read END) AS "Unread"
            FROM direct_conversation c
            JOIN principal other ON other.tenant_id = c.tenant_id AND other.principal_id =
                CASE WHEN c.first_principal = {actor.PrincipalId.Value} THEN c.second_principal ELSE c.first_principal END
            LEFT JOIN LATERAL (
                SELECT m.body FROM direct_message m
                WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id
                ORDER BY m.position DESC LIMIT 1
            ) latest ON true
            WHERE c.tenant_id = {actor.TenantId.Value}
              AND c.workspace_id = {workspace.Value}
              AND ({conversationId}::uuid IS NULL OR c.id = {conversationId})
              AND ({before}::timestamptz IS NULL OR (c.updated_at, c.id) < ({before}, {beforeId}))
              AND ({conversationId}::uuid IS NOT NULL OR latest.body IS NOT NULL)
            ORDER BY c.updated_at DESC, c.id DESC
            LIMIT 51
            """).ToListAsync(stop).ConfigureAwait(false);
    }

    internal async Task<Guid?> OpenAsync(WorkspaceId workspace, Guid other, CancellationToken stop)
    {
        var actor = Actor;
        var first = actor.PrincipalId.Value;
        var candidate = Guid.CreateVersion7();
        var inserted = await database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO direct_conversation (tenant_id, workspace_id, id, first_principal, second_principal)
            SELECT {actor.TenantId.Value}, {workspace.Value}, {candidate},
                   least({first}, {other}), greatest({first}, {other})
            WHERE {first} <> {other}
              AND nix_is_direct_message_member({actor.TenantId.Value}, {workspace.Value}, {first})
              AND nix_is_direct_message_member({actor.TenantId.Value}, {workspace.Value}, {other})
            ON CONFLICT (tenant_id, workspace_id, first_principal, second_principal) DO NOTHING
            """, stop).ConfigureAwait(false);
        if (inserted != 0)
        {
            return candidate;
        }

        return await database.Database.SqlQuery<Guid?>($"""
            SELECT id AS "Value" FROM direct_conversation
            WHERE tenant_id = {actor.TenantId.Value} AND workspace_id = {workspace.Value}
              AND first_principal = least({first}, {other}) AND second_principal = greatest({first}, {other})
            """).SingleOrDefaultAsync(stop).ConfigureAwait(false);
    }

    internal async Task<IReadOnlyList<DirectMessageRow>> MessagesAsync(
        Guid conversation, long? before, CancellationToken stop)
    {
        var actor = Actor;
        return await database.Database.SqlQuery<DirectMessageRow>($"""
            SELECT m.id AS "Id", m.position AS "Position", m.body AS "Text",
                   m.author_id = {actor.PrincipalId.Value} AS "Mine", m.created_at AS "CreatedAt"
            FROM direct_message m
            WHERE m.tenant_id = {actor.TenantId.Value} AND m.conversation_id = {conversation}
              AND ({before}::bigint IS NULL OR m.position < {before})
            ORDER BY m.position DESC LIMIT 51
            """).ToListAsync(stop).ConfigureAwait(false);
    }

    internal async Task<bool> LockAsync(WorkspaceId workspace, Guid conversation, CancellationToken stop)
    {
        var actor = Actor;
        return (await database.Database.SqlQuery<Guid>($"""
            SELECT id AS "Value" FROM direct_conversation
            WHERE tenant_id = {actor.TenantId.Value} AND workspace_id = {workspace.Value} AND id = {conversation}
            FOR UPDATE
            """).ToListAsync(stop).ConfigureAwait(false)).Count != 0;
    }

    internal async Task<DirectMessageRow?> SendAsync(Guid conversation, Guid message, string text, Guid[] uploads, CancellationToken stop)
    {
        var actor = Actor;
        var inserted = await database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO direct_message (tenant_id, conversation_id, id, author_id, body, upload_ids, position)
            SELECT {actor.TenantId.Value}, {conversation}, {message}, {actor.PrincipalId.Value}, {text}, {uploads},
                   coalesce(max(position), 0) + 1
            FROM direct_message WHERE tenant_id = {actor.TenantId.Value} AND conversation_id = {conversation}
            ON CONFLICT (tenant_id, conversation_id, id) DO NOTHING
            """, stop).ConfigureAwait(false);
        if (inserted != 0)
        {
            await database.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE direct_conversation SET updated_at = clock_timestamp()
                WHERE tenant_id = {actor.TenantId.Value} AND id = {conversation}
                """, stop).ConfigureAwait(false);
        }

        return await database.Database.SqlQuery<DirectMessageRow>($"""
            SELECT id AS "Id", position AS "Position", body AS "Text", true AS "Mine", created_at AS "CreatedAt"
            FROM direct_message
            WHERE tenant_id = {actor.TenantId.Value} AND conversation_id = {conversation}
              AND id = {message} AND author_id = {actor.PrincipalId.Value} AND body = {text} AND upload_ids = {uploads}
            """).SingleOrDefaultAsync(stop).ConfigureAwait(false);
    }

    internal async Task<bool> MarkReadAsync(WorkspaceId workspace, Guid conversation, long through, CancellationToken stop)
    {
        var actor = Actor;
        return await database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE direct_conversation c
            SET first_read = CASE WHEN first_principal = {actor.PrincipalId.Value} THEN greatest(first_read, {through}) ELSE first_read END,
                second_read = CASE WHEN second_principal = {actor.PrincipalId.Value} THEN greatest(second_read, {through}) ELSE second_read END
            WHERE c.tenant_id = {actor.TenantId.Value} AND c.workspace_id = {workspace.Value} AND c.id = {conversation}
              AND EXISTS (SELECT 1 FROM direct_message m WHERE m.tenant_id = c.tenant_id
                  AND m.conversation_id = c.id AND m.position = {through})
            """, stop).ConfigureAwait(false) != 0;
    }

    internal Task<bool> IsUnreadAsync(WorkspaceId workspace, Guid conversation, Guid message, CancellationToken stop)
    {
        var actor = Actor;
        return database.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1 FROM direct_conversation c
                JOIN direct_message m ON m.tenant_id = c.tenant_id AND m.conversation_id = c.id
                WHERE c.tenant_id = {actor.TenantId.Value} AND c.workspace_id = {workspace.Value}
                  AND c.id = {conversation} AND m.id = {message} AND m.author_id <> {actor.PrincipalId.Value}
                  AND m.position > CASE WHEN c.first_principal = {actor.PrincipalId.Value}
                                      THEN c.first_read ELSE c.second_read END
            ) AS "Value"
            """).SingleAsync(stop);
    }

    internal Task<bool> IsVisibleAsync(WorkspaceId workspace, Guid conversation, CancellationToken stop) =>
        database.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM direct_conversation
                WHERE tenant_id = {Actor.TenantId.Value} AND workspace_id = {workspace.Value} AND id = {conversation}) AS "Value"
            """).SingleAsync(stop);
}
