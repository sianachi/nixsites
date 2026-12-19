using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions.Files;
using Nix.Domain.Files;
using Nix.Domain.Items;
using Nix.Errors;
using Nix.Persistence.ObjectStorage;

namespace Nix.Features.Files.Reads;

internal static class FileReadEndpoints
{
    internal static async Task<Results<Ok<FileRecord>, ProblemHttpResult>> Get(
        Guid itemId,
        HttpContext context,
        [FromServices] IFileStore files)
    {
        var result = await files.GetAsync(ItemId.From(itemId), context.RequestAborted).ConfigureAwait(false);
        return result is null ? TypedResults.Problem(FileProblems.NotFound(context)) : TypedResults.Ok(result);
    }

    internal static async Task<IResult> ReadText(
        Guid itemId,
        HttpContext context,
        [FromServices] FileTextReader reader,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!signer.IsConfigured)
        {
            return FileProblems.StorageUnavailable(context);
        }
        var (status, text) = await reader.ReadAsync(ItemId.From(itemId), context.RequestAborted).ConfigureAwait(false);
        return status switch
        {
            FileTextStatus.Ok => TypedResults.Ok(text),
            FileTextStatus.Unsupported => TypedResults.Problem(ApiProblem.Create(
                context, 415, "files.text_unsupported", "No text to read", "Only text, PDF and DOCX files with text can be read here.")),
            FileTextStatus.TooLarge => TypedResults.Problem(ApiProblem.Create(
                context, 413, "files.text_too_large", "File too large", "This file is too large to read.")),
            _ => TypedResults.Problem(FileProblems.NotFound(context)),
        };
    }

    internal static async Task<IResult> AuthorizeThumbnail(
        Guid itemId,
        Guid? versionId,
        HttpContext context,
        [FromServices] IFileStore files,
        [FromServices] ObjectCapabilitySigner signer)
    {
        if (!signer.IsConfigured)
        {
            return FileProblems.StorageUnavailable(context);
        }

        // Authorization is the file download's, by construction: the store answers both from one
        // lookup, so an unreadable, hidden or locked file and a file without a thumbnail are the same
        // 404 here and a caller cannot tell them apart.
        var result = await files.AuthorizeThumbnailAsync(
            ItemId.From(itemId),
            versionId is { } value ? FileVersionId.From(value) : null,
            context.RequestAborted).ConfigureAwait(false);
        if (result is null)
        {
            return TypedResults.Problem(ApiProblem.Create(
                context,
                404,
                "files.thumbnail_not_found",
                "Thumbnail not found",
                "No such thumbnail is visible."));
        }
        if (result.State == FileVersionStates.Revoked)
        {
            return TypedResults.Problem(FileProblems.FromError(context, FileErrors.Revoked(result.StateChangedAt)));
        }
        var capability = signer.GetForBrowser(
            ObjectStorageKeys.FileThumbnail(result.VersionObjectKey),
            "thumbnail.jpg",
            "image/jpeg",
            inline: true);
        context.Response.Headers.XContentTypeOptions = "nosniff";
        return TypedResults.Ok(new FileThumbnailCapabilityResponse(
            capability.Url,
            capability.ExpiresAt,
            result.Width,
            result.Height,
            result.ByteLength,
            result.VersionId));
    }
}
