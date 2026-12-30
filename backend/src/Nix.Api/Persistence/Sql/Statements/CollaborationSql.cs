namespace Nix.Persistence.Sql.Statements;

/// <summary>Permission-filtered note activity and current thread state.</summary>
public static class CollaborationSql
{
    // Use the same active workspace and direct/group grants as the role resolver. An unlock
    // belongs to a credential and is never inferred from someone else's membership.
    internal const string Members = $"""
        SELECT NOT EXISTS (
            SELECT 1 FROM unnest(@targets) t(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM principal p
                WHERE p.tenant_id = @tenant_id AND p.principal_id = t.id AND p.status = 'active' AND p.kind = 'user'
                AND EXISTS (
                    SELECT 1 FROM workspace_member m
                     WHERE m.tenant_id = @tenant_id AND m.workspace_id = @workspace_id
                       AND (m.role IN ('owner','editor','commenter') OR (NOT @need_comment AND m.role = 'viewer'))
                       AND ((m.subject_type = 'principal' AND m.subject_id = t.id)
                         OR (m.subject_type = 'group' AND EXISTS (
                            SELECT 1 FROM group_membership g WHERE g.tenant_id = @tenant_id
                              AND g.group_id = m.subject_id AND g.principal_id = t.id)))
                )
            )
        ) AS "Value"
        """;

    private static readonly string VisibleTask = $"""
        task.workspace_id = e.workspace_id AND task.lifecycle_state = 'active' AND task.template_id IS NULL
        AND task.id <> ALL(@closed_lock_ids) AND NOT EXISTS (
            SELECT 1 FROM item_closure edge WHERE edge.tenant_id = @tenant_id
              AND edge.descendant_id = task.id AND edge.ancestor_id = ANY(@closed_lock_ids))
        AND {ItemVisibilitySql.NoHiddenStoredAncestor("task.id")}
        """;

    internal static readonly string Threads = $"""
        SELECT c.id AS "ThreadId", a.id AS "AssignmentId", a.target_ids[1] AS "AssigneeId",
               p.display_name AS "Assignee", a.due_at AS "DueAt", task.task_id AS "TaskId",
               coalesce(s.following,false) AS "Following", coalesce(ack.mine,false) AS "Acknowledged",
               ack.total AS "Acknowledgements"
          FROM note_comment c
          LEFT JOIN LATERAL (
             SELECT id,target_ids,due_at FROM collaboration_event
              WHERE tenant_id = c.tenant_id AND thread_id = c.id AND item_id = c.item_id AND workspace_id = @workspace_id
                AND kind = 'assign' ORDER BY seq DESC LIMIT 1
          ) a ON true
          LEFT JOIN principal p ON p.tenant_id = c.tenant_id AND p.principal_id = a.target_ids[1]
          LEFT JOIN LATERAL (
             SELECT e.task_id FROM collaboration_event e JOIN item task ON task.tenant_id = e.tenant_id AND task.id = e.task_id
              WHERE e.tenant_id = c.tenant_id AND e.thread_id = c.id AND e.item_id = c.item_id
                AND e.workspace_id = @workspace_id AND {VisibleTask}
                AND e.kind = 'task' ORDER BY e.seq DESC LIMIT 1
          ) task ON true
          LEFT JOIN collaboration_state s ON s.tenant_id = c.tenant_id AND s.principal_id = @me
            AND s.item_id = c.item_id AND s.subject_id = c.id
          CROSS JOIN LATERAL (
             SELECT count(*)::int AS total, bool_or(recent.actor_id = @me) AS mine FROM (
                SELECT DISTINCT ON (actor_id) actor_id,kind FROM collaboration_event
                 WHERE tenant_id = c.tenant_id AND thread_id = c.id AND item_id = c.item_id AND workspace_id = @workspace_id
                   AND kind IN ('acknowledge','unacknowledge') ORDER BY actor_id,seq DESC
             ) recent WHERE recent.kind = 'acknowledge'
          ) ack
         WHERE c.tenant_id = @tenant_id AND c.item_id = @item_id AND c.id = c.thread_id AND (@thread_id IS NULL OR c.id = @thread_id)
        """;

