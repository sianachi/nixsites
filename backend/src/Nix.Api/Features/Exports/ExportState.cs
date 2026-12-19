using System.Text.Json;
using Nix.Abstractions.Workers;
using Nix.Domain.Tenancy;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Exports;

/// <summary>Decode durable export jobs and validate their results against the original request.</summary>
internal static class ExportState
{
    internal const long MaximumExportBytes = 256L * 1024 * 1024;
    internal const long MaximumFileBytes = 100L * 1024 * 1024;
    internal static readonly TimeSpan ResultRetention = TimeSpan.FromHours(24);

    internal static bool TryRead(
        WorkerJobRecord job,
        out ExportJobPayload payload,
        out WorkerExportResult? result)
    {
        payload = default!;
        result = null;
        try
        {
            payload = JsonSerializer.Deserialize(job.Payload, ExportsJsonContext.Default.ExportJobPayload)!;
            if (payload is null
                || payload.ItemId == Guid.Empty
                || payload.WorkspaceId == Guid.Empty
                || job.Kind != "export." + payload.Format
                || !ValidPayload(payload))
            {
                return false;
            }
            if (!string.IsNullOrWhiteSpace(job.Result))
            {
                result = JsonSerializer.Deserialize(job.Result, ExportsJsonContext.Default.WorkerExportResult);
                if (result is null || !ValidResultShape(result))
                {
                    return false;
                }
            }
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    internal static ExportResponse ToResponse(
        WorkerJobRecord job,
        ExportJobPayload payload,
        WorkerExportResult? result,
        TenantId tenantId,
        DateTimeOffset now,
        Guid? uploadId = null)
    {
        DateTimeOffset? expiresAt = job.Status == "completed" && job.CompletedAt is { } completed
            ? completed.Add(ResultRetention)
            : null;
        var validResult = result is not null && ValidResult(result, payload, tenantId, job.Id);
        var loss = payload.DeclaredLoss
            .Concat(validResult ? result!.Loss : [])
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        return new ExportResponse(
            job.Id,
            payload.ItemId,
            payload.WorkspaceId,
            payload.Format,
            payload.Scope,
            FileName(payload.Title, payload.Extension),
            payload.MediaType,
            job.Status,
            validResult ? result!.ItemCount : null,
            validResult ? result!.OmittedCount : null,
            validResult ? result!.ByteLength : null,
            validResult ? result!.Sha256 : null,
            loss,
            validResult ? result!.Omissions : [],
            job.ErrorCode,
            job.ErrorDetail,
            job.CancellationRequested,
            validResult && expiresAt > now && !payload.ToFile,
            job.CreatedAt,
            job.CompletedAt,
            payload.ToFile ? null : expiresAt,
            uploadId);
    }

    internal static bool ValidResult(
        WorkerExportResult result,
        ExportJobPayload payload,
        TenantId tenantId,
        Guid exportId) =>
        result.AttemptId != Guid.Empty
        && result.Format == payload.Format
        // The database validates the result key and attempt before it is stored, so a file export
        // reports the same attempt-shaped key as any other; its bytes are in the upload, not there.
        && result.ObjectKey == ObjectStorageKeys.ExportResult(
            tenantId,
            exportId,
            result.AttemptId,
            payload.Extension)
        && (!payload.ToFile || result.ByteLength <= MaximumFileBytes)
        && result.ItemCount is > 0 and <= 100_000
        && result.OmittedCount is >= 0 and <= 100_000
        && result.ByteLength is > 0 and <= MaximumExportBytes
        && ValidSha256(result.Sha256)
        && result.Loss.Count <= 128
        && result.Omissions.Count <= 100_000
        && result.Loss.All(ValidReportEntry)
        && result.Omissions.All(ValidReportEntry);

    private static bool ValidResultShape(WorkerExportResult result) =>
        result.AttemptId != Guid.Empty
        && !string.IsNullOrWhiteSpace(result.Format)
        && !string.IsNullOrWhiteSpace(result.ObjectKey)
        && result.Loss is not null
        && result.Omissions is not null
        && result.ByteLength is > 0 and <= MaximumExportBytes
        && ValidSha256(result.Sha256);

    private static bool ValidPayload(ExportJobPayload payload) =>
        !string.IsNullOrWhiteSpace(payload.Format)
        && payload.Format.Length <= 32
        && payload.Scope is "item" or "subtree"
        && payload.Title is not null
        && payload.Title.Length <= 500
        && !string.IsNullOrWhiteSpace(payload.Extension)
        && payload.Extension.Length <= 16
        && payload.Extension.All(character => char.IsAsciiDigit(character)
            || character is >= 'a' and <= 'z')
        && !string.IsNullOrWhiteSpace(payload.MediaType)
        && payload.MediaType.Length is > 2 and <= 128
        && payload.MediaType.Contains('/', StringComparison.Ordinal)
        && payload.DeclaredLoss is not null
        && payload.DeclaredLoss.Count <= 32
        && payload.DeclaredLoss.All(ValidReportEntry);

    internal static bool ValidDescriptor(ExportFormatCapability descriptor) =>
        descriptor.Format.Length is > 0 and <= 32
        && descriptor.Format.All(character => char.IsAsciiDigit(character)
            || character is >= 'a' and <= 'z'
            || character == '-')
        && descriptor.Extension.Length is > 0 and <= 16
        && descriptor.Extension.All(character => char.IsAsciiDigit(character)
            || character is >= 'a' and <= 'z')
        && descriptor.MediaType.Length is > 2 and <= 128
        && descriptor.MediaType.Contains('/', StringComparison.Ordinal)
        && descriptor.DeclaredLoss.Count <= 32
        && descriptor.DeclaredLoss.All(ValidReportEntry);

    private static bool ValidReportEntry(string? value) =>
        !string.IsNullOrWhiteSpace(value)
        && value.Length <= 500
        && !value.Any(char.IsControl);

    internal static bool ValidSha256(string? value) =>
        value is { Length: 64 } && value.All(char.IsAsciiHexDigit);

    internal static string FileName(string title, string extension)
    {
        var stem = new string(title.Trim().Select(character =>
            char.IsAsciiLetterOrDigit(character) || character is '-' or '_' or ' '
                ? character
                : '_').ToArray()).Trim();
        if (string.IsNullOrWhiteSpace(stem))
        {
            stem = "Nix export";
        }
        if (stem.Length > 120)
        {
            stem = stem[..120].TrimEnd();
        }
        return $"{stem}.{extension}";
    }
}
