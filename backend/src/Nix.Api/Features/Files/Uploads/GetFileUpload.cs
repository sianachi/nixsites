using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions.Files;
using Nix.Domain.Files;

namespace Nix.Features.Files.Uploads;

internal static class GetFileUploadEndpoint
{
    internal static async Task<IResult> Handle(
        Guid uploadId,
        HttpContext context,
        [FromServices] IFileStore files)
    {
        var upload = await files.GetUploadAsync(
            FileUploadId.From(uploadId),
            context.RequestAborted).ConfigureAwait(false);
        return upload is null || upload.Purpose == FileUploadPurposes.DirectMessage
            ? TypedResults.Problem(FileProblems.NotFound(context))
            : TypedResults.Ok(new FileUploadStatusResponse(
                upload.Id,
                upload.Status,
                upload.ExpiresAt,
                upload.ItemId,
                upload.FailureCode,
                upload.PublishedVersionId));
    }
}
