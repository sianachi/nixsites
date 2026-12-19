using Nix.Domain.Primitives;

namespace Nix.Features.Files;

internal static class FileErrors
{
    internal static NixError NotFound { get; } = new("files.not_found", "No such file is visible.");
    internal static NixError InvalidUpload { get; } = new("files.upload_invalid", "The upload metadata is invalid.");
    internal static NixError IdempotencyConflict { get; } = new(
        "files.idempotency_conflict", "The idempotency key already belongs to a different upload.");
    internal static NixError DestinationLocked { get; } = new(
        "items.locked", "The destination is locked. Unlock it before uploading into it.");
    internal static NixError StorageUnavailable { get; } = new(
        "files.storage_not_configured", "Private object storage is not configured for this deployment.");
    internal static NixError NoServableVersion { get; } = new(
        "files.no_servable_version", "Every version of this file is revoked.");
    internal static NixError RevokedDownloadForbidden { get; } = new(
        "files.revoked_download_forbidden",
        "Only a workspace Owner using a browser session or an admin-scope access token may request a revoked version.");
    internal static NixError Revoked(DateTimeOffset? at) => new(
        "files.version_revoked",
        at is { } when ? $"This version was revoked at {when:O}." : "This version was revoked.");
}
