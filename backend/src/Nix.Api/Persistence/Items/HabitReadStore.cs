using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using Npgsql;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Items;

internal readonly record struct HabitChild(ItemId Parent, ItemId Id, string? Properties);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class HabitReadStore(
    NixDbContext database, INixSessionContextAccessor session, NixSqlExecutor sql,
    CredentialSessionContext credential, TimeProvider clock)
{
    private TenantId Tenant => session.Current?.TenantId ?? throw new InvalidOperationException("A tenant session is required.");

    internal async Task<Dictionary<ItemId, Item>> VisibleAsync(
        WorkspaceId workspace, ItemId[] ids, CancellationToken cancellationToken)
    {
        var locks = await LockFilterParameters.ClosedLocksAsync(sql, Tenant, credential, clock, cancellationToken).ConfigureAwait(false);
        return await database.Items.FromSqlRaw(NavigationSql.Habits, Uuid("tenant_id", Tenant.Value),
                Uuid("workspace", workspace.Value), UuidArray("ids", [.. ids.Select(id => id.Value)]), locks)
            .IgnoreQueryFilters().AsNoTracking().ToDictionaryAsync(row => row.Id, cancellationToken).ConfigureAwait(false);
    }

    internal async Task<ILookup<ItemId, HabitChild>> ChildrenAsync(
        WorkspaceId workspace, IEnumerable<ItemId> visible, int limit, CancellationToken cancellationToken)
    {
        var result = new List<HabitChild>();
        await foreach (var child in sql.QueryAsync<HabitChild, ChildMapper>(NavigationSql.HabitHistory, default,
            [Uuid("tenant_id", Tenant.Value), Uuid("workspace", workspace.Value),
                UuidArray("parents", [.. visible.Select(id => id.Value)]), Integer("max", limit)],
            cancellationToken).ConfigureAwait(false))
        {
            result.Add(child);
        }

        return result.ToLookup(child => child.Parent);
    }

    private readonly struct ChildMapper : INixRowMapper<HabitChild>
    {
        public HabitChild Map(NpgsqlDataReader reader) => new(
            ItemId.From(reader.GetGuid(0)), ItemId.From(reader.GetGuid(1)), reader.IsDBNull(2) ? null : reader.GetString(2));
    }
}
