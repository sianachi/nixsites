using System.Text.Json.Serialization;
using Nix.Workers.Export;

namespace Nix.Features.Exports;

public sealed record ExportFormatResponse(
    string Format,
    string Label,
    string Extension,
    string MediaType,
    bool Lossless,
    IReadOnlyList<string> DeclaredLoss);

public sealed record ExportFormatCatalogResponse(
    IReadOnlyList<ExportFormatResponse> Formats,
    DateTimeOffset ObservedAt);

public sealed record BeginExportRequest(
    Guid ItemId,
    string Format,
    string Scope,
    string IdempotencyKey,
    bool IncludeComments = false,
    string? PageSize = null,
    bool? ToFile = null,
    Guid? TargetItemId = null,
    double? PageWidthMm = null,
    double? PageHeightMm = null,
    string? Orientation = null,
    string? Margins = null,
    double? MarginMm = null,
    bool? MirrorMargins = null,
    string? Font = null,
    double? FontSizePt = null,
    double? LineHeight = null,
    bool? IncludeTitle = null,
    bool? IncludeProperties = null,
    bool? PageNumbers = null,
    bool? TableOfContents = null,
    bool? StartEachItemOnNewPage = null)
{
    /// <summary>The page setup the request names; whatever it leaves out keeps the default.</summary>
    public ExportOptions Options() => new()
    {
        PageSize = PageSize ?? "a4",
        PageWidthMm = PageWidthMm,
        PageHeightMm = PageHeightMm,
        Orientation = Orientation ?? "portrait",
        Margins = Margins ?? "normal",
        MarginMm = MarginMm,
        MirrorMargins = MirrorMargins ?? false,
        Font = Font ?? "sans",
        FontSizePt = FontSizePt ?? 11,
        LineHeight = LineHeight ?? 1.45,
        IncludeTitle = IncludeTitle ?? true,
        IncludeProperties = IncludeProperties ?? true,
        PageNumbers = PageNumbers ?? true,
        TableOfContents = TableOfContents ?? false,
        StartEachItemOnNewPage = StartEachItemOnNewPage ?? true,
    };
}

public sealed record ExportResponse(
    Guid Id,
    Guid ItemId,
    Guid WorkspaceId,
    string Format,
    string Scope,
    string FileName,
    string MediaType,
    string Status,
    int? ItemCount,
    int? OmittedCount,
    long? ByteLength,
    string? Sha256,
    IReadOnlyList<string> Loss,
    IReadOnlyList<string> Omissions,
    string? FailureCode,
    string? FailureDetail,
    bool CancellationRequested,
    bool DownloadReady,
    DateTimeOffset CreatedAt,
    DateTimeOffset? CompletedAt,
    DateTimeOffset? ExpiresAt,
    Guid? UploadId = null);

public sealed record ExportDownloadCapabilityResponse(
    Uri Url,
    DateTimeOffset ExpiresAt,
    string FileName,
    string MediaType,
    long ByteLength,
    string Sha256);

public sealed record ExportJobPayload(
    Guid ItemId,
    Guid WorkspaceId,
    string Format,
    string Scope,
    string Title,
    string Extension,
    string MediaType,
    IReadOnlyList<string> DeclaredLoss,
    bool IncludeComments = false,
    string PageSize = "a4",
    bool ToFile = false,
    Guid? TargetItemId = null,
    long? SourceSeq = null,
    ExportOptions? Options = null);

public sealed record WorkerExportSourceResponse(
    Guid ExportId,
    string Format,
    Uri SourceUrl,
    string BearerToken,
    DateTimeOffset DelegationExpiresAt);

internal sealed record WorkerExportFileHistoryResponse(
    Guid ItemId,
    IReadOnlyList<WorkerExportFileVersionResponse> Versions);

internal sealed record WorkerExportFileVersionResponse(
    int Version,
    bool Current,
    string FileName,
    string MediaType,
    long ByteLength,
    string Sha256,
    bool Previewable,
    int? PixelWidth,
    int? PixelHeight,
    Uri DownloadUrl,
    DateTimeOffset ExpiresAt);

public sealed record WorkerExportDestinationResponse(
    Guid ExportId,
    Guid AttemptId,
    string Format,
    string ObjectKey,
    Uri UploadUrl,
    Uri ReadUrl,
    Uri DeleteUrl,
    DateTimeOffset CapabilityExpiresAt);

public sealed record WorkerExportResult(
    Guid AttemptId,
    string Format,
    string ObjectKey,
    int ItemCount,
    int OmittedCount,
    long ByteLength,
    string Sha256,
    IReadOnlyList<string> Loss,
    IReadOnlyList<string> Omissions);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(BeginExportRequest))]
[JsonSerializable(typeof(ExportFormatCatalogResponse))]
[JsonSerializable(typeof(ExportFormatResponse))]
[JsonSerializable(typeof(ExportResponse))]
[JsonSerializable(typeof(ExportDownloadCapabilityResponse))]
[JsonSerializable(typeof(ExportJobPayload))]
[JsonSerializable(typeof(ExportOptions))]
[JsonSerializable(typeof(WorkerExportSourceResponse))]
[JsonSerializable(typeof(WorkerExportFileHistoryResponse))]
[JsonSerializable(typeof(WorkerExportDestinationResponse))]
[JsonSerializable(typeof(WorkerExportResult))]
[JsonSerializable(typeof(IReadOnlyList<string>))]
internal sealed partial class ExportsJsonContext : JsonSerializerContext;
