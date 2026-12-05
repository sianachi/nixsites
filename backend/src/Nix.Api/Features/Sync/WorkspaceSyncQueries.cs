using System.Text.Json.Nodes;
using Nix.Abstractions;
using Nix.Domain.Sync;
using Nix.Domain.Tenancy;
using Nix.Features.Views;
using Nix.Messaging;

namespace Nix.Features.Sync;

/// <summary>Reads one complete-enumeration page.</summary>
public sealed record GetWorkspaceSyncSnapshot(WorkspaceId WorkspaceId, long? Boundary, Guid? Cursor, int Limit) : IQuery<WorkspaceSyncSnapshot?>;

/// <summary>Reads one committed change page.</summary>
public sealed record GetWorkspaceSyncChanges(WorkspaceId WorkspaceId, long After, int Limit) : IQuery<WorkspaceSyncChanges?>;

/// <summary>Rechecks only identifiers held by the device.</summary>
public sealed record ReconcileWorkspaceSync(WorkspaceId WorkspaceId, IReadOnlyList<Guid> ItemIds) : IQuery<WorkspaceSyncReconciliation>;

/// <summary>Dispatches mirror reads through the tenant persistence port.</summary>
public sealed class WorkspaceSyncQueries(IWorkspaceSync sync, IItemSearch search, IPermissionResolver permissions) :
    IQueryHandler<GetWorkspaceSyncSnapshot, WorkspaceSyncSnapshot?>,
    IQueryHandler<GetWorkspaceSyncChanges, WorkspaceSyncChanges?>,
    IQueryHandler<ReconcileWorkspaceSync, WorkspaceSyncReconciliation>
{
    /// <inheritdoc />
    public async ValueTask<WorkspaceSyncSnapshot?> HandleAsync(GetWorkspaceSyncSnapshot query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var page = await sync.SnapshotAsync(query.WorkspaceId, query.Boundary, query.Cursor, query.Limit, cancellationToken).ConfigureAwait(false);
        if (page is not null)
        {
            await HidePositionsAsync(page.Items, cancellationToken).ConfigureAwait(false);
        }

        return page;
    }

    /// <inheritdoc />
    public async ValueTask<WorkspaceSyncChanges?> HandleAsync(GetWorkspaceSyncChanges query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var page = await sync.ChangesAsync(query.WorkspaceId, query.After, query.Limit, cancellationToken).ConfigureAwait(false);
        if (page is not null)
        {
            await HidePositionsAsync(page.Items, cancellationToken).ConfigureAwait(false);
        }

        return page;
    }

    /// <inheritdoc />
    public async ValueTask<WorkspaceSyncReconciliation> HandleAsync(ReconcileWorkspaceSync query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var page = await sync.ReconcileAsync(query.WorkspaceId, query.ItemIds, cancellationToken).ConfigureAwait(false);
        await HidePositionsAsync(page.Items, cancellationToken).ConfigureAwait(false);
        return page;
    }

    // A saved graph position is an item id: the views leaving through sync list only ids the
    // caller can read, as GET /items/{id}/views does. One lookup per page, none without positions.
    private async ValueTask HidePositionsAsync(IReadOnlyList<NativeItemSnapshot> items, CancellationToken cancellationToken)
    {
        var lists = items
            .SelectMany(item => item.Views?["views"] is JsonArray views ? views : [])
            .Select(view => view?["graph"]?["positions"] as JsonArray)
            .OfType<JsonArray>()
            .ToList();
        var ids = lists.SelectMany(list => list).Select(position => Guid.TryParse(position?["itemId"]?.GetValue<string>(), out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty).Distinct().ToList();
        if (ids.Count == 0)
        {
            return;
        }

        var readable = await GraphPositionVisibility.ReadableAsync(search, permissions, ids, cancellationToken).ConfigureAwait(false);
        foreach (var list in lists)
        {
            for (var index = list.Count - 1; index >= 0; index--)
            {
                if (!Guid.TryParse(list[index]?["itemId"]?.GetValue<string>(), out var id) || !readable.Contains(id))
                {
                    list.RemoveAt(index);
                }
            }
        }
    }
}
