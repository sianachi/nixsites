using Nix.Abstractions.Files;
using Nix.Features.Files.Reads;
using Nix.Features.Files.Uploads;
using Nix.Features.Operations;
using Nix.Http;

namespace Nix.Features.Files;

/// <summary>Public upload and item file routes. Version transitions are mapped by FileVersionStateEndpoints.</summary>
internal static class FileEndpoints
{
    internal static IEndpointRouteBuilder MapFileEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var uploads = endpoints.MapGroup("/api/v1/files/uploads").WithTags("Files");
        uploads.MapPost("/", StartFileUploadEndpoint.Handle)
            .WithName("BeginFileUpload")
            .Produces<FileUploadCapabilityResponse>()
            .ProducesProblem(400)
            .ProducesProblem(404)
            .ProducesProblem(409)
            .ProducesProblem(503)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        uploads.MapGet("/{uploadId:guid}", GetFileUploadEndpoint.Handle)
            .WithName("GetFileUpload")
            .Produces<FileUploadStatusResponse>()
            .ProducesProblem(404);
        uploads.MapPost("/{uploadId:guid}/complete", QueueFileInspectionEndpoint.Handle)
            .WithName("CompleteFileUpload")
            .Produces<OperationResponse>(StatusCodes.Status202Accepted)
            .ProducesProblem(404)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        uploads.MapDelete("/{uploadId:guid}", CancelFileUploadEndpoint.Handle)
            .WithName("CancelFileUpload")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(404)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);

        var files = endpoints.MapGroup("/api/v1/items/{itemId:guid}/file").WithTags("Files");
        files.MapGet("/", FileReadEndpoints.Get).WithName("GetFile").Produces<FileRecord>().ProducesProblem(404);
        files.MapGet("/download", AuthorizeFileDownloadEndpoint.Handle)
            .WithName("AuthorizeFileDownload")
            .WithSummary("Get a short-lived signed URL to download a file version")
            .WithDescription(
                "Without versionId, signs the shown version: the latest approved, else the current upload if it is not revoked, "
                + "else the newest non-revoked version; 404 files.no_servable_version when none is servable. "
                + "Naming a revoked version answers 410 files.version_revoked. "
                + "mediaType is the Content-Type the URL will be served with: application/octet-stream for a download, the stored type for preview=true. "
                + "storedMediaType is the version's own media type. unscanned=true means Nix does not malware-scan uploads. "
                + "includeRevoked=true (diagnostics) is honoured only for a workspace Owner using a browser session or an admin-scope access token, "
                + "is audited, and marks the response revoked=true; anyone else gets 403 files.revoked_download_forbidden. "
                + "A URL cannot be revoked at the object store: a URL issued before a version was revoked keeps working until expiresAt, "
                + "at most Nix:ObjectStorage:CapabilitySeconds (default 300, maximum 900) after issue.")
            .Produces<FileDownloadCapabilityResponse>()
            .ProducesProblem(403)
            .ProducesProblem(404)
            .ProducesProblem(410)
            .ProducesProblem(503);
        files.MapGet("/text", FileReadEndpoints.ReadText)
            .WithName("GetFileText")
            .WithSummary("Read the text of a file's shown version")
            .WithDescription(
                "Text, CSV, Markdown, JSON, PDF and DOCX files only, with exactly the download's permission, lock and withheld checks. "
                + "Returns at most 14,000 characters (truncated=true when cut). 415 files.text_unsupported for any other type or a PDF with no text layer, "
                + "413 files.text_too_large above the read limit, 404 as for a download.")
            .Produces<FileTextResponse>()
            .ProducesProblem(404)
            .ProducesProblem(413)
            .ProducesProblem(415)
            .ProducesProblem(503);
        files.MapGet("/thumbnail", FileReadEndpoints.AuthorizeThumbnail)
            .WithName("AuthorizeFileThumbnail")
            .Produces<FileThumbnailCapabilityResponse>()
            .ProducesProblem(404)
            .ProducesProblem(410)
            .ProducesProblem(503);
        return endpoints;
    }
}
