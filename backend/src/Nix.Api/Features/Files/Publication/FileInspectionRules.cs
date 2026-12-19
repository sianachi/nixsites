using Nix.Features.Files.Uploads;

namespace Nix.Features.Files.Publication;

/// <summary>Bounds the inspection metadata accepted from a worker before it reaches the store.</summary>
internal static class FileInspectionRules
{
    private const long MaximumPreviewBytes = 10L * 1024 * 1024;
    private const long MaximumPreviewPixels = 40_000_000;

    // Must agree with Thumbnails.MaxSide, Thumbnails.MaxThumbnailBytes and CK_file_version_thumbnail.
    private const int MaximumThumbnailSide = 480;
    internal const int MaximumThumbnailBytes = 2 * 1024 * 1024;

    internal static bool ValidCompletion(CompleteFileUploadRequest request) =>
        FileUploadRules.ValidMediaType(request.DetectedMediaType)
        && ValidSha256(request.Sha256)
        && request.ByteLength >= 0
        && request.ByteLength <= FileUploadRules.MaximumFileBytes
        && ValidImageMetadata(request)
        && ValidThumbnail(request);

    private static bool ValidThumbnail(CompleteFileUploadRequest request) =>
        request is { ThumbnailWidth: null, ThumbnailHeight: null, ThumbnailBytes: null }
        || request is
        {
            ThumbnailWidth: > 0 and <= MaximumThumbnailSide,
            ThumbnailHeight: > 0 and <= MaximumThumbnailSide,
            ThumbnailBytes: > 0 and <= MaximumThumbnailBytes,
        };

    private static bool ValidSha256(string value) =>
        value.Length == 64
        && value.All(static character =>
            character is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static bool ValidImageMetadata(CompleteFileUploadRequest request)
    {
        var dimensionsValid = request is { PixelWidth: null, PixelHeight: null }
            || request is { PixelWidth: > 0 and <= 100_000, PixelHeight: > 0 and <= 100_000 }
                && (long)request.PixelWidth.Value * request.PixelHeight.Value <= 1_000_000_000;
        if (!dimensionsValid || !request.Previewable)
        {
            return dimensionsValid;
        }
        if (request.DetectedMediaType == "application/pdf")
        {
            return request.ByteLength <= MaximumPreviewBytes
                && request.PixelWidth is null
                && request.PixelHeight is null;
        }
        return request.ByteLength <= MaximumPreviewBytes
            && request.PixelWidth is > 0
            && request.PixelHeight is > 0
            && (long)request.PixelWidth.Value * request.PixelHeight.Value <= MaximumPreviewPixels
            && PreviewMediaTypes.Contains(request.DetectedMediaType);
    }

    private static readonly HashSet<string> PreviewMediaTypes =
        ["image/png", "image/jpeg", "image/webp", "image/avif"];

    internal static bool ValidFailureCode(string code) =>
        !string.IsNullOrWhiteSpace(code)
        && code.Length <= 80
        && code.All(character => char.IsAsciiLetterOrDigit(character) || character is '.' or '_');
}
