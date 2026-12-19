using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Workers;
using Nix.Domain.Primitives;
using Nix.Domain.Workers;
using Nix.Http;
using Nix.Messaging;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Exports;

internal static class ExportEndpoints
{
    internal static IEndpointRouteBuilder MapExportEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var exports = endpoints.MapGroup("/api/v1/exports").WithTags("Exports");
        exports.MapGet("/formats", Formats)
            .WithName("ListExportFormats")
            .Produces<ExportFormatCatalogResponse>();
        exports.MapPost("", BeginExportEndpoint.Handle)
            .WithName("BeginExport")
            .Produces<ExportResponse>(StatusCodes.Status202Accepted)
            .ProducesProblem(400)
            .ProducesProblem(404)
            .ProducesProblem(409)
            .ProducesProblem(503)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        exports.MapGet("/{exportId:guid}", Get)
            .WithName("GetExport")
            .Produces<ExportResponse>()
            .ProducesProblem(404)
            .ProducesProblem(500);
        exports.MapPost("/{exportId:guid}/cancel", Cancel)
            .WithName("CancelExport")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(404)
            .ProducesProblem(409)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        exports.MapGet("/{exportId:guid}/download", Download)
            .WithName("AuthorizeExportDownload")
            .Produces<ExportDownloadCapabilityResponse>()
            .ProducesProblem(404)
            .ProducesProblem(409)
            .ProducesProblem(410)
            .ProducesProblem(503);
        return endpoints;
    }

    private static ExportFormatCatalogResponse Formats(
        [FromServices] IWorkerCapabilityRegistry registry,
        [FromServices] TimeProvider clock)
    {
        var now = clock.GetUtcNow();
        return new ExportFormatCatalogResponse(
            registry.ExportFormats(now).Select(ToResponse).ToArray(),
            now);
    }

    private static ExportFormatResponse ToResponse(ExportFormatCapability format) => new(
        format.Format,
        format.Label,
        format.Extension,
        format.MediaType,
        format.Lossless,
        format.DeclaredLoss);

    private static async Task<IResult> Get(
        Guid exportId,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher,
        [FromServices] TimeProvider clock,
        [FromServices] IExportSources sources)
    {
        var state = await FindState(exportId, dispatcher, context.RequestAborted).ConfigureAwait(false);
        if (state.IsFailure)
        {
            return ExportProblems.FromError(context, state.Error);
        }

        var (job, scoped, payload, result) = state.Value;
        if (job.Status == "completed"
            && (result is null || !ExportState.ValidResult(result, payload, scoped.TenantId, exportId)))
        {
            return ExportProblems.Create(context, 500, "exports.state_invalid", "Export state invalid", "The completed export result did not match its durable request.");
        }
        return TypedResults.Ok(ExportState.ToResponse(
            job,
            payload,
            result,
            scoped.TenantId,
            clock.GetUtcNow(),
            payload.ToFile ? await sources.FindExportUploadAsync(exportId, context.RequestAborted).ConfigureAwait(false) : null));
    }

    private static async Task<IResult> Cancel(
        Guid exportId,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher,
        [FromServices] IWorkerJobStore jobs)
    {
        var state = await FindState(exportId, dispatcher, context.RequestAborted).ConfigureAwait(false);
        if (state.IsFailure)
        {
            return ExportProblems.FromError(context, ExportAccess.NotFound);
        }
        if (state.Value.Job.Status == "completed")
        {
            return ExportProblems.Create(context, 409, "exports.already_completed", "Export already completed", "A completed export cannot be cancelled.");
        }
        if (!await jobs.CancelAsync(
            state.Value.Context.TenantId,
            state.Value.Context.PrincipalId,
            exportId,
            context.RequestAborted).ConfigureAwait(false))
        {
            return ExportProblems.FromError(context, ExportAccess.NotFound);
        }
        return TypedResults.NoContent();
    }

    private static async Task<IResult> Download(
        Guid exportId,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher,
        [FromServices] ObjectCapabilitySigner signer,
        [FromServices] TimeProvider clock)
    {
        if (!signer.IsConfigured)
        {
            return ExportProblems.Create(context, 503, "exports.storage_unavailable", "Export storage unavailable", "Private object storage is not configured.");
        }
        var state = await FindState(exportId, dispatcher, context.RequestAborted).ConfigureAwait(false);
        if (state.IsFailure)
        {
            return ExportProblems.FromError(context, ExportAccess.NotFound);
        }

        var (job, scoped, payload, result) = state.Value;
        if (payload.ToFile)
        {
            return ExportProblems.Create(context, 409, "exports.saved_as_file", "Export saved as a file", "This export was saved as a file item; download that file instead.");
        }
        if (job.Status != "completed" || job.CompletedAt is null || result is null)
        {
            return ExportProblems.Create(context, 409, "exports.not_ready", "Export not ready", "The export has not completed successfully.");
        }
        var expiresAt = job.CompletedAt.Value.Add(ExportState.ResultRetention);
        if (expiresAt <= clock.GetUtcNow())
        {
            return ExportProblems.Create(context, 410, "exports.expired", "Export expired", "This export result has expired.");
        }
        if (!ExportState.ValidResult(result, payload, scoped.TenantId, exportId))
        {
            return ExportProblems.Create(context, 409, "exports.result_invalid", "Export result unavailable", "The completed worker result did not match the requested export.");
        }
        var fileName = ExportState.FileName(payload.Title, payload.Extension);
        var capability = signer.GetForBrowser(result.ObjectKey, fileName, payload.MediaType, inline: false);
        return TypedResults.Ok(new ExportDownloadCapabilityResponse(
            capability.Url,
            capability.ExpiresAt,
            fileName,
            payload.MediaType,
            result.ByteLength,
            result.Sha256));
    }

    // Only the status route exposes an invalid state as 500. Download and cancel conceal it as 404.
    private static ValueTask<Result<VisibleExport>> FindState(
        Guid exportId,
        NixDispatcher dispatcher,
        CancellationToken cancellationToken) =>
        dispatcher.QueryAsync<FindVisibleExport, Result<VisibleExport>>(
            new FindVisibleExport(WorkerJobId.From(exportId)), cancellationToken);
}
