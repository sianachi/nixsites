using Microsoft.AspNetCore.Http.HttpResults;
using Nix.Domain.Primitives;
using Nix.Errors;

namespace Nix.Features.Exports;

internal static class ExportProblems
{
    internal static ProblemHttpResult FromError(HttpContext context, NixError error)
    {
        var (status, title) = error.Code switch
        {
            "exports.item_not_found" => (404, "Export source not found"),
            "exports.item_locked" => (409, "Export includes a locked item"),
            "exports.workspace_protected" => (409, "Export unavailable in a protected workspace"),
            "exports.state_invalid" => (500, "Export state invalid"),
            _ => (404, "Export not found"),
        };
        return Create(context, status, error.Code, title, error.Message);
    }

    internal static ProblemHttpResult Create(
        HttpContext context,
        int status,
        string code,
        string title,
        string detail) => TypedResults.Problem(ApiProblem.Create(context, status, code, title, detail));
}
