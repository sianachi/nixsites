using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Tenancy;

namespace Nix.Persistence.Collaboration;

internal sealed record AccessRequestRow(Guid Id, Guid PrincipalId, string Name, DateTimeOffset CreatedAt);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Scoped dependency injection.")]
internal sealed class AccessRequests(NixDbContext db, INixSessionContextAccessor session)
{
    private NixSessionContext Actor => session.Current ?? throw new InvalidOperationException("A session is required.");

    // Always return the same acknowledgement, even for unknown, closed or foreign workspaces.
    internal Task RequestAsync(WorkspaceId workspace, CancellationToken stop) =>
        db.Database.ExecuteSqlAsync($"""
            INSERT INTO workspace_access_request (tenant_id, workspace_id, id, principal_id)
            SELECT w.tenant_id, w.workspace_id, gen_random_uuid(), p.principal_id
            FROM workspace w JOIN principal p ON p.tenant_id = w.tenant_id
            WHERE w.tenant_id = {Actor.TenantId.Value} AND w.workspace_id = {workspace.Value}
              AND p.principal_id = {Actor.PrincipalId.Value} AND p.status = 'active' AND p.kind = 'user'
              AND p.email_verified AND p.email_normalized IS NOT NULL
              AND w.lifecycle_state = 'active' AND NOT w.membership_locked
              AND NOT EXISTS (SELECT 1 FROM workspace_invitation i WHERE i.tenant_id = w.tenant_id
                AND i.workspace_id = w.workspace_id AND i.target_principal_id = p.principal_id AND i.status = 'pending')
              AND NOT EXISTS (SELECT 1 FROM workspace_member m WHERE m.tenant_id = w.tenant_id
                AND m.workspace_id = w.workspace_id AND ((m.subject_type = 'principal' AND m.subject_id = p.principal_id)
                  OR (m.subject_type = 'group' AND EXISTS (SELECT 1 FROM group_membership g
                    WHERE g.tenant_id = m.tenant_id AND g.group_id = m.subject_id AND g.principal_id = p.principal_id))))
            ON CONFLICT DO NOTHING
            """, stop);

    internal Task<List<AccessRequestRow>> PendingAsync(WorkspaceId workspace, CancellationToken stop) =>
        db.Database.SqlQuery<AccessRequestRow>($"""
            SELECT r.id AS "Id", r.principal_id AS "PrincipalId", p.display_name AS "Name", r.created_at AS "CreatedAt"
            FROM workspace_access_request r JOIN principal p ON p.tenant_id = r.tenant_id AND p.principal_id = r.principal_id
            WHERE r.tenant_id = {Actor.TenantId.Value} AND r.workspace_id = {workspace.Value} AND r.decision IS NULL
              AND p.status = 'active' AND p.kind = 'user'
            ORDER BY r.created_at LIMIT 100
            """).ToListAsync(stop);

    internal async Task<Guid?> LockAsync(WorkspaceId workspace, Guid request, CancellationToken stop)
    {
        var rows = await db.Database.SqlQuery<Guid>($"""
            SELECT principal_id AS "Value" FROM workspace_access_request
            WHERE tenant_id = {Actor.TenantId.Value} AND workspace_id = {workspace.Value} AND id = {request}
              AND decision IS NULL FOR UPDATE
            """).ToListAsync(stop).ConfigureAwait(false);
        return rows.Count == 1 ? rows[0] : null;
    }

    internal Task DecideAsync(WorkspaceId workspace, Guid request, string decision, CancellationToken stop) =>
        db.Database.ExecuteSqlAsync($"""
            UPDATE workspace_access_request SET decision = {decision}, decided_by = {Actor.PrincipalId.Value},
              decided_at = clock_timestamp()
            WHERE tenant_id = {Actor.TenantId.Value} AND workspace_id = {workspace.Value} AND id = {request}
              AND decision IS NULL
            """, stop);
}
