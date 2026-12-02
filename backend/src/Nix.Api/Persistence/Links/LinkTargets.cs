using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;

namespace Nix.Persistence.Links;

/// <inheritdoc />
public sealed class LinkTargets(NixDbContext database) : ILinkTargets
{
    /// <inheritdoc />
    public async Task AddAsync(Guid tenantId, Guid linkItemId, Guid targetItemId, Guid createdBy, DateTimeOffset now, CancellationToken cancellationToken) =>
        await database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO item_link_target (tenant_id, item_id, target_item_id, created_by, created_at)
            VALUES ({tenantId}, {linkItemId}, {targetItemId}, {createdBy}, {now})
            """, cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<IReadOnlyList<Guid>> TargetsAsync(Guid linkItemId, CancellationToken cancellationToken) =>
        await database.Database.SqlQuery<Guid>($"""
            SELECT target_item_id AS "Value" FROM item_link_target WHERE item_id = {linkItemId}
            """).ToListAsync(cancellationToken).ConfigureAwait(false);
}
