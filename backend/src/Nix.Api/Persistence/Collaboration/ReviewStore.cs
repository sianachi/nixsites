using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;

namespace Nix.Persistence.Collaboration;

internal sealed record PageVersion(Guid ItemId, Guid? DocId, long? HeadSeq, string Type,
    string? Properties, string? Schema, string? Views)
{
    // These strings come from the same jsonb::text projection as SiteEligibilitySql. Use the
    // immutable manifest candidate itself at publish time, never a second read of the live note.
    internal string Stamp => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        FormattableString.Invariant($"{ItemId:D}\n{DocId:D}\n{HeadSeq}\n{Type}\n{Properties}\n{Schema}\n{Views}"))));

    internal static PageVersion From(EligiblePage page) =>
        new(page.Id.Value, page.DocId, page.HeadSeq, page.Type, page.Properties, page.Schema, page.Views);
}

internal sealed record ReviewRecord(Guid ItemId, Guid Id, Guid RequesterId, Guid[] Reviewers, string[] ReviewerNames, string[] ReviewerNotes, Guid[] Approved,
    Guid[] Changes, string Version, long? HeadSeq, DateTimeOffset? DueAt, string? Detail)
{
    internal string Status(string version) => Version != version ? "stale"
        : Changes.Length != 0 ? "changes"
        : Reviewers.Length != 0 && Reviewers.All(Approved.Contains) ? "approved" : "pending";
}

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Scoped dependency injection.")]
internal sealed class ReviewStore(NixDbContext db, INixSessionContextAccessor session)
{
    private Guid Tenant => (session.Current ?? throw new InvalidOperationException("A session is required.")).TenantId.Value;

    // Serialize competing transitions on the source item. Subsequent reads use fresh snapshots
    // after the lock wait, including a recheck of the version supplied by the reviewer.
    internal Task LockAsync(ItemId item, CancellationToken stop) =>
        db.Database.ExecuteSqlAsync($"""
            SELECT id FROM item WHERE tenant_id = {Tenant} AND id = {item.Value} FOR UPDATE
            """, stop);

    internal Task<PageVersion?> VersionAsync(ItemId id, WorkspaceId workspace, CancellationToken stop) =>
        db.Database.SqlQuery<PageVersion>($"""
            SELECT i.id AS "ItemId", d.doc_id AS "DocId", d.head_seq AS "HeadSeq", i.type AS "Type",
                   i.properties::text AS "Properties", i.schema::text AS "Schema", i.views::text AS "Views"
              FROM item i LEFT JOIN content_doc d ON d.tenant_id = i.tenant_id AND d.item_id = i.id
             WHERE i.tenant_id = {Tenant} AND i.id = {id.Value} AND i.workspace_id = {workspace.Value}
               AND i.lifecycle_state = 'active' AND i.template_id IS NULL
            """).SingleOrDefaultAsync(stop);

    internal Task<List<ReviewRecord>> CurrentAsync(WorkspaceId workspace, Guid[] items, CancellationToken stop) =>
        db.Database.SqlQuery<ReviewRecord>($"""
            SELECT r.item_id AS "ItemId", r.id AS "Id", r.actor_id AS "RequesterId", r.target_ids AS "Reviewers",
                   ARRAY(SELECT coalesce(p.display_name, 'Former member') FROM unnest(r.target_ids) WITH ORDINALITY t(id, ord)
                     LEFT JOIN principal p ON p.tenant_id = r.tenant_id AND p.principal_id = t.id ORDER BY t.ord) AS "ReviewerNames",
                   ARRAY(SELECT coalesce((SELECT a.detail FROM collaboration_event a
                       WHERE a.tenant_id = r.tenant_id AND a.item_id = r.item_id AND a.review_id = r.id AND a.actor_id = t.id
                         AND a.kind IN ('approve','changes') ORDER BY a.seq DESC LIMIT 1), '')
                     FROM unnest(r.target_ids) WITH ORDINALITY t(id, ord) ORDER BY t.ord) AS "ReviewerNotes",
                   ARRAY(SELECT a.actor_id FROM collaboration_event a WHERE a.tenant_id = r.tenant_id
                     AND a.item_id = r.item_id AND a.review_id = r.id AND a.kind = 'approve') AS "Approved",
                   ARRAY(SELECT a.actor_id FROM collaboration_event a WHERE a.tenant_id = r.tenant_id
                     AND a.item_id = r.item_id AND a.review_id = r.id AND a.kind = 'changes') AS "Changes",
                   r.version AS "Version", r.head_seq AS "HeadSeq", r.due_at AS "DueAt", r.detail AS "Detail"
              FROM (
                SELECT DISTINCT ON (item_id) * FROM collaboration_event
                 WHERE tenant_id = {Tenant} AND workspace_id = {workspace.Value} AND item_id = ANY({items})
                   AND review_id IS NOT NULL AND kind IN ('review','withdraw')
                 ORDER BY item_id, seq DESC
              ) r WHERE r.kind = 'review'
            """).ToListAsync(stop);
}
