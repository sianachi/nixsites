using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Domain.Primitives;
using Nix.Errors;

namespace Nix.Features.Files;

internal static class FileProblems
{
    internal static ProblemDetails NotFound(HttpContext context) => FromError(context, FileErrors.NotFound);

    internal static ProblemDetails FromError(HttpContext context, NixError error)
    {
        var (status, title) = error.Code switch
        {
            "files.upload_invalid" => (400, "Upload refused"),
            "files.idempotency_conflict" => (409, "Upload conflict"),
            "items.locked" => (423, "Item locked"),
            "files.no_servable_version" => (404, "No servable version"),
            "files.revoked_download_forbidden" => (403, "Revoked download forbidden"),
            "files.version_revoked" => (410, "Version revoked"),
            "files.storage_not_configured" => (503, "File storage unavailable"),
            _ => (404, "File not found"),
        };
        return ApiProblem.Create(context, status, error.Code, title, error.Message);
    }

    internal static ProblemHttpResult StorageUnavailable(HttpContext context) =>
        TypedResults.Problem(FromError(context, FileErrors.StorageUnavailable));
}
