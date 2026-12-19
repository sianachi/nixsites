using System.Text.Json;
using Nix.Abstractions;
using Nix.Abstractions.Importing;
using Nix.Abstractions.Workers;
using Nix.Domain.Importing;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Domain.Workers;
using Nix.Messaging;

namespace Nix.Features.DocumentImports;

public sealed record QueueDocumentImportPreview(DocumentImportId ImportId) : ICommand<WorkerJobRecord>;
public sealed record QueueDocumentImportCommit(DocumentImportId ImportId) : ICommand<WorkerJobRecord>;

/// <summary>Replays the attached operation before checking whether the import can start a new one.</summary>
public sealed class DocumentImportJobHandler(
    IDocumentImportStore imports,
    IWorkerJobStore jobs,
    INixSessionContextAccessor session)
    : ICommandHandler<QueueDocumentImportPreview, WorkerJobRecord>,
      ICommandHandler<QueueDocumentImportCommit, WorkerJobRecord>
{
    private NixSessionContext Session => session.Current
        ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");

    public async ValueTask<Result<WorkerJobRecord>> HandleAsync(
        QueueDocumentImportPreview command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var id = command.ImportId;
        var operation = await imports.GetAsync(id, cancellationToken).ConfigureAwait(false);
        if (operation is null)
        {
            return Result.Failure<WorkerJobRecord>(DocumentImportErrors.NotFound);
        }
        if (operation.PreviewJobId is { } existing)
        {
            return await ExistingAsync(existing, cancellationToken).ConfigureAwait(false);
        }
        if (operation.Status != DocumentImportStatuses.PendingUpload)
        {
            return Result.Failure<WorkerJobRecord>(DocumentImportErrors.PreviewUnavailable);
        }

        var job = await CreateAsync(
            id,
            WorkspaceId.From(operation.WorkspaceId),
            $"import.preview.{operation.Format}",
            $"import.preview:{id.Value:D}",
            cancellationToken).ConfigureAwait(false);
        var attached = await imports.AttachPreviewJobAsync(id, WorkerJobId.From(job.Id), cancellationToken).ConfigureAwait(false);
        return attached is null ? Result.Failure<WorkerJobRecord>(DocumentImportErrors.PreviewUnavailable) : Result.Success(job);
    }

    public async ValueTask<Result<WorkerJobRecord>> HandleAsync(
        QueueDocumentImportCommit command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var id = command.ImportId;
        var operation = await imports.GetAsync(id, cancellationToken).ConfigureAwait(false);
        if (operation is null)
        {
            return Result.Failure<WorkerJobRecord>(DocumentImportErrors.NotFound);
        }
        if (operation.CommitJobId is { } existing)
        {
            return await ExistingAsync(existing, cancellationToken).ConfigureAwait(false);
        }
        if (operation.Status != DocumentImportStatuses.PreviewReady)
        {
            return Result.Failure<WorkerJobRecord>(DocumentImportErrors.PreviewRequired);
        }

        var job = await CreateAsync(
            id,
            WorkspaceId.From(operation.WorkspaceId),
            "import.commit",
            $"import.commit:{id.Value:D}",
            cancellationToken).ConfigureAwait(false);
        var attached = await imports.AttachCommitJobAsync(id, WorkerJobId.From(job.Id), cancellationToken).ConfigureAwait(false);
        return attached is null ? Result.Failure<WorkerJobRecord>(DocumentImportErrors.CommitUnavailable) : Result.Success(job);
    }

    private async ValueTask<Result<WorkerJobRecord>> ExistingAsync(Guid id, CancellationToken cancellationToken)
    {
        var scoped = Session;
        var job = await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, id, cancellationToken).ConfigureAwait(false);
        return job is null ? Result.Failure<WorkerJobRecord>(DocumentImportErrors.NotFound) : Result.Success(job);
    }

    private ValueTask<WorkerJobRecord> CreateAsync(
        DocumentImportId id,
        WorkspaceId workspaceId,
        string kind,
        string key,
        CancellationToken cancellationToken)
    {
        var scoped = Session;
        var payload = JsonSerializer.Serialize(
            new DocumentImportJobPayload(id.Value),
            DocumentImportsJsonContext.Default.DocumentImportJobPayload);
        return jobs.CreateAsync(scoped.TenantId, scoped.PrincipalId, workspaceId, kind, key, payload, cancellationToken);
    }
}

internal static class DocumentImportServices
{
    internal static void AddDocumentImportHandlers(this IServiceCollection services)
    {
        services.AddScoped<ICommandHandler<QueueDocumentImportPreview, WorkerJobRecord>, DocumentImportJobHandler>();
        services.AddScoped<ICommandHandler<QueueDocumentImportCommit, WorkerJobRecord>, DocumentImportJobHandler>();
    }
}
