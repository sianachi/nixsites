namespace Nix.Persistence.Sql.Statements;

/// <summary>Bounded interactive navigation queries, after workspace and target authorization.</summary>
public static class NavigationSql
{
    // Each recursive iteration sees exactly the previous breadth-first level.
    // Include the entire level that crosses 3,000 rows, even if very wide.
    // This is the legacy walk guard, distinct from the 300-row display limit.
    // Only pass ids through recursion. The tenant, workspace and parent index
    // supports each expansion. The visit limit also bounds recursion on damaged cycles.
    /// <summary>Newest connected messages, including a sentinel for older replies.</summary>
    public const string Replies = """
        WITH RECURSIVE walk(id, visited, closed) AS (
            SELECT @root::uuid, 0::bigint, false
            UNION ALL
            SELECT child.id, parent.visited + count(*) OVER (), child.id = ANY(@closed_lock_ids)
              FROM walk AS parent
              JOIN item AS child
                ON child.tenant_id = @tenant_id AND child.workspace_id = @workspace
               AND child.parent_id = parent.id
             WHERE parent.visited < 3000 AND NOT parent.closed
               AND child.type = 'message' AND child.lifecycle_state = 'active'
               AND child.template_id IS NULL
        )
        SELECT reply.*
          FROM walk
          JOIN item AS reply ON reply.tenant_id = @tenant_id AND reply.id = walk.id
         WHERE walk.id <> @root AND reply.workspace_id = @workspace
         ORDER BY walk.closed DESC, reply.created_at DESC, reply.id DESC
         LIMIT @limit
        """;

    // Enumerate a bounded prefix per path level, nearest parent first.
    // A continuation resumes the leading level at its last sequence number.
    /// <summary>Bounded sibling page across ordered parents.</summary>
    public const string Siblings = """
        SELECT child.*
          FROM unnest(@parents::uuid[]) WITH ORDINALITY AS level(parent_id, priority)
         CROSS JOIN LATERAL (
              SELECT i.*
                FROM item AS i
               WHERE i.tenant_id = @tenant_id AND i.workspace_id = @workspace
                 AND i.parent_id = level.parent_id
                 AND i.lifecycle_state = 'active' AND i.template_id IS NULL
                 AND (level.priority > 1 OR i.seq > @after)
               ORDER BY i.seq
               LIMIT @limit
         ) AS child
         ORDER BY level.priority, child.seq
         LIMIT @limit
        """;

    // At most 50 direct lookups. Match FindVisible's fail-closed ancestor
    // predicate and refuse the body for a lock on the item or any ancestor.
    /// <summary>Active trackers with open bodies in the requested workspace.</summary>
    public static readonly string Habits = $"""
        SELECT habit.*
          FROM item AS habit
         WHERE habit.tenant_id = @tenant_id AND habit.workspace_id = @workspace
           AND habit.id = ANY(@ids) AND habit.template_id IS NULL AND habit.lifecycle_state = 'active'
           AND NOT EXISTS (
               SELECT 1 FROM item_closure AS lock_path
                WHERE lock_path.tenant_id = @tenant_id AND lock_path.descendant_id = habit.id
                  AND lock_path.ancestor_id = ANY(@closed_lock_ids)
           )
           AND {ItemVisibilitySql.NoHiddenStoredAncestor("habit.id")}
        """;

    // Cap each individual history at the same overflow sentinel as the
    // one-habit reader. Non-check-in children still count towards this limit.
    /// <summary>The bounded history rows for configured trackers.</summary>
    public const string HabitHistory = """
        SELECT parent.id, child.id, child.properties
          FROM unnest(@parents::uuid[]) AS parent(id)
         CROSS JOIN LATERAL (
            SELECT i.id,
                   CASE WHEN jsonb_exists(i.properties, '$habit_check_in_date') THEN
                     jsonb_build_object('$habit_check_in_date', i.properties -> '$habit_check_in_date',
                                        '$habit_check_in_completed', i.properties -> '$habit_check_in_completed',
                                        '$habit_check_in_quantity', i.properties -> '$habit_check_in_quantity')
                   END AS properties
              FROM item AS i
             WHERE i.tenant_id = @tenant_id AND i.workspace_id = @workspace
               AND i.parent_id = parent.id AND i.lifecycle_state = 'active' AND i.template_id IS NULL
             ORDER BY i.seq
             LIMIT @max
         ) AS child
        """;

    /// <summary>A missing row is unavailable. A closed ancestor withholds the title and allows a retry.</summary>
    public static readonly string HiddenTitles = $"""
        SELECT item.id,
               CASE WHEN {ItemLockSql.ItemIsNotUnderClosedLock}
                    THEN CASE WHEN jsonb_typeof(item.properties -> 'title') = 'string'
                              THEN item.properties ->> 'title' ELSE '' END
               END AS title
          FROM item
         WHERE item.tenant_id = @tenant_id AND item.id = ANY(@ids)
           AND item.workspace_id = ANY(@workspace_ids)
           AND item.lifecycle_state = 'active' AND item.template_id IS NULL
           AND {ItemVisibilitySql.NoHiddenStoredAncestor("item.id")}
        """;
}
