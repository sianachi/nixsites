using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Items;

/// <summary>Bounded reads from a target already authorized by GetItem in this request.</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class NavigationTree(
    NixDbContext database, NixSqlExecutor sql, CredentialSessionContext credential, TimeProvider clock)
{
    // Closure finds candidates. Never accept a gap, a cycle, a changed parent or a
    // different workspace as a path. The caller checks the target's grant again at exit.
    internal async Task<IReadOnlyList<Item>?> PathAsync(Item target, int maxDepth, CancellationToken cancellationToken)
    {
        var rows = await (
            from edge in database.ItemClosure.AsNoTracking()
            join item in database.Items.AsNoTracking() on edge.AncestorId equals item.Id
            where edge.TenantId == target.TenantId && edge.DescendantId == target.Id
                && edge.WorkspaceId == target.WorkspaceId && edge.Depth <= maxDepth
                && item.WorkspaceId == target.WorkspaceId && item.TenantId == target.TenantId
                && item.TemplateId == null && item.LifecycleState == ItemLifecycleState.Active
            orderby edge.Depth
            select item)
            .Take(maxDepth + 1)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        ItemId? expected = target.Id;
        var seen = new HashSet<ItemId>();
        foreach (var row in rows)
        {
            if (row.Id != expected || !seen.Add(row.Id))
            {
                return null;
            }

            expected = row.ParentId;
        }

        return rows.Count == 0 || (expected is { } next && (rows.Count <= maxDepth || seen.Contains(next)))
            || rows[0].ParentId != target.ParentId ? null : rows;
    }

    internal async Task<IReadOnlyList<Item>?> RepliesAsync(Item root, int limit, CancellationToken cancellationToken)
    {
        var locks = await LockFilterParameters.ClosedLocksAsync(sql, root.TenantId, credential, clock, cancellationToken)
            .ConfigureAwait(false);
        var closed = ((Guid[])locks.Value!).ToHashSet();
        if (closed.Contains(root.Id.Value))
        {
            return null;
        }

        var rows = await database.Items.FromSqlRaw(NavigationSql.Replies,
                Uuid("tenant_id", root.TenantId.Value), Uuid("workspace", root.WorkspaceId.Value),
                Uuid("root", root.Id.Value), locks, Integer("limit", limit))
            .IgnoreQueryFilters().AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        // A closed branch is sorted first even outside the newest page. Match
        // the old walker, which refuses the whole reply list in that case.
        return rows.Count > 0 && closed.Contains(rows[0].Id.Value) ? null : rows;
    }

    internal async ValueTask<bool> HasClosedAncestorAsync(
        Item target, IReadOnlyList<Item> rows, CancellationToken cancellationToken)
    {
        var locks = await LockFilterParameters.ClosedLocksAsync(sql, target.TenantId, credential, clock, cancellationToken)
            .ConfigureAwait(false);
        var closed = ((Guid[])locks.Value!).Select(ItemId.From).ToList();
        if (closed.Count == 0)
        {
            return false;
        }

        var ids = rows.Select(item => item.Id).ToArray();
        return await database.ItemClosure.AsNoTracking().AnyAsync(
            edge => edge.TenantId == target.TenantId && ids.Contains(edge.DescendantId) && closed.Contains(edge.AncestorId),
            cancellationToken).ConfigureAwait(false);
    }

    internal async Task<IReadOnlyList<Item>> SiblingsAsync(
        Item target, Guid[] parents, long after, int limit, CancellationToken cancellationToken)
    {
        if (parents.Length == 0)
        {
            return [];
        }

        return await database.Items.FromSqlRaw(NavigationSql.Siblings,
                Uuid("tenant_id", target.TenantId.Value), Uuid("workspace", target.WorkspaceId.Value),
                UuidArray("parents", parents), Int8("after", after), Integer("limit", limit))
            .IgnoreQueryFilters().AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
    }
}
