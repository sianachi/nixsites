using System.Text.Json;
using Nix.Abstractions;
using Nix.Abstractions.Importing;
using Nix.Abstractions.Workers;
using Nix.Domain.Importing;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Domain.Workers;
using Nix.Messaging;

namespace Nix.Features.TemplateImports;

public sealed record QueueTemplateImportPreview(DocumentImportId ImportId) : ICommand<WorkerJobRecord>;
public sealed record QueueTemplateImportCommit(DocumentImportId ImportId, string ExpectedDigest) : ICommand<WorkerJobRecord>;

/// <summary>Replays the attached operation before checking whether the import can start a new one.</summary>
public sealed class TemplateImportJobHandler(
    IDocumentImportStore imports,
    IWorkerJobStore jobs,
    INixSessionContextAccessor session)
    : ICommandHandler<QueueTemplateImportPreview, WorkerJobRecord>,
      ICommandHandler<QueueTemplateImportCommit, WorkerJobRecord>
{
    private NixSessionContext Session => session.Current
        ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");

    public async ValueTask<Result<WorkerJobRecord>> HandleAsync(
        QueueTemplateImportPreview command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var id = command.ImportId;
        var operation = await imports.GetAsync(id, cancellationToken).ConfigureAwait(false);
        if (operation is null || !DocumentImportPurposes.IsTemplate(operation.Purpose))
        {
            return Result.Failure<WorkerJobRecord>(TemplateImportErrors.NotFound);
        }
        if (operation.PreviewJobId is { } existing)
        {
            return await ExistingAsync(existing, cancellationToken).ConfigureAwait(false);
        }
        if (operation.Status != DocumentImportStatuses.PendingUpload)
        {
            return Result.Failure<WorkerJobRecord>(TemplateImportErrors.PreviewUnavailable);
        }

        var job = await CreateAsync(
            id,
            WorkspaceId.From(operation.WorkspaceId),
            "template.preview",
            $"template.preview:{id.Value:D}",
            cancellationToken).ConfigureAwait(false);
        var attached = await imports.AttachPreviewJobAsync(id, WorkerJobId.From(job.Id), cancellationToken).ConfigureAwait(false);
        return attached is null ? Result.Failure<WorkerJobRecord>(TemplateImportErrors.PreviewUnavailable) : Result.Success(job);
    }

    public async ValueTask<Result<WorkerJobRecord>> HandleAsync(
        QueueTemplateImportCommit command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var id = command.ImportId;
        var operation = await imports.GetAsync(id, cancellationToken).ConfigureAwait(false);
        if (operation is null || !DocumentImportPurposes.IsTemplate(operation.Purpose))
        {
            return Result.Failure<WorkerJobRecord>(TemplateImportErrors.NotFound);
        }
        if (operation.CommitJobId is { } existing)
        {
            return await ExistingAsync(existing, cancellationToken).ConfigureAwait(false);
        }
        if (operation.Status != DocumentImportStatuses.PreviewReady
            || operation.SourceSha256 is null
            || !TemplateImportRules.DigestEquals(operation.SourceSha256, command.ExpectedDigest))
        {
            return Result.Failure<WorkerJobRecord>(TemplateImportErrors.PreviewRequired);
        }

        var job = await CreateAsync(
            id,
            WorkspaceId.From(operation.WorkspaceId),
            "template.commit",
            $"template.commit:{id.Value:D}",
            cancellationToken).ConfigureAwait(false);
        var attached = await imports.AttachCommitJobAsync(id, WorkerJobId.From(job.Id), cancellationToken).ConfigureAwait(false);
        return attached is null ? Result.Failure<WorkerJobRecord>(TemplateImportErrors.CommitUnavailable) : Result.Success(job);
    }

    private async ValueTask<Result<WorkerJobRecord>> ExistingAsync(Guid id, CancellationToken cancellationToken)
    {
        var scoped = Session;
        var job = await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, id, cancellationToken).ConfigureAwait(false);
        return job is null ? Result.Failure<WorkerJobRecord>(TemplateImportErrors.NotFound) : Result.Success(job);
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
            new TemplateImportJobPayload(id.Value),
            TemplateImportsJsonContext.Default.TemplateImportJobPayload);
        return jobs.CreateAsync(scoped.TenantId, scoped.PrincipalId, workspaceId, kind, key, payload, cancellationToken);
    }
}

internal static class TemplateImportServices
{
    internal static void AddTemplateImportHandlers(this IServiceCollection services)
    {
        services.AddScoped<ICommandHandler<QueueTemplateImportPreview, WorkerJobRecord>, TemplateImportJobHandler>();
        services.AddScoped<ICommandHandler<QueueTemplateImportCommit, WorkerJobRecord>, TemplateImportJobHandler>();
    }
}
