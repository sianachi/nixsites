using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Domain.Files;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Messaging;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Files.Reads;

/// <summary>Issues a read capability. Privileged access to a revoked version also writes an audit event.</summary>
public sealed record AuthorizeFileDownload(ItemId ItemId, FileVersionId? VersionId, bool Preview, bool IncludeRevoked)
    : ICommand<FileDownloadCapabilityResponse>;

public sealed class AuthorizeFileDownloadHandler(
    IFileStore files,
    IPermissionResolver permissions,
    AccessTokenSessionContext credential,
    ObjectCapabilitySigner signer) : ICommandHandler<AuthorizeFileDownload, FileDownloadCapabilityResponse>
{
    public async ValueTask<Result<FileDownloadCapabilityResponse>> HandleAsync(
        AuthorizeFileDownload command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        if (!signer.IsConfigured)
        {
            return Result.Failure<FileDownloadCapabilityResponse>(FileErrors.StorageUnavailable);
        }
        var result = await files.AuthorizeDownloadAsync(
            command.ItemId, command.VersionId, cancellationToken).ConfigureAwait(false);
        if (result is null)
        {
            // Only callers who can read the file may learn that it has no servable version.
            var error = command.VersionId is null
                && await files.GetAsync(command.ItemId, cancellationToken).ConfigureAwait(false) is { ShownVersionId: null }
                ? FileErrors.NoServableVersion
                : FileErrors.NotFound;
            return Result.Failure<FileDownloadCapabilityResponse>(error);
        }

        var revoked = result.State == FileVersionStates.Revoked;
        if (command.IncludeRevoked)
        {
            var diagnostic = (credential.IsInteractive || (credential.IsTokenSession && credential.MayAdminister))
                && await permissions.CanManageWorkspaceAsync(WorkspaceId.From(result.WorkspaceId), cancellationToken).ConfigureAwait(false);
            if (!diagnostic)
            {
                return Result.Failure<FileDownloadCapabilityResponse>(FileErrors.RevokedDownloadForbidden);
            }
        }
        else if (revoked)
        {
            return Result.Failure<FileDownloadCapabilityResponse>(FileErrors.Revoked(result.StateChangedAt));
        }

        var inline = command.Preview && (result.Previewable || ServedAudio.IsServed(result.MediaType));
        // Revocation prevents new links. Existing signed links remain valid until their own expiry.
        var capability = signer.GetForBrowser(result.ObjectKey, result.FileName, result.MediaType, inline);
        if (revoked)
        {
            // The audit contains the actor, version and credential kind. Never record the signed URL.
            await files.RecordRevokedDownloadAsync(
                command.ItemId,
                result,
                credential.IsInteractive ? "browser_session" : "access_token",
                cancellationToken).ConfigureAwait(false);
        }

        return Result.Success(new FileDownloadCapabilityResponse(
            capability.Url,
            capability.ExpiresAt,
            result.FileName,
            inline ? result.MediaType : "application/octet-stream",
            result.ByteLength,
            result.Sha256,
            inline,
            Unscanned: true,
            NoSniff: true,
            VersionId: result.VersionId,
            StoredMediaType: result.StoredMediaType,
            Revoked: revoked ? true : null));
    }
}

internal static class AuthorizeFileDownloadEndpoint
{
    internal static async Task<IResult> Handle(
        Guid itemId,
        Guid? versionId,
        bool preview,
        bool? includeRevoked,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<AuthorizeFileDownload, FileDownloadCapabilityResponse>(
            new AuthorizeFileDownload(
                ItemId.From(itemId),
                versionId is { } version ? FileVersionId.From(version) : null,
                preview,
                includeRevoked is true),
            context.RequestAborted).ConfigureAwait(false);
        if (result.IsFailure)
        {
            return TypedResults.Problem(FileProblems.FromError(context, result.Error));
        }

        context.Response.Headers.XContentTypeOptions = "nosniff";
        return TypedResults.Ok(result.Value);
    }
}
