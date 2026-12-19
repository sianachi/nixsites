using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Messaging;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Files.Uploads;

public sealed record StartFileUpload(
    WorkspaceId WorkspaceId,
    ItemId? ParentId,
    ItemId? TargetItemId,
    string FileName,
    string MediaType,
    long ByteLength,
    string IdempotencyKey) : ICommand<FileUploadRecord>;

public sealed class StartFileUploadHandler(
    IFileStore files,
    IItemTree tree,
    IPermissionResolver permissions,
    IItemLocks locks) : ICommandHandler<StartFileUpload, FileUploadRecord>
{
    public async ValueTask<Result<FileUploadRecord>> HandleAsync(
        StartFileUpload command,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        if (!ValidName(command.FileName)
            || string.IsNullOrWhiteSpace(command.IdempotencyKey)
            || command.IdempotencyKey.Length > 160
            || command.ByteLength is < 0 or > FileUploadRules.MaximumFileBytes)
        {
            return Result.Failure<FileUploadRecord>(FileErrors.InvalidUpload);
        }
        if (!await permissions.CanWriteWorkspaceAsync(command.WorkspaceId, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<FileUploadRecord>(FileErrors.NotFound);
        }
        if (command.ParentId is { } parent)
        {
            var item = await tree.FindAsync(parent, cancellationToken).ConfigureAwait(false);
            if (item is null || item.WorkspaceId != command.WorkspaceId)
            {
                return Result.Failure<FileUploadRecord>(FileErrors.NotFound);
            }

            // Check the destination in the caller's session. The publishing worker holds no unlock.
            if (!await locks.MayReadBodyAsync(item.Id, cancellationToken).ConfigureAwait(false))
            {
                return Result.Failure<FileUploadRecord>(FileErrors.DestinationLocked);
            }
        }
        if (command.TargetItemId is { } target)
        {
            // Replacing a locked body must look the same as replacing an invisible file.
            var item = await tree.FindAsync(target, cancellationToken).ConfigureAwait(false);
            if (item is not { Type: "file" } || item.WorkspaceId != command.WorkspaceId
                || !await locks.MayReadBodyAsync(item.Id, cancellationToken).ConfigureAwait(false))
            {
                return Result.Failure<FileUploadRecord>(FileErrors.NotFound);
            }
        }

        // Browser MIME values are advisory. The inspector detects the stored media type.
        var declaredMediaType = FileUploadRules.ValidMediaType(command.MediaType)
            ? command.MediaType
            : "application/octet-stream";
        var created = await files.BeginAsync(
            new BeginFileUpload(
                command.WorkspaceId,
                command.ParentId,
                command.TargetItemId,
                command.FileName,
                declaredMediaType,
                command.ByteLength,
                command.IdempotencyKey),
            cancellationToken).ConfigureAwait(false);
        return created is null
            ? Result.Failure<FileUploadRecord>(FileErrors.IdempotencyConflict)
            : Result.Success(created);
    }

    private static bool ValidName(string value) =>
        !string.IsNullOrWhiteSpace(value)
        && value.Length <= 255
        && value.IndexOfAny(['/', '\\', '\0']) < 0;
}

internal static class StartFileUploadEndpoint
{
    internal static async Task<IResult> Handle(
        BeginFileUploadRequest request,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!signer.IsConfigured)
        {
            return FileProblems.StorageUnavailable(context);
        }

        var upload = await dispatcher.SendAsync<StartFileUpload, FileUploadRecord>(
            new StartFileUpload(
                WorkspaceId.From(request.WorkspaceId),
                request.ParentId is { } parent ? ItemId.From(parent) : null,
                request.TargetItemId is { } target ? ItemId.From(target) : null,
                request.FileName,
                request.MediaType,
                request.ByteLength,
                request.IdempotencyKey),
            context.RequestAborted).ConfigureAwait(false);
        if (upload.IsFailure)
        {
            return TypedResults.Problem(FileProblems.FromError(context, upload.Error));
        }

        var value = upload.Value;
        var capability = value.Status == "pending_upload"
            ? signer.PutSized(value.ObjectKey, request.ByteLength)
            : null;
        return TypedResults.Ok(new FileUploadCapabilityResponse(
            value.Id,
            value.Status,
            capability?.Url,
            capability?.ExpiresAt,
            value.ExpiresAt,
            value.ItemId,
            value.FailureCode));
    }
}
