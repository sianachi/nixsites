using System.Globalization;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Authentication;
using Nix.Domain.Files;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Features.Files.Uploads;
using Nix.Http;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Exports;

/// <summary>Lease-bound source, destination and publication callbacks for the export worker.</summary>
internal static class ExportWorkerEndpoints
{
    private static readonly TimeSpan AttemptCleanupDelay = TimeSpan.FromHours(48);

    internal static void MapWorkerExecutions(IEndpointRouteBuilder group)
    {
        var exports = group.MapGroup("/exports/{jobId:guid}");
        exports.MapGet("", GetWorkerSource);
        exports.MapGet("/destination", GetWorkerDestination);
        exports.MapPost("/publish", PublishWorkerFile);
        exports.MapGet("/images/{itemId:guid}", ExportFileEndpoints.GetWorkerImage);
        exports.MapGet("/files/{itemId:guid}/versions", ExportFileEndpoints.GetWorkerFileHistory);
    }

    private static async Task<IResult> GetWorkerSource(
        Guid jobId,
        HttpContext context,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] SelfIssuedTokenService tokens,
        [FromServices] IConfiguration configuration,
        [FromServices] TimeProvider clock)
    {
        var execution = await WorkerExecutionMiddleware.AuthorizeRouteJobAsync(jobId, context, dispatch).ConfigureAwait(false);
        if (execution is null || !tokens.IsConfigured || !CollaborationEndpoint.TryGetBaseUri(configuration, out var collaboration))
        {
            return ExportProblems.Create(context, 409, "exports.execution_refused", "Export execution refused", "The export execution is no longer usable.");
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, jobId, context.RequestAborted).ConfigureAwait(false);
        if (job is null || !ExportState.TryRead(job, out var payload, out _) || job.Status != "running")
        {
            return ExportProblems.Create(context, 409, "exports.execution_refused", "Export execution refused", "The durable export is not running under this execution.");
        }
        var source = new Uri(
            collaboration,
            $"documents/{payload.ItemId:D}/bundles?scope={Uri.EscapeDataString(payload.Scope)}"
            + $"&exportedAt={Uri.EscapeDataString(job.CreatedAt.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture))}"
            + (payload.Format is "pdf" or "docx" ? "&expandEmbeds=true" : string.Empty)
            + (payload.Format is "pdf" or "docx" or "markdown" ? "&shape=render" : string.Empty)
            + (payload.IncludeComments ? "&includeComments=true" : string.Empty)
            + (payload.SourceSeq is { } atSeq ? "&atSeq=" + atSeq.ToString(CultureInfo.InvariantCulture) : string.Empty));
        var bearer = tokens.MintWorkerExecution(
            scoped.PrincipalId,
            scoped.TenantId,
            jobId,
            payload.ItemId,
            payload.WorkspaceId,
            payload.Scope,
            execution);
        return TypedResults.Ok(new WorkerExportSourceResponse(
            jobId,
            payload.Format,
            source,
            bearer,
            clock.GetUtcNow().Add(SelfIssuedTokenService.WorkerExecutionLifetime)));
    }

    private static async Task<IResult> GetWorkerDestination(
        Guid jobId,
        long byteLength,
        string sha256,
        HttpContext context,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] ObjectCapabilitySigner signer,
        [FromServices] TimeProvider clock,
        [FromServices] IFileStore files)
    {
        var execution = await WorkerExecutionMiddleware.AuthorizeRouteJobAsync(jobId, context, dispatch).ConfigureAwait(false);
        if (execution is null
            || !signer.IsConfigured
            || byteLength is <= 0 or > ExportState.MaximumExportBytes
            || !ExportState.ValidSha256(sha256))
        {
            return ExportProblems.Create(context, 409, "exports.execution_refused", "Export execution refused", "The destination request is invalid or no longer owns the job lease.");
        }
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, jobId, context.RequestAborted).ConfigureAwait(false);
        if (job is null || !ExportState.TryRead(job, out var payload, out _) || job.Status != "running")
        {
            return ExportProblems.Create(context, 409, "exports.execution_refused", "Export execution refused", "The durable export is not running under this execution.");
        }
        if (payload.ToFile)
        {
            // The bytes go to the upload's own key and are then published by file.publish, so the
            // file store, not the 24-hour result prefix, owns them from here.
            var pending = byteLength > ExportState.MaximumFileBytes
                ? null
                : await BeginExportFileAsync(files, payload, jobId, byteLength, sha256, context.RequestAborted).ConfigureAwait(false);
            if (pending is null)
            {
                return ExportProblems.Create(context, 409, "exports.file_refused", "Export file refused", "The export cannot be saved as a file: it is over the 100 MiB file limit, or the target is no longer usable.");
            }
            var fileUpload = signer.PutImmutableVerified(pending.ObjectKey, byteLength, sha256);
            var fileRead = signer.Get(pending.ObjectKey);
            var fileDelete = signer.Delete(pending.ObjectKey);
            var fileAttempt = ObjectStorageKeys.ExportAttempt(jobId, execution);
            return TypedResults.Ok(new WorkerExportDestinationResponse(
                jobId,
                fileAttempt,
                payload.Format,
                ObjectStorageKeys.ExportResult(scoped.TenantId, jobId, fileAttempt, payload.Extension),
                fileUpload.Url,
                fileRead.Url,
                fileDelete.Url,
                new[] { fileUpload.ExpiresAt, fileRead.ExpiresAt, fileDelete.ExpiresAt }.Min()));
        }
        var attemptId = ObjectStorageKeys.ExportAttempt(jobId, execution);
        var key = ObjectStorageKeys.ExportResult(
            scoped.TenantId,
            jobId,
            attemptId,
            payload.Extension);
        await ObjectCleanupJobs.QueueAsync(
            jobs,
            scoped.TenantId,
            scoped.PrincipalId,
            WorkspaceId.From(payload.WorkspaceId),
            "export-attempt",
            attemptId,
            clock.GetUtcNow().Add(AttemptCleanupDelay),
            [key],
            context.RequestAborted).ConfigureAwait(false);
        var upload = signer.PutImmutableVerified(key, byteLength, sha256);
        var read = signer.Get(key);
        var delete = signer.Delete(key);
        var expiresAt = new[] { upload.ExpiresAt, read.ExpiresAt, delete.ExpiresAt }.Min();
        return TypedResults.Ok(new WorkerExportDestinationResponse(
            jobId,
            attemptId,
            payload.Format,
            key,
            upload.Url,
            read.Url,
            delete.Url,
            expiresAt));
    }

    /// <summary>
    /// Queues file.publish for the uploaded export. The upload is re-derived from the bytes the
    /// worker reports, through the same idempotency key as the destination call, so the worker never
    /// names an upload id and cannot publish one this export did not open.
    /// </summary>
    private static async Task<IResult> PublishWorkerFile(
        Guid jobId,
        long byteLength,
        string sha256,
        HttpContext context,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] IFileStore files)
    {
        var execution = await WorkerExecutionMiddleware.AuthorizeRouteJobAsync(jobId, context, dispatch).ConfigureAwait(false);
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = execution is null || byteLength is <= 0 or > ExportState.MaximumFileBytes || !ExportState.ValidSha256(sha256)
            ? null
            : await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, jobId, context.RequestAborted).ConfigureAwait(false);
        if (job is null || !ExportState.TryRead(job, out var payload, out _) || job.Status != "running" || !payload.ToFile)
        {
            return ExportProblems.Create(context, 409, "exports.execution_refused", "Export execution refused", "The durable export is not running under this execution.");
        }
        var pending = await BeginExportFileAsync(files, payload, jobId, byteLength, sha256, context.RequestAborted).ConfigureAwait(false);
        var queued = pending is null
            ? null
            : await files.QueueInspectionAsync(FileUploadId.From(pending.Id), context.RequestAborted).ConfigureAwait(false);
        if (queued is null)
        {
            return ExportProblems.Create(context, 409, "exports.file_refused", "Export file refused", "The uploaded export can no longer be published.");
        }
        await FileInspectionJobs.CreateAsync(
            jobs,
            scoped,
            WorkspaceId.From(payload.WorkspaceId),
            FileUploadId.From(queued.Id),
            context.RequestAborted).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    /// <summary>Opens (or replays) the export's upload; keyed by the bytes, so a retry that produced different bytes gets its own.</summary>
    private static ValueTask<FileUploadRecord?> BeginExportFileAsync(
        IFileStore files,
        ExportJobPayload payload,
        Guid jobId,
        long byteLength,
        string sha256,
        CancellationToken cancellationToken) =>
        files.BeginAsync(
            new BeginFileUpload(
                WorkspaceId.From(payload.WorkspaceId),
                payload.TargetItemId is null ? ItemId.From(payload.ItemId) : null,
                payload.TargetItemId is { } target ? ItemId.From(target) : null,
                ExportState.FileName(payload.Title, payload.Extension),
                payload.MediaType,
                byteLength,
                $"export-file:{jobId:D}:{sha256}",
                FileUploadPurposes.File,
                payload.ItemId,
                payload.SourceSeq),
            cancellationToken);
}
