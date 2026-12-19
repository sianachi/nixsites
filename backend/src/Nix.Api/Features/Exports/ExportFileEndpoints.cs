using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Authentication;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Files;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Exports;

/// <summary>Issues lease-bound read capabilities for embedded images and archive file versions.</summary>
internal static class ExportFileEndpoints
{
    internal static async Task<IResult> GetWorkerImage(
        Guid jobId,
        Guid itemId,
        HttpContext context,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] IFileStore files,
        [FromServices] IItemTree tree,
        [FromServices] ObjectCapabilitySigner signer)
    {
        var execution = await WorkerExecutionMiddleware.AuthorizeRouteJobAsync(jobId, context, dispatch).ConfigureAwait(false);
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, jobId, context.RequestAborted).ConfigureAwait(false);
        if (execution is null || !signer.IsConfigured || job is null
            || !ExportState.TryRead(job, out var payload, out _) || job.Status != "running"
            || payload.Format is not ("pdf" or "docx" or "markdown"))
        {
            return ExportProblems.Create(context, 409, "exports.execution_refused", "Export execution refused", "The image request no longer owns a running export.");
        }
        // Both queries run under the execution actor's RLS context. References may point to
        // sibling files, but cannot grant access outside the export workspace or actor's rights.
        var file = await tree.FindAsync(ItemId.From(itemId), context.RequestAborted).ConfigureAwait(false);
        if (file is null || file.WorkspaceId.Value != payload.WorkspaceId)
        {
            return ExportProblems.Create(context, 404, "exports.image_unavailable", "Image unavailable", "The image is not available to this export.");
        }
        // A captured Mermaid diagram is an SVG the worker rasterises itself; it is never previewable.
        var image = await files.AuthorizeDownloadAsync(ItemId.From(itemId), null, context.RequestAborted).ConfigureAwait(false);
        if (image is null || image.ByteLength is <= 0 or > 10 * 1024 * 1024
            || !(image.Previewable && image.MediaType is "image/png" or "image/jpeg" or "image/webp"
                || image.MediaType is "image/svg+xml"))
        {
            return ExportProblems.Create(context, 404, "exports.image_unavailable", "Image unavailable", "The image is not a supported preview.");
        }
        var capability = signer.Get(image.ObjectKey);
        return TypedResults.Ok(new FileDownloadCapabilityResponse(
            capability.Url, capability.ExpiresAt, image.FileName, image.MediaType,
            image.ByteLength, image.Sha256, Inline: true, Unscanned: true, NoSniff: true));
    }

    internal static async Task<IResult> GetWorkerFileHistory(
        Guid jobId,
        Guid itemId,
        HttpContext context,
        [FromServices] IWorkerJobStore jobs,
        [FromServices] INixSessionContextAccessor session,
        [FromServices] IWorkerDispatchStore dispatch,
        [FromServices] IItemTree tree,
        [FromServices] IFileStore files,
        [FromServices] ObjectCapabilitySigner signer,
        [FromServices] TimeProvider clock)
    {
        var execution = await WorkerExecutionMiddleware.AuthorizeRouteJobAsync(jobId, context, dispatch).ConfigureAwait(false);
        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        var job = await jobs.GetAsync(scoped.TenantId, scoped.PrincipalId, jobId, context.RequestAborted).ConfigureAwait(false);
        if (execution is null || !signer.IsConfigured || job is null
            || !ExportState.TryRead(job, out var payload, out _)
            || payload.Format != "nix" || job.Status != "running")
        {
            return TypedResults.Problem(Refused(context));
        }

        if (payload.Scope == "item" && itemId != payload.ItemId
            || payload.Scope == "subtree" && !await tree.IsVisibleSubtreeMemberAsync(
                WorkspaceId.From(payload.WorkspaceId),
                ItemId.From(payload.ItemId),
                ItemId.From(itemId),
                context.RequestAborted).ConfigureAwait(false))
        {
            return TypedResults.Problem(Refused(context));
        }
        var history = await files.AuthorizeVersionHistoryAsync(ItemId.From(itemId), context.RequestAborted).ConfigureAwait(false);
        if (history is null)
        {
            return TypedResults.Problem(Refused(context));
        }

        var versions = new WorkerExportFileVersionResponse[history.Count];
        for (var index = 0; index < history.Count; index++)
        {
            var version = history[index];
            var capability = signer.Get(version.ObjectKey);
            versions[index] = new WorkerExportFileVersionResponse(
                version.Version,
                version.Current,
                version.FileName,
                version.MediaType,
                version.ByteLength,
                version.Sha256,
                version.Previewable,
                version.PixelWidth,
                version.PixelHeight,
                capability.Url,
                capability.ExpiresAt);
        }

        if (versions.Any(version => version.ExpiresAt <= clock.GetUtcNow()))
        {
            return TypedResults.Problem(Refused(context));
        }
        return TypedResults.Ok(new WorkerExportFileHistoryResponse(itemId, versions));
    }

    private static Microsoft.AspNetCore.Mvc.ProblemDetails Refused(HttpContext context) =>
        ApiProblem.Create(
            context,
            StatusCodes.Status404NotFound,
            "exports.file_unavailable",
            "File version unavailable",
            "The file version is not available to this export execution.");
}
