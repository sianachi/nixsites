using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;

namespace Nix.Persistence.Skills;

/// <inheritdoc />
public sealed class SkillStore(NixDbContext database) : ISkillStore
{
    private const string Select = """
        SELECT
        id AS "Id", workspace_id AS "WorkspaceId", owner_principal_id AS "OwnerPrincipalId", name AS "Name",
        description AS "Description", instructions AS "Instructions", files::text AS "Files", created_by AS "CreatedBy", created_at AS "CreatedAt" FROM pet_skill
        """;

    /// <inheritdoc />
    public async Task<IReadOnlyList<SkillRow>> ListAsync(Guid? workspaceId, Guid principalId, CancellationToken cancellationToken) =>
        workspaceId is { } w
            ? await database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE workspace_id = {0} ORDER BY name", w).ToListAsync(cancellationToken).ConfigureAwait(false)
            : await database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE owner_principal_id = {0} ORDER BY name", principalId).ToListAsync(cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<SkillRow?> FindAsync(Guid? workspaceId, Guid principalId, Guid id, CancellationToken cancellationToken) =>
        (workspaceId is { } w
            ? await database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE id = {0} AND workspace_id = {1}", id, w).ToListAsync(cancellationToken).ConfigureAwait(false)
            : await database.Database.SqlQueryRaw<SkillRow>(Select + " WHERE id = {0} AND owner_principal_id = {1}", id, principalId).ToListAsync(cancellationToken).ConfigureAwait(false))
        .FirstOrDefault();

    /// <inheritdoc />
    public async Task UpdateAsync(Guid id, string name, string description, string instructions, string filesJson, DateTimeOffset now, CancellationToken cancellationToken) =>
        await database.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE pet_skill SET name = {name}, description = {description}, instructions = {instructions},
                files = {filesJson}::jsonb, updated_at = {now} WHERE id = {id}
            """, cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task InsertAsync(Guid id, Guid tenantId, Guid principalId, Guid? workspaceId, string name, string description, string instructions, string filesJson,
        DateTimeOffset now, CancellationToken cancellationToken)
    {
        var owner = workspaceId is null ? principalId : (Guid?)null;
        await database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO pet_skill (id, tenant_id, workspace_id, owner_principal_id, name, description, instructions, files, created_by, created_at, updated_at)
            VALUES ({id}, {tenantId}, {workspaceId}, {owner}, {name}, {description}, {instructions}, {filesJson}::jsonb,
                {principalId}, {now}, {now})
            """, cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken) =>
        await database.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM pet_skill WHERE id = {id}", cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task CopyAsync(Guid newId, Guid sourceId, Guid workspaceId, Guid createdBy, DateTimeOffset now, CancellationToken cancellationToken) =>
        await database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO pet_skill (id, tenant_id, workspace_id, name, description, instructions, files, created_by, created_at, updated_at)
            SELECT {newId}, tenant_id, {workspaceId}, name, description, instructions, files, {createdBy}, {now}, {now}
            FROM pet_skill WHERE id = {sourceId}
            """, cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async Task<IReadOnlySet<Guid>> UsableAsync(Guid[] ids, Guid workspaceId, Guid principalId, CancellationToken cancellationToken) =>
        (await database.Database.SqlQuery<Guid>($"""
            SELECT id AS "Value" FROM pet_skill WHERE id = ANY({ids}) AND (workspace_id = {workspaceId} OR owner_principal_id = {principalId})
            """).ToListAsync(cancellationToken).ConfigureAwait(false)).ToHashSet();

    /// <inheritdoc />
    public async Task ReplaceEnabledAsync(Guid itemId, Guid tenantId, Guid principalId, Guid[] ids, DateTimeOffset now, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(ids);
        await database.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM chat_skill WHERE chat_item_id = {itemId} AND skill_id IN (SELECT id FROM pet_skill)", cancellationToken).ConfigureAwait(false);
        for (var index = 0; index < ids.Length; index++)
        {
            await database.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO chat_skill (tenant_id, chat_item_id, skill_id, enabled_by, created_at)
                VALUES ({tenantId}, {itemId}, {ids[index]}, {principalId}, {now.AddMilliseconds(index)})
                """, cancellationToken).ConfigureAwait(false);
        }
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<SkillRow>> EnabledAsync(Guid itemId, Guid principalId, CancellationToken cancellationToken) =>
        await database.Database.SqlQuery<SkillRow>($"""
            SELECT s.id AS "Id", s.workspace_id AS "WorkspaceId", s.owner_principal_id AS "OwnerPrincipalId", s.name AS "Name",
                   s.description AS "Description", s.instructions AS "Instructions", s.files::text AS "Files", s.created_by AS "CreatedBy", s.created_at AS "CreatedAt"
            FROM chat_skill cs
            JOIN pet_skill s ON s.id = cs.skill_id
            JOIN item i ON i.tenant_id = cs.tenant_id AND i.id = cs.chat_item_id
            WHERE cs.chat_item_id = {itemId} AND (s.workspace_id = i.workspace_id OR s.owner_principal_id = {principalId})
            ORDER BY cs.created_at, s.name
            """).ToListAsync(cancellationToken).ConfigureAwait(false);
}
