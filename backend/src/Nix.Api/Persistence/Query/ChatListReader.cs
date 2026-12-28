using Nix.Abstractions;
using Nix.Domain.Tenancy;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using Npgsql;

namespace Nix.Persistence.Query;

/// <summary>
/// Lists chat notes, group chats and message thread roots with the filters an item read applies:
/// the workspace must be readable (the handler checks it), the item active and not a template, no
/// inactive or template ancestor, and nothing under a lock this credential has not opened. For a
/// pet the root check covers all ancestors. Stopping at each withheld reply also keeps the
/// activity and unread state of that entire branch out of the list.
/// </summary>
/// <remarks>
/// Follow the same active message edges as the thread view. A group may also contain notes
/// or other groups. A reply under one of those belongs to its own conversation. The walk starts
/// from visible roots only, stops at closed locks, and joins this person's unread notices once.
/// </remarks>
public sealed class ChatListReader(
    NixSqlExecutor sql,
    INixSessionContextAccessor session,
    CredentialSessionContext credential,
    TimeProvider clock)
    : IChatList
{
    /// <summary>The production query, also used by the runtime-role plan check.</summary>
    public static readonly string Statement = $"""
        WITH RECURSIVE chat AS (
            SELECT item.id,
                   CASE WHEN item.type = 'chat' THEN 'group_chat'
                        WHEN item.type = 'message' THEN 'thread'
                        ELSE 'chat_note' END AS kind,
                   item.properties ->> 'title' AS title,
                   CASE WHEN item.type = 'chat' AND item.id <> ALL(@closed_lock_ids) AND NOT @for_pet
                        THEN item.properties ->> '$chat' END AS participants,
                   item.last_modified_at
            FROM item
            LEFT JOIN item AS parent
                   ON parent.tenant_id = @tenant_id AND parent.id = item.parent_id
            WHERE item.tenant_id = @tenant_id
              AND item.workspace_id = @workspace_id
              AND item.lifecycle_state = 'active'
              AND item.template_id IS NULL
              AND (
                    item.type = 'chat'
                    OR (item.type = 'message' AND (parent.id IS NULL OR parent.type NOT IN ('message', 'chat')))
                    OR (item.type NOT IN ('chat', 'message') AND item.views IS NOT NULL
                        AND jsonb_typeof(item.views -> 'views') = 'array'
                        AND EXISTS (
                            SELECT 1 FROM jsonb_array_elements(item.views -> 'views') AS view_entry(value)
                            WHERE view_entry.value ->> 'kind' = 'chat'))
                  )
              AND (NOT @for_pet OR NOT {PetWithholdSql.WithheldAtOrAbove("item.id")})
              AND {ItemVisibilitySql.NoHiddenAncestor}
              AND {ItemLockSql.ItemIsNotUnderClosedLock}
        ), messages(root_id, id, changed_at) AS (
            SELECT id, id, last_modified_at
            FROM chat
            WHERE kind IN ('group_chat', 'thread') AND id <> ALL(@closed_lock_ids)
            UNION ALL
            SELECT messages.root_id, reply.id, reply.last_modified_at
            FROM messages
            JOIN item AS reply
              ON reply.tenant_id = @tenant_id AND reply.workspace_id = @workspace_id
             AND reply.parent_id = messages.id
            WHERE reply.type = 'message' AND reply.lifecycle_state = 'active'
              AND reply.template_id IS NULL AND reply.id <> ALL(@closed_lock_ids)
              AND (NOT @for_pet OR {PetWithholdSql.Flagged("reply")} IS NOT TRUE)
        ), activity AS (
            SELECT messages.root_id, max(messages.changed_at) AS changed_at,
                   bool_or(notification.item_id IS NOT NULL) AS unread
            FROM messages
            LEFT JOIN notification
              ON notification.tenant_id = @tenant_id AND notification.principal_id = @principal_id
             AND notification.read_at IS NULL AND notification.kind = 'message'
             AND notification.item_id = messages.id
            GROUP BY messages.root_id
        ), recent AS (
            SELECT chat.id, chat.kind, chat.title, COALESCE(activity.changed_at, chat.last_modified_at) AS changed_at,
                   COALESCE(activity.unread, false) AS unread, chat.participants
            FROM chat
            LEFT JOIN activity ON activity.root_id = chat.id
        )
        SELECT id, kind, title, changed_at, unread, participants
        FROM recent
        WHERE @after_at::timestamptz IS NULL OR (changed_at, id) < (@after_at, @after_id)
        ORDER BY changed_at DESC, id DESC
        LIMIT @limit
        """;

    /// <inheritdoc />
    public async ValueTask<IReadOnlyList<ChatListEntry>> ListAsync(
        WorkspaceId workspaceId, DateTimeOffset? afterAt, Guid? afterId, int limit, bool forPet, CancellationToken cancellationToken)
    {
        var context = session.Current
            ?? throw new InvalidOperationException("No session context has been established for this unit of work.");
        var tenant = context.TenantId;
        var parameters = new List<NpgsqlParameter>
        {
            NixParameter.Uuid("tenant_id", tenant.Value),
            NixParameter.Uuid("workspace_id", workspaceId.Value),
            NixParameter.Timestamp("after_at", afterAt),
            NixParameter.Uuid("after_id", afterId ?? Guid.Empty),
            NixParameter.Integer("limit", limit),
            NixParameter.Uuid("principal_id", context.PrincipalId.Value),
            NixParameter.Boolean("for_pet", forPet),
            await LockFilterParameters.ClosedLocksAsync(sql, tenant, credential, clock, cancellationToken).ConfigureAwait(false),
        };

        var rows = new List<ChatListEntry>();
        await foreach (var row in sql.QueryAsync<ChatListEntry, ChatListRowMapper>(Statement, default, [.. parameters], cancellationToken)
            .WithCancellation(cancellationToken).ConfigureAwait(false))
        {
            rows.Add(row);
        }

        return rows;
    }

    private readonly struct ChatListRowMapper : INixRowMapper<ChatListEntry>
    {
        public ChatListEntry Map(NpgsqlDataReader reader)
        {
            ArgumentNullException.ThrowIfNull(reader);
            return new ChatListEntry(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.GetFieldValue<DateTimeOffset>(3),
                reader.GetBoolean(4),
                reader.IsDBNull(5) ? null : reader.GetString(5));
        }
    }
}
