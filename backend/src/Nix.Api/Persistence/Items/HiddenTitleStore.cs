using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Persistence.Locks;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using Npgsql;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Items;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class HiddenTitleStore(
    INixSessionContextAccessor session, NixSqlExecutor sql, CredentialSessionContext credential, TimeProvider clock)
{
    internal async Task<IReadOnlyDictionary<ItemId, string?>> ReadAsync(
        ItemId[] ids, IReadOnlyList<WorkspaceId> readable, CancellationToken cancellationToken)
    {
        var tenant = session.Current?.TenantId ?? throw new InvalidOperationException("A tenant session is required.");
        var locks = await LockFilterParameters.ClosedLocksAsync(sql, tenant, credential, clock, cancellationToken).ConfigureAwait(false);
        var titles = new Dictionary<ItemId, string?>();
        await foreach (var row in sql.QueryAsync<(ItemId Id, string? Title), TitleMapper>(NavigationSql.HiddenTitles, default,
            [Uuid("tenant_id", tenant.Value), UuidArray("ids", [.. ids.Select(id => id.Value).Distinct()]),
                UuidArray("workspace_ids", [.. readable.Select(id => id.Value)]), locks], cancellationToken).ConfigureAwait(false))
        {
            titles.Add(row.Id, row.Title);
        }

        return titles;
    }

    private readonly struct TitleMapper : INixRowMapper<(ItemId, string?)>
    {
        public (ItemId, string?) Map(NpgsqlDataReader reader) =>
            (ItemId.From(reader.GetGuid(0)), reader.IsDBNull(1) ? null : reader.GetString(1));
    }
}
