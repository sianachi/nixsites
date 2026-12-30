using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Collaboration;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Materialized by EF Core from the bounded visit query.")]
internal sealed record VisitEvent(long Seq, long After, string Name);

internal sealed record ActivityEntry(long Seq, Guid Id, Guid ItemId, string Title, Guid ActorId, string Actor,
    string Kind, Guid? ThreadId, string? Detail, Guid? TaskId, Guid? ReviewId, long? HeadSeq, DateTimeOffset CreatedAt,
    DateTimeOffset? DueAt, string[] Targets, bool Mentioned, bool Directed, bool Following, bool Unseen,
    bool Done, DateTimeOffset? SnoozedUntil, bool Resolved);

internal sealed record ThreadInfo(Guid ThreadId, Guid? AssignmentId, Guid? AssigneeId, string? Assignee,
    DateTimeOffset? DueAt, Guid? TaskId, bool Following, bool Acknowledged, int Acknowledgements);

internal sealed record CollaborationEvent(string Kind, Guid? ThreadId = null, Guid[]? Targets = null,
    string? Detail = null, DateTimeOffset? DueAt = null, Guid? TaskId = null, Guid? ReviewId = null, PageVersion? Version = null);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Scoped dependency injection.")]
internal sealed class ActivityStore(NixDbContext db, NixSqlExecutor sql, INixSessionContextAccessor session,
    CredentialSessionContext credential, AccessTokenSessionContext scope, TimeProvider clock)
{
    private NixSessionContext Actor => session.Current ?? throw new InvalidOperationException("A session is required.");
    private Guid Tenant => Actor.TenantId.Value;
    private Guid Me => Actor.PrincipalId.Value;

    internal Task<List<VisitEvent>> SinceVisitAsync(Item item, bool commentsEnabled, CancellationToken stop) =>
        db.Database.SqlQuery<VisitEvent>($"""
            SELECT e.seq AS "Seq", boundary.previous AS "After", coalesce(p.display_name,'Former member') AS "Name"
            FROM collaboration_event e
            CROSS JOIN (SELECT coalesce((SELECT s.seen_through FROM collaboration_state s
                  WHERE s.tenant_id = {Tenant} AND s.principal_id = {Me}
                    AND s.item_id = {item.Id.Value} AND s.subject_id = {item.Id.Value}),0) AS previous) boundary
            LEFT JOIN principal p ON p.tenant_id = e.tenant_id AND p.principal_id = e.actor_id
            WHERE e.tenant_id = {Tenant} AND e.workspace_id = {item.WorkspaceId.Value} AND e.item_id = {item.Id.Value}
              AND e.actor_id <> {Me} AND ({commentsEnabled} OR e.thread_id IS NULL)
              AND e.seq > boundary.previous
            ORDER BY e.seq DESC LIMIT 51
            """).ToListAsync(stop);

    internal async Task<List<ActivityEntry>> ListAsync(WorkspaceId workspace, Guid? item, long before,
        string filter, Guid? person, DateTimeOffset? since, long? after, CancellationToken stop)
    {
        return await db.Database.SqlQueryRaw<ActivityEntry>(CollaborationSql.Activity(scope.IsPetTurn, filter),
            Uuid("tenant_id", Tenant), Uuid("workspace_id", workspace.Value), Uuid("me", Me), Boolean("pet", scope.IsPetTurn), Uuid("item_id", item),
            Int8("before", before), Int8("after", after), Text("filter", filter), Uuid("person", person), Timestamp("since", since),
            Timestamp("now", clock.GetUtcNow()),
            await LockFilterParameters.ClosedLocksAsync(sql, Actor.TenantId, credential, clock, stop).ConfigureAwait(false))
            .ToListAsync(stop).ConfigureAwait(false);
    }

    internal Task<string?> PendingNoticeAsync(Item item, Guid id, bool commentsEnabled, CancellationToken stop) =>
        db.Database.SqlQuery<string>($"""
            SELECT e.kind AS "Value"
              FROM collaboration_event e
              LEFT JOIN collaboration_state s ON s.tenant_id = e.tenant_id AND s.item_id = e.item_id
                AND s.subject_id = e.id AND s.principal_id = {Me}
              LEFT JOIN note_comment root ON root.tenant_id = e.tenant_id AND root.id = e.thread_id
                AND root.item_id = e.item_id
             WHERE e.tenant_id = {Tenant} AND e.workspace_id = {item.WorkspaceId.Value} AND e.item_id = {item.Id.Value}
               AND e.id = {id} AND {Me} = ANY(e.target_ids) AND NOT coalesce(s.done,false)
               AND (s.snoozed_until IS NULL OR s.snoozed_until <= {clock.GetUtcNow()})
               AND (e.thread_id IS NULL OR ({commentsEnabled} AND root.id IS NOT NULL AND root.resolved_at IS NULL))
               AND NOT EXISTS (SELECT 1 FROM collaboration_event newer
                 WHERE newer.tenant_id = e.tenant_id AND newer.workspace_id = e.workspace_id
                   AND newer.item_id = e.item_id AND newer.seq > e.seq
                   AND ((e.kind = 'assign' AND newer.thread_id = e.thread_id AND newer.kind = 'assign')
                     OR (e.kind = 'review' AND newer.review_id IS NOT NULL
                       AND (newer.kind IN ('withdraw','review','changes') OR newer.actor_id = {Me}))))
            """).SingleOrDefaultAsync(stop);

    internal async Task<List<ThreadInfo>> ThreadsAsync(Item item, CancellationToken stop, Guid? thread = null) =>
        await db.Database.SqlQueryRaw<ThreadInfo>(CollaborationSql.Threads,
            Uuid("tenant_id", Tenant), Uuid("workspace_id", item.WorkspaceId.Value), Uuid("me", Me),
            Uuid("item_id", item.Id.Value), Uuid("thread_id", thread),
            await LockFilterParameters.ClosedLocksAsync(sql, Actor.TenantId, credential, clock, stop).ConfigureAwait(false))
            .ToListAsync(stop).ConfigureAwait(false);

    internal Task<bool> HasActiveTaskAsync(Item item, Guid thread, CancellationToken stop) =>
        db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM collaboration_event e
              JOIN item t ON e.tenant_id = t.tenant_id AND e.task_id = t.id AND t.lifecycle_state = 'active'
              WHERE e.tenant_id = {Tenant} AND e.workspace_id = {item.WorkspaceId.Value} AND e.item_id = {item.Id.Value}
                AND e.thread_id = {thread} AND e.kind = 'task') AS "Value"
            """).SingleAsync(stop);

    internal async Task<bool?> LockThreadAsync(Item item, Guid thread, CancellationToken stop)
    {
        var rows = await db.Database.SqlQuery<bool>($"""
            SELECT c.resolved_at IS NOT NULL AS "Value" FROM note_comment c
              JOIN item i ON i.tenant_id = c.tenant_id AND i.id = c.item_id
             WHERE c.tenant_id = {Tenant} AND c.item_id = {item.Id.Value} AND c.id = {thread} AND c.thread_id = c.id
               AND i.workspace_id = {item.WorkspaceId.Value} AND i.settings->'comments' = 'true'::jsonb
               AND i.lifecycle_state = 'active' AND i.template_id IS NULL FOR UPDATE OF c
            """).ToListAsync(stop).ConfigureAwait(false);
        return rows.Count == 1 ? rows[0] : null;
    }

    internal Task<bool> FollowingAsync(ItemId item, CancellationToken stop) =>
        db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM collaboration_state WHERE tenant_id = {Tenant} AND principal_id = {Me}
              AND item_id = {item.Value} AND subject_id = item_id AND following) AS "Value"
            """).SingleAsync(stop);

    internal Task<bool> HasConversationAsync(WorkspaceId workspace, Guid person, CancellationToken stop) =>
        db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM direct_conversation c
              WHERE c.tenant_id = {Tenant} AND c.workspace_id = {workspace.Value}
                AND ((c.first_principal = {Me} AND c.second_principal = {person})
                  OR (c.first_principal = {person} AND c.second_principal = {Me}))) AS "Value"
            """).SingleAsync(stop);

    internal Task<bool> MembersAsync(WorkspaceId workspace, Guid[] targets, bool needComment, CancellationToken stop) =>
        db.Database.SqlQueryRaw<bool>(CollaborationSql.Members, Uuid("tenant_id", Tenant),
            Uuid("workspace_id", workspace.Value), UuidArray("targets", targets), Boolean("need_comment", needComment))
            .SingleAsync(stop);

    internal async Task<Guid> AppendAsync(Item item, CollaborationEvent entry, CancellationToken stop)
    {
        var id = entry.Kind == "review" ? entry.ReviewId!.Value : Guid.CreateVersion7();
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO collaboration_event
                (tenant_id, workspace_id, item_id, actor_id, id, kind, thread_id, target_ids, detail, due_at,
                 task_id, review_id, version, head_seq)
            VALUES ({Tenant}, {item.WorkspaceId.Value}, {item.Id.Value}, {Me}, {id}, {entry.Kind},
                    {entry.ThreadId}, {entry.Targets ?? Array.Empty<Guid>()}, {entry.Detail}, {entry.DueAt},
                    {entry.TaskId}, {entry.ReviewId}, {entry.Version?.Stamp}, {entry.Version?.HeadSeq})
            """, stop).ConfigureAwait(false);
        return id;
    }

    internal Task<int> FollowAsync(ItemId item, Guid subject, bool follow, CancellationToken stop) =>
        db.Database.ExecuteSqlAsync($"""
            INSERT INTO collaboration_state (tenant_id, principal_id, item_id, subject_id, following)
            VALUES ({Tenant}, {Me}, {item.Value}, {subject}, {follow})
            ON CONFLICT (tenant_id, principal_id, item_id, subject_id) DO UPDATE SET following = excluded.following
            """, stop);

    internal Task<int> VisitAsync(Item item, long through, CancellationToken stop) =>
        db.Database.ExecuteSqlAsync($"""
            INSERT INTO collaboration_state (tenant_id, principal_id, item_id, subject_id, seen_through)
            SELECT {Tenant}, {Me}, {item.Id.Value}, {item.Id.Value}, seq FROM collaboration_event
             WHERE tenant_id = {Tenant} AND workspace_id = {item.WorkspaceId.Value} AND item_id = {item.Id.Value} AND seq = {through}
               AND (thread_id IS NULL OR {ItemSettings.Read(item.Settings).Comments})
            ON CONFLICT (tenant_id, principal_id, item_id, subject_id)
            DO UPDATE SET seen_through = greatest(collaboration_state.seen_through, excluded.seen_through)
            """, stop);

    internal Task<int> TriageAsync(Item item, Guid subject, bool done, DateTimeOffset? until, CancellationToken stop) =>
        db.Database.ExecuteSqlAsync($"""
            INSERT INTO collaboration_state (tenant_id, principal_id, item_id, subject_id, done, snoozed_until)
            SELECT {Tenant}, {Me}, {item.Id.Value}, id, {done}, {until} FROM collaboration_event
             WHERE tenant_id = {Tenant} AND workspace_id = {item.WorkspaceId.Value} AND item_id = {item.Id.Value} AND id = {subject}
               AND (thread_id IS NULL OR {ItemSettings.Read(item.Settings).Comments})
            ON CONFLICT (tenant_id, principal_id, item_id, subject_id)
            DO UPDATE SET done = excluded.done, snoozed_until = excluded.snoozed_until
            """, stop);
}
