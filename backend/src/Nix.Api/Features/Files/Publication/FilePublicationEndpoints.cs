using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Authentication;
using Nix.Domain.Files;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Files.Uploads;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Files.Publication;

/// <summary>Private callbacks for the running file.publish job, bound to the upload in its payload.</summary>
internal static class FilePublicationEndpoints
{
    internal static void MapWorkerExecutions(IEndpointRouteBuilder group)
    {
        group.MapGet("/files/uploads/{uploadId:guid}", GetInspection);
        group.MapPost("/files/uploads/{uploadId:guid}/thumbnail-upload", AuthorizeThumbnailUpload);
        group.MapPost("/files/uploads/{uploadId:guid}/publish", PublishInspection);
        group.MapPost("/files/uploads/{uploadId:guid}/reject", RejectInspection);
    }

    /// <summary>
    /// Signs the upload of one upload's thumbnail, sized to the bytes the worker has produced.
    /// </summary>
    /// <remarks>
    /// Lease-bound like the rest of the worker surface: only the running <c>file.publish</c> job for
    /// this upload may ask, and the key is the one Core derives, so the worker cannot name an object.
    /// </remarks>
    private static async Task<IResult> AuthorizeThumbnailUpload(
        Guid uploadId,
        WorkerThumbnailUploadRequest request,
        HttpContext context,
        [FromServices] IFileStore files,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!signer.IsConfigured
            || request.ByteLength is < 1 or > FileInspectionRules.MaximumThumbnailBytes
            || !await ExecutionOwnsUpload(context, jobs, session, uploadId).ConfigureAwait(false))
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var upload = await files.GetInspectionAsync(
            FileUploadId.From(uploadId),
            context.RequestAborted).ConfigureAwait(false);
        if (upload is not { Purpose: FileUploadPurposes.File or FileUploadPurposes.DirectMessage, Status: "pending_upload" })
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var capability = signer.PutSized(
            ObjectStorageKeys.FileThumbnail(scoped.TenantId, FileUploadId.From(uploadId)),
            request.ByteLength);
        return TypedResults.Ok(new WorkerThumbnailUploadResponse(capability.Url, capability.ExpiresAt));
    }

    private static async Task<IResult> GetInspection(
        Guid uploadId,
        HttpContext context,
        [FromServices] IFileStore files,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!signer.IsConfigured || !await ExecutionOwnsUpload(context, jobs, session, uploadId).ConfigureAwait(false))
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var upload = await files.GetInspectionAsync(
            FileUploadId.From(uploadId),
            context.RequestAborted).ConfigureAwait(false);
        if (upload is null)
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var source = signer.Get(upload.ObjectKey);
        var sourceDelete = signer.Delete(upload.ObjectKey);
        var destinationKey = ObjectStorageKeys.FileVersion(
            scoped.TenantId,
            FileUploadId.From(upload.Id));
        var destination = signer.Get(destinationKey);
        var destinationUpload = signer.PutImmutable(destinationKey, upload.DeclaredByteLength);
        var destinationDelete = signer.Delete(destinationKey);
        return TypedResults.Ok(new WorkerFileInspectionResponse(
            upload.Id,
            upload.WorkspaceId,
            upload.Status,
            upload.FileName,
            upload.DeclaredMediaType,
            upload.DeclaredByteLength,
            upload.ExpiresAt,
            source.Url,
            sourceDelete.Url,
            destination.Url,
            destinationUpload.Url,
            destinationDelete.Url,
            new[]
            {
                source.ExpiresAt,
                sourceDelete.ExpiresAt,
                destination.ExpiresAt,
                destinationUpload.ExpiresAt,
                destinationDelete.ExpiresAt,
            }.Min(),
            upload.ItemId));
    }

    private static async Task<IResult> PublishInspection(
        Guid uploadId,
        CompleteFileUploadRequest request,
        HttpContext context,
        [FromServices] IFileStore files,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!FileInspectionRules.ValidCompletion(request)
            || !await ExecutionOwnsUpload(context, jobs, session, uploadId).ConfigureAwait(false))
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var result = await files.CompleteAsync(
            ToCompletion(uploadId, request),
            context.RequestAborted).ConfigureAwait(false);
        if (result is null)
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        await ObjectCleanupJobs.QueueAsync(
            jobs,
            scoped.TenantId,
            scoped.PrincipalId,
            WorkspaceId.From(result.WorkspaceId),
            "file-upload",
            uploadId,
            signer.GetCleanupNotBefore(),
            [ObjectStorageKeys.FileUpload(scoped.TenantId, FileUploadId.From(uploadId))],
            context.RequestAborted).ConfigureAwait(false);
        return await WorkerExecutionMiddleware.ExecutionStillLive(context, dispatch).ConfigureAwait(false)
            ? TypedResults.Ok(result)
            : TypedResults.Problem(ExecutionLost(context));
    }

    private static async Task<IResult> RejectInspection(
        Guid uploadId,
        RejectFileUploadRequest request,
        HttpContext context,
        [FromServices] IFileStore files,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!FileInspectionRules.ValidFailureCode(request.Code)
            || !await ExecutionOwnsUpload(context, jobs, session, uploadId).ConfigureAwait(false))
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var upload = await files.GetInspectionAsync(
            FileUploadId.From(uploadId),
            context.RequestAborted).ConfigureAwait(false);
        if (upload is null)
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        if (!await files.RejectAsync(
            FileUploadId.From(uploadId),
            request.Code,
            context.RequestAborted).ConfigureAwait(false))
        {
            return TypedResults.Problem(FileProblems.NotFound(context));
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        await FileUploadCleanup.QueueDiscardAsync(
            jobs,
            scoped,
            WorkspaceId.From(upload.WorkspaceId),
            FileUploadId.From(uploadId),
            signer.GetCleanupNotBefore(),
            context.RequestAborted).ConfigureAwait(false);
        return await WorkerExecutionMiddleware.ExecutionStillLive(context, dispatch).ConfigureAwait(false)
            ? TypedResults.NoContent()
            : TypedResults.Problem(ExecutionLost(context));
    }

    private static async Task<bool> ExecutionOwnsUpload(
        HttpContext context,
        IWorkerJobStore jobs,
        INixSessionContextAccessor session,
        Guid uploadId)
    {
        if (!Guid.TryParse(context.Request.Headers[WorkerExecutionMiddleware.JobHeaderName], out var jobId))
        {
            return false;
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = await jobs.GetAsync(
            scoped.TenantId,
            scoped.PrincipalId,
            jobId,
            context.RequestAborted).ConfigureAwait(false);
        if (job is not { Kind: "file.publish", Status: "running" })
        {
            return false;
        }
        try
        {
            var payload = JsonSerializer.Deserialize(
                job.Payload,
                FilesJsonContext.Default.FileInspectPayload);
            return payload?.UploadId == uploadId;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static CompleteFileUpload ToCompletion(Guid uploadId, CompleteFileUploadRequest request) =>
        new(
            FileUploadId.From(uploadId),
            request.DetectedMediaType,
            request.ByteLength,
            request.Sha256,
            request.Previewable,
            request.PixelWidth,
            request.PixelHeight,
            request.ThumbnailWidth,
            request.ThumbnailHeight,
            request.ThumbnailBytes);

    private static ProblemDetails ExecutionLost(HttpContext context) =>
        ApiProblem.Create(
            context,
            409,
            "worker.execution_refused",
            "Worker execution refused",
            "The worker no longer owns a live execution for this job.");
}
