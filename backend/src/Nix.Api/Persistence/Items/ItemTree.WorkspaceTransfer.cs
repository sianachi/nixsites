using Microsoft.EntityFrameworkCore;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Provisioning;
using Nix.Domain.Tenancy;
using Nix.Persistence.Authorization;
using Nix.Persistence.Sql.Statements;
using Npgsql;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Items;

public sealed partial class ItemTree
{
    /// <inheritdoc />
    public async ValueTask<string?> TransferWorkspaceAsync(
        ItemId id, WorkspaceId sourceWorkspaceId, WorkspaceId destinationWorkspaceId,
        ItemId? newParentId, ItemId? afterId, PrincipalId actor,
        DateTimeOffset at, CancellationToken cancellationToken)
    {
        // Share the file publisher's lock. Lock both buckets in a stable order so a replacement
        // upload cannot publish into a file while it changes workspace.
        await new AdvisoryLocks(_dbContext).LockWorkspaceTransferAsync(
            sourceWorkspaceId, destinationWorkspaceId, cancellationToken).ConfigureAwait(false);
        var tenant = Tenant;
        // Archive/delete takes a row lock, independent of the topology advisory lock. Keep
        // containment buckets stable until commit so the active-destination decision cannot race it.
        foreach (var workspace in new[] { sourceWorkspaceId, destinationWorkspaceId }.OrderBy(value => value.Value))
        {
            await _sql.ExecuteAsync("""
                SELECT workspace_id FROM workspace
                WHERE tenant_id = @tenant_id AND workspace_id = @workspace_id FOR SHARE
                """, [Uuid("tenant_id", tenant.Value), Uuid("workspace_id", workspace.Value)],
                cancellationToken).ConfigureAwait(false);
        }
        // The request resolver may have cached roles before a structural/membership wait.
        // Ask Core's same resolver against fresh rows after membership writers are excluded.
        var freshPermissions = new WorkspaceMembershipResolver(_sql, _session, _credential, _clock);
        if (!await freshPermissions.CanWriteWorkspaceAsync(sourceWorkspaceId, cancellationToken).ConfigureAwait(false)
            || !await freshPermissions.CanWriteWorkspaceAsync(destinationWorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return "Write access to the source or destination workspace changed. Reload before moving this item.";
        }
        var subtree = _dbContext.ItemClosure.AsNoTracking()
            .Where(edge => edge.TenantId == tenant && edge.WorkspaceId == sourceWorkspaceId && edge.AncestorId == id)
            .Select(edge => edge.DescendantId);
        await _sql.ExecuteAsync("""
            SELECT candidate.id FROM item candidate
            JOIN item_closure edge ON edge.tenant_id = candidate.tenant_id AND edge.descendant_id = candidate.id
            WHERE candidate.tenant_id = @tenant_id AND edge.ancestor_id = @item_id
              AND candidate.workspace_id = @workspace_id
            ORDER BY candidate.id FOR UPDATE OF candidate
            """, [Uuid("tenant_id", tenant.Value), Uuid("item_id", id.Value),
                Uuid("workspace_id", sourceWorkspaceId.Value)], cancellationToken).ConfigureAwait(false);
        var root = await FindAsync(id, cancellationToken).ConfigureAwait(false);
        if (root is null || root.WorkspaceId != sourceWorkspaceId)
        {
            return "The source item changed. Reload it before moving it.";
        }
        var count = await subtree.CountAsync(cancellationToken).ConfigureAwait(false);
        if (count == 0 || count > 10_000)
        {
            return "A workspace transfer can move at most 10,000 items at a time.";
        }
        // The closure counts a group chat the caller is not in; the item policy hides it, so the move would leave it behind.
        if (await _dbContext.Items.CountAsync(item => item.TenantId == tenant && subtree.Contains(item.Id), cancellationToken).ConfigureAwait(false) != count)
        {
            return "This branch holds something you cannot open, so it cannot move to another workspace.";
        }
        if (await _dbContext.Items.Where(item => item.TenantId == tenant && subtree.Contains(item.Id))
            .AnyAsync(item => item.LifecycleState == ItemLifecycleState.Purged, cancellationToken).ConfigureAwait(false))
        {
            return "A purged item cannot be moved to another workspace.";
        }
        if (await _dbContext.Items.Where(item => item.TenantId == tenant && subtree.Contains(item.Id))
            .AnyAsync(item => item.ManagedBy != null, cancellationToken).ConfigureAwait(false))
        {
            return "Unlink the calendar before moving its container or events to another workspace.";
        }
        // Any root generation: a purged root is replaced, and the successor's tree is guarded the same.
        var dailyRoots = DeterministicProvisioningId.DailyNotesRootGenerations(sourceWorkspaceId)
            .Select(ItemId.From).ToArray();
        if (await _dbContext.ItemClosure.AnyAsync(edge => edge.TenantId == tenant
            && dailyRoots.Contains(edge.AncestorId) && subtree.Contains(edge.DescendantId), cancellationToken).ConfigureAwait(false))
        {
            return "Daily notes and their folders belong to their workspace. Move their content into an ordinary note first.";
        }
        if (!await _dbContext.Workspaces.AnyAsync(workspace => workspace.TenantId == tenant
            && workspace.Id == destinationWorkspaceId && workspace.LifecycleState == WorkspaceLifecycleState.Active, cancellationToken).ConfigureAwait(false))
        {
            return "The destination workspace is no longer active.";
        }

        var sequence = await AllocateSiblingSequenceAsync(destinationWorkspaceId, newParentId, id, afterId, cancellationToken).ConfigureAwait(false);
        try
        {
            // Keep the internal closure range in place through the envelope update. The metadata
            // trigger moves document containment and refuses active workspace-bound operations.
            await _sql.ExecuteAsync(ClosureSql.DetachSubtree,
                [Uuid("tenant_id", tenant.Value), Uuid("item_id", id.Value)], cancellationToken).ConfigureAwait(false);
            await _dbContext.Items.Where(item => item.TenantId == tenant && subtree.Contains(item.Id))
                .ExecuteUpdateAsync(update => update
                    .SetProperty(item => item.WorkspaceId, destinationWorkspaceId)
                    .SetProperty(item => item.LastModifiedBy, actor)
                    .SetProperty(item => item.LastModifiedAt, at), cancellationToken).ConfigureAwait(false);
            // The subtree query used above is source-scoped; closure moves only after every item.
            await _dbContext.ItemClosure.Where(edge => edge.TenantId == tenant && subtree.Contains(edge.DescendantId))
                .ExecuteUpdateAsync(update => update.SetProperty(edge => edge.WorkspaceId, destinationWorkspaceId), cancellationToken).ConfigureAwait(false);
            await _dbContext.Items.Where(item => item.TenantId == tenant && item.Id == id)
                .ExecuteUpdateAsync(update => update.SetProperty(item => item.ParentId, newParentId)
                    .SetProperty(item => item.Seq, sequence), cancellationToken).ConfigureAwait(false);
            if (newParentId is { } parent)
            {
                await _sql.ExecuteAsync(ClosureSql.AttachSubtree,
                    [Uuid("tenant_id", tenant.Value), Uuid("workspace_id", destinationWorkspaceId.Value),
                        Uuid("item_id", id.Value), Uuid("parent_id", parent.Value)], cancellationToken).ConfigureAwait(false);
            }
            await _dbContext.Database.ExecuteSqlRawAsync("SET CONSTRAINTS item_workspace_parent IMMEDIATE", cancellationToken).ConfigureAwait(false);
        }
        catch (PostgresException exception) when (exception.ConstraintName is "item_workspace_transfer_allowed" or "item_workspace_parent")
        {
            // The failed statement marks this request transaction for rollback. No partial file,
            // closure or document metadata changes can be committed by a refused command.
            return "Finish active uploads and background jobs, then disable scoped automations before moving this item.";
        }

        // A chat that left its workspace must be configured again, through the acknowledgement,
        // before it answers from any workspace but its new one.
        var chatIds = await _dbContext.Database.SqlQuery<Guid>($"""
            SELECT item.id AS "Value" FROM item
            JOIN item_closure AS edge ON edge.tenant_id = item.tenant_id AND edge.descendant_id = item.id
            WHERE item.tenant_id = {tenant.Value} AND edge.ancestor_id = {id.Value} AND item.properties ? '$chat_config'
            """).ToListAsync(cancellationToken).ConfigureAwait(false) is { } rawIds
            ? rawIds.Select(ItemId.From).ToArray() : [];
        var chats = await _dbContext.Items.AsNoTracking()
            .Where(item => item.TenantId == tenant && chatIds.Contains(item.Id))
            .Select(item => new { item.Id, item.Properties })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        foreach (var chat in chats)
        {
            var kept = ConversationImportProperties.KeepOwnWorkspaceSources(chat.Properties, destinationWorkspaceId.Value);
            if (kept != chat.Properties)
            {
                await _dbContext.Items.Where(item => item.TenantId == tenant && item.Id == chat.Id)
                    .ExecuteUpdateAsync(update => update.SetProperty(item => item.Properties, kept), cancellationToken).ConfigureAwait(false);
            }
        }

        return null;
    }
}
