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
/// pet it also leaves out an item withheld from pets, the rule search applies (see
/// <c>SearchSql</c>), and a thread whose container is withheld: a message has no setting of its
/// own and takes its container's.
/// </summary>
/// <remarks>
/// A thread's time is the newest change in its subtree, so a thread with a new reply rises; the
/// closure primary key and the item point key serve it. The list is sorted on that time, so a page
/// reads every thread root of the workspace: the statement already reads every item of the
/// workspace to find the chats, and this adds one closure range read per thread.
/// A thread is unread when this principal has an unread message notification on any message in
/// it, read through the partial index on unread notifications.
/// </remarks>
public sealed class ChatListReader(
    NixSqlExecutor sql,
    INixSessionContextAccessor session,
    CredentialSessionContext credential,
    TimeProvider clock)
    : IChatList
{
    // An explicit malformed setting withholds the item, matching ItemSettings.Read and SearchSql.
    private static string VisibleToPets(string alias) => $"""
        (jsonb_typeof({alias}.settings) = 'object' AND {alias}.settings ? 'withholdFromPets'
            AND ({alias}.settings -> 'withholdFromPets') IS DISTINCT FROM 'false'::jsonb) IS NOT TRUE
        """;

    private static readonly string Statement = $"""
        WITH chat AS (
            SELECT item.id,
                   CASE WHEN item.type = 'chat' THEN 'group_chat'
                        WHEN item.type = 'message' THEN 'thread'
                        ELSE 'chat_note' END AS kind,
                   item.properties ->> 'title' AS title,
                   CASE WHEN item.type = 'message' THEN GREATEST(item.last_modified_at, (
                            SELECT max(reply.last_modified_at)
                            FROM item_closure AS reply_edge
                            JOIN item AS reply
                              ON reply.tenant_id = @tenant_id AND reply.id = reply_edge.descendant_id
                            WHERE reply_edge.tenant_id = @tenant_id
                              AND reply_edge.ancestor_id = item.id
                              AND reply_edge.depth > 0
                              AND reply.lifecycle_state = 'active'))
                        ELSE item.last_modified_at END AS changed_at,
                   item.type = 'message' AND EXISTS (
                       SELECT 1
                       FROM notification
                       JOIN item_closure AS unread_edge
                         ON unread_edge.tenant_id = @tenant_id
                        AND unread_edge.ancestor_id = item.id
                        AND unread_edge.descendant_id = notification.item_id
                       WHERE notification.tenant_id = @tenant_id
                         AND notification.principal_id = @principal_id
                         AND notification.read_at IS NULL
                         AND notification.kind = 'message') AS unread
            FROM item
            LEFT JOIN item AS parent
                   ON parent.tenant_id = @tenant_id AND parent.id = item.parent_id
            WHERE item.tenant_id = @tenant_id
              AND item.workspace_id = @workspace_id
              AND item.lifecycle_state = 'active'
              AND item.template_id IS NULL
              AND (
                    item.type = 'chat'
                    OR (item.type = 'message' AND (parent.id IS NULL OR parent.type <> 'message'))
                    OR (item.type NOT IN ('chat', 'message') AND item.views IS NOT NULL
                        AND jsonb_typeof(item.views -> 'views') = 'array'
                        AND EXISTS (
                            SELECT 1 FROM jsonb_array_elements(item.views -> 'views') AS view_entry(value)
                            WHERE view_entry.value ->> 'kind' = 'chat'))
                  )
              AND (NOT @for_pet OR ({VisibleToPets("item")}
                    AND (item.type <> 'message' OR {VisibleToPets("parent")})))
              AND {ItemVisibilitySql.NoHiddenAncestor}
              AND {ItemLockSql.ItemIsNotUnderClosedLock}
        )
        SELECT id, kind, title, changed_at, unread
        FROM chat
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
                reader.GetBoolean(4));
        }
    }
}
