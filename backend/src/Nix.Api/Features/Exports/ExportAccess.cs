using Nix.Abstractions;
using Nix.Abstractions.Workers;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Domain.Workers;
using Nix.Messaging;

namespace Nix.Features.Exports;

internal static class ExportAccess
{
    internal static void AddExportHandlers(this IServiceCollection services)
    {
        services.AddScoped<IQueryHandler<FindExportSource, Result<Item>>, FindExportSourceHandler>();
        services.AddScoped<IQueryHandler<FindVisibleExport, Result<VisibleExport>>, FindVisibleExportHandler>();
    }

    internal static NixError SourceNotFound { get; } = new("exports.item_not_found", "No such item is visible.");
    internal static NixError NotFound { get; } = new("exports.not_found", "No such export is visible.");
    internal static NixError InvalidState { get; } = new("exports.state_invalid", "The durable export state could not be read safely.");
}

/// <summary>Check what the worker can export under the caller's delegation.</summary>
public readonly record struct FindExportSource(ItemId ItemId, bool Subtree) : IQuery<Result<Item>>;

public sealed class FindExportSourceHandler(
    IVisibleItems visible,
    IItemTree tree,
    AccessTokenSessionContext access,
    IItemLocks locks,
    IWorkspaceLocks workspaceLocks) : IQueryHandler<FindExportSource, Result<Item>>
{
    public async ValueTask<Result<Item>> HandleAsync(FindExportSource query, CancellationToken cancellationToken)
    {
        var lookup = await visible.FindAsync(
            query.ItemId, ItemAccess.Read, cancellationToken, lockJudgedByCaller: true).ConfigureAwait(false);
        if (lookup.IsFailure)
        {
            return Result.Failure<Item>(ExportAccess.SourceNotFound);
        }

        // An item-only export can include embedded descendants. A pet must never be able to
        // obtain a copy of a withheld body by exporting its parent.
        var item = lookup.Value;
        if (access.IsPetTurn && await tree.AnyWithheldFromPetsInSubtreeAsync(item.Id, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<Item>(ExportAccess.SourceNotFound);
        }

        // The worker's delegation carries no unlock. Refuse a locked source before queuing a
        // job that would produce an incomplete archive or fail during assembly.
        var locked = query.Subtree
            ? await locks.AnyInSubtreeAsync(item.Id, cancellationToken).ConfigureAwait(false)
            : (await locks.GetStateAsync(item.Id, cancellationToken).ConfigureAwait(false)).Locked;
        if (locked)
        {
            return Result.Failure<Item>(
                "exports.item_locked",
                query.Subtree
                    ? "This item or something under it is locked. Remove the lock, or export a part of the tree without it."
                    : "A locked item cannot be exported. Remove its lock first.");
        }
        if ((await workspaceLocks.GetStateAsync(item.WorkspaceId, cancellationToken).ConfigureAwait(false)).PasswordProtected)
        {
            return Result.Failure<Item>(
                "exports.workspace_protected",
                "Exports are not available in a password-protected workspace. Remove the workspace password to export.");
        }

        return Result.Success(item);
    }
}

public readonly record struct FindVisibleExport(WorkerJobId Id) : IQuery<Result<VisibleExport>>;

public sealed record VisibleExport(
    WorkerJobRecord Job,
    NixSessionContext Context,
    ExportJobPayload Payload,
    WorkerExportResult? Result);

/// <summary>Check the actor and current workspace access before exposing an existing export.</summary>
public sealed class FindVisibleExportHandler(
    IWorkerJobStore jobs,
    INixSessionContextAccessor session,
    IPermissionResolver permissions) : IQueryHandler<FindVisibleExport, Result<VisibleExport>>
{
    public async ValueTask<Result<VisibleExport>> HandleAsync(FindVisibleExport query, CancellationToken cancellationToken)
    {
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = await jobs.GetAsync(
            scoped.TenantId, scoped.PrincipalId, query.Id.Value, cancellationToken).ConfigureAwait(false);
        if (job is null || !job.Kind.StartsWith("export.", StringComparison.Ordinal))
        {
            return Result.Failure<VisibleExport>(ExportAccess.NotFound);
        }
        if (!ExportState.TryRead(job, out var payload, out var result))
        {
            return Result.Failure<VisibleExport>(ExportAccess.InvalidState);
        }
        if (!await permissions.CanReadWorkspaceAsync(WorkspaceId.From(payload.WorkspaceId), cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<VisibleExport>(ExportAccess.NotFound);
        }
        return Result.Success(new VisibleExport(job, scoped, payload, result));
    }
}