    // A long editing session can contribute thousands of batches and no inbox work.
    // Only page followers receive edits. Split that case from the sparse non-edit
    // index, then apply exactly the same visibility, disposition and cursor tests.
    private static string Source(string filter) => filter switch
    {
        "inbox" or "following" => """
            (SELECT * FROM collaboration_event WHERE kind <> 'edit'
             UNION ALL
             SELECT edits.* FROM collaboration_state followed
             CROSS JOIN LATERAL (
                SELECT * FROM collaboration_event edits
                 WHERE edits.tenant_id = followed.tenant_id AND edits.item_id = followed.item_id
                   AND edits.workspace_id = @workspace_id AND edits.kind = 'edit' AND edits.seq < @before
                 -- Keep this lookup driven by subscriptions even when statistics are stale.
                 OFFSET 0
             ) edits
              WHERE followed.tenant_id = @tenant_id AND followed.principal_id = @me
                AND followed.subject_id = followed.item_id AND followed.following)
            """,
        "assignments" or "reviews" or "replies" or "mentions" or "decisions" =>
            "(SELECT * FROM collaboration_event WHERE kind <> 'edit')",
        _ => "collaboration_event",
    };

    // The workspace is authorized before this query. Keep the visibility checks inside the
    // ordered scan and before LIMIT. No chat text, stored previews or attachment capabilities.
    /// <summary>Compiles the bounded activity query for the current kind of session.</summary>
    public static string Activity(bool petTurn, string filter) => $"""
        SELECT e.seq AS "Seq", e.id AS "Id", item.id AS "ItemId",
               coalesce(left(item.properties->>'title', 300), 'Untitled') AS "Title",
               e.actor_id AS "ActorId", coalesce(p.display_name,'Former member') AS "Actor",
               e.kind AS "Kind", e.thread_id AS "ThreadId",
               coalesce(e.detail, left(c.body,300), left(root.body,300)) AS "Detail",
               CASE WHEN NOT @pet THEN task.id END AS "TaskId",
               e.review_id AS "ReviewId", e.head_seq AS "HeadSeq", e.created_at AS "CreatedAt", e.due_at AS "DueAt",
               ARRAY(SELECT name.display_name FROM principal name WHERE name.tenant_id = @tenant_id
                     AND name.principal_id = ANY(e.target_ids)) AS "Targets",
               flags.mentioned AS "Mentioned", flags.directed AS "Directed", flags.following AS "Following",
               e.seq > coalesce(page.seen_through,0) AND e.actor_id <> @me AS "Unseen",
               flags.done AS "Done", state.snoozed_until AS "SnoozedUntil", root.resolved_at IS NOT NULL AS "Resolved"
          FROM {Source(filter)} e
          JOIN item ON item.tenant_id = e.tenant_id AND item.id = e.item_id AND item.workspace_id = e.workspace_id
          LEFT JOIN principal p ON p.tenant_id = e.tenant_id AND p.principal_id = e.actor_id
          LEFT JOIN note_comment c ON c.tenant_id = e.tenant_id AND c.id = e.comment_id AND c.item_id = item.id
          LEFT JOIN note_comment root ON root.tenant_id = e.tenant_id AND root.id = e.thread_id AND root.item_id = item.id
          LEFT JOIN item task ON task.tenant_id = e.tenant_id AND task.id = e.task_id
             AND NOT @pet AND {VisibleTask}
          LEFT JOIN collaboration_state page ON page.tenant_id = e.tenant_id AND page.principal_id = @me
             AND page.item_id = item.id AND page.subject_id = item.id
          LEFT JOIN collaboration_state thread ON thread.tenant_id = e.tenant_id AND thread.principal_id = @me
             AND thread.item_id = item.id AND thread.subject_id = e.thread_id
          LEFT JOIN collaboration_state state ON state.tenant_id = e.tenant_id AND state.principal_id = @me
             AND state.item_id = item.id AND state.subject_id = e.id
          CROSS JOIN LATERAL (
            SELECT e.kind IN ('comment','reply') AND coalesce(@me = ANY(c.mention_ids),false) AS mentioned,
                   coalesce(page.following,false) OR coalesce(thread.following,false) AS following,
                   @me = ANY(e.target_ids) OR (e.kind IN ('comment','reply') AND coalesce(@me = ANY(c.mention_ids),false))
                     OR (e.kind = 'reply' AND EXISTS (SELECT 1 FROM note_comment participant
                        WHERE participant.tenant_id = e.tenant_id AND participant.item_id = item.id
                          AND participant.thread_id = e.thread_id AND participant.author_principal_id = @me
                          AND participant.imported_author IS NULL AND participant.created_at <= c.created_at)) AS directed,
                   coalesce(state.done,false) AS done
          ) flags
         WHERE e.tenant_id = @tenant_id AND e.workspace_id = @workspace_id AND e.seq < @before
           AND (@item_id IS NULL OR e.item_id = @item_id OR (e.task_id = @item_id AND task.id IS NOT NULL))
           AND (@filter <> 'done' OR state.done)
           AND (@filter <> 'snoozed' OR state.snoozed_until > @now)
           AND (@filter <> 'following' OR e.item_id IN (
               SELECT f.item_id FROM collaboration_state f WHERE f.tenant_id = @tenant_id AND f.principal_id = @me AND f.following))
           AND (@filter <> 'assignments' OR (e.kind = 'assign' AND @me = ANY(e.target_ids)))
           AND (@filter <> 'reviews' OR (e.kind = 'review' AND @me = ANY(e.target_ids)))
           AND (@filter <> 'mentions' OR e.kind IN ('comment','reply'))
           AND (@filter <> 'replies' OR e.kind = 'reply')
           AND (@person IS NULL OR e.actor_id = @person) AND (@since IS NULL OR e.created_at >= @since)
           AND item.lifecycle_state = 'active' AND item.template_id IS NULL AND item.type IN ('note', 'folder', 'spreadsheet', 'canvas')
           AND item.id <> ALL(@closed_lock_ids) AND {ItemLockSql.ItemIsNotUnderClosedLock}
           AND {ItemVisibilitySql.NoHiddenStoredAncestor("item.id")}{PetWithholdSql.AndNotWithheld(petTurn, "item.id")}
           AND (e.thread_id IS NULL OR (root.id IS NOT NULL AND item.settings->'comments' = 'true'::jsonb))
           AND CASE @filter
             WHEN 'activity' THEN true
             WHEN 'decisions' THEN e.kind IN ('decision','approve','changes','withdraw','publish','rollback','unpublish')
             WHEN 'edits' THEN e.kind = 'edit'
             WHEN 'unseen' THEN e.seq > coalesce(@after, page.seen_through,0) AND e.actor_id <> @me
             WHEN 'done' THEN true
             WHEN 'snoozed' THEN true
             ELSE NOT flags.done AND (state.snoozed_until IS NULL OR state.snoozed_until <= @now)
               AND (e.actor_id <> @me OR e.kind = 'assign')
               AND CASE @filter
                 WHEN 'mentions' THEN flags.mentioned
                 WHEN 'replies' THEN flags.directed
                 WHEN 'following' THEN flags.following
                 WHEN 'assignments' THEN true
                 WHEN 'reviews' THEN true
                 ELSE flags.directed OR flags.following
               END
               AND (e.kind <> 'assign' OR (root.resolved_at IS NULL AND NOT EXISTS (
                   SELECT 1 FROM collaboration_event newer WHERE newer.tenant_id = e.tenant_id
                    AND newer.workspace_id = e.workspace_id AND newer.thread_id = e.thread_id AND newer.kind = 'assign' AND newer.seq > e.seq)))
               AND (e.kind <> 'review' OR NOT EXISTS (
                   SELECT 1 FROM collaboration_event newer WHERE newer.tenant_id = e.tenant_id
                    AND newer.workspace_id = e.workspace_id AND newer.item_id = e.item_id AND newer.review_id IS NOT NULL AND newer.seq > e.seq
                    AND (newer.kind IN ('withdraw','review','changes') OR newer.actor_id = @me)))
           END
         ORDER BY e.seq DESC LIMIT 51
        """;
}
