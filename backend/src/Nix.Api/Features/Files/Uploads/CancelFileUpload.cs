using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Domain.Files;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Messaging;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Files.Uploads;

public sealed record CancelFileUpload(FileUploadId UploadId) : ICommand<bool>;

public sealed class CancelFileUploadHandler(
    IFileStore files,
    IWorkerJobStore jobs,
    INixSessionContextAccessor session,
    ObjectCapabilitySigner signer) : ICommandHandler<CancelFileUpload, bool>
{
    public async ValueTask<Result<bool>> HandleAsync(CancelFileUpload command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var upload = await files.GetUploadAsync(command.UploadId, cancellationToken).ConfigureAwait(false);
        if (upload is null
            || upload.Purpose != FileUploadPurposes.File
            || !await files.CancelAsync(command.UploadId, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<bool>(FileErrors.NotFound);
        }

        var scoped = session.Current
            ?? throw new InvalidOperationException("No session context; the pipeline must establish one.");
        await FileUploadCleanup.QueueDiscardAsync(
            jobs,
            scoped,
            WorkspaceId.From(upload.WorkspaceId),
            command.UploadId,
            signer.GetCleanupNotBefore(),
            cancellationToken).ConfigureAwait(false);
        return Result.Success(true);
    }
}

internal static class CancelFileUploadEndpoint
{
    internal static async Task<Results<NoContent, NotFound>> Handle(
        Guid uploadId,
        HttpContext context,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<CancelFileUpload, bool>(
            new CancelFileUpload(FileUploadId.From(uploadId)),
            context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.NoContent() : TypedResults.NotFound();
    }
}
