using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Domain.Files;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Operations;
using Nix.Messaging;

namespace Nix.Features.Files.Uploads;

/// <summary>Requests inspection of a staged upload. The worker publishes the file later.</summary>
public sealed record QueueFileInspection(FileUploadId UploadId) : ICommand<WorkerJobRecord>;

public sealed class QueueFileInspectionHandler(
    IFileStore files,
    IWorkerJobStore jobs,
    INixSessionContextAccessor session) : ICommandHandler<QueueFileInspection, WorkerJobRecord>
{
    public async ValueTask<Result<WorkerJobRecord>> HandleAsync(
        QueueFileInspection command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var upload = await files.QueueInspectionAsync(command.UploadId, cancellationToken).ConfigureAwait(false);
        if (upload is not { Purpose: FileUploadPurposes.File })
        {
            return Result.Failure<WorkerJobRecord>(FileErrors.NotFound);
        }

        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var operation = await FileInspectionJobs.CreateAsync(
            jobs, scoped, WorkspaceId.From(upload.WorkspaceId), FileUploadId.From(upload.Id), cancellationToken).ConfigureAwait(false);
        return Result.Success(operation);
    }
}

/// <summary>Both client uploads and exports saved as files enqueue the same inspection after locking their upload.</summary>
internal static class FileInspectionJobs
{
    internal static ValueTask<WorkerJobRecord> CreateAsync(
        IWorkerJobStore jobs,
        NixSessionContext scoped,
        WorkspaceId workspaceId,
        FileUploadId uploadId,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Serialize(
            new FileInspectPayload(uploadId.Value),
            FilesJsonContext.Default.FileInspectPayload);
        return jobs.CreateAsync(
            scoped.TenantId,
            scoped.PrincipalId,
            workspaceId,
            "file.publish",
            $"file.publish:{uploadId.Value:D}",
            payload,
            cancellationToken);
    }
}

internal static class QueueFileInspectionEndpoint
{
    internal static async Task<IResult> Handle(
        Guid uploadId,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<QueueFileInspection, WorkerJobRecord>(
            new QueueFileInspection(FileUploadId.From(uploadId)),
            context.RequestAborted).ConfigureAwait(false);
        if (result.IsFailure)
        {
            return TypedResults.Problem(FileProblems.FromError(context, result.Error));
        }

        return OperationMapping.Accepted(result.Value);
    }
}
