using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Errors;

namespace Nix.Features.Notifications;

internal sealed record PendingChanges(NixSessionContext Who, Guid Credential, BrowserChangeRequest Request);

internal sealed class BrowserChangeEndpoint
{
    private const long MaxRevision = 9007199254740991;
    private const int MaxNotes = 4;

    internal static IResult Accept(HttpContext context, BrowserChangeRequest request,
        [FromServices] INixSessionContextAccessor session, [FromServices] CredentialSessionContext credential)
    {
        context.Response.Headers.CacheControl = "no-store";
        if (session.Current is not { } who || credential.CredentialId is not { } id)
        {
            return TypedResults.Problem(ApiProblem.Create(context, StatusCodes.Status403Forbidden,
                "changes.browser_only", "Browser session required", "Sign in through the web application."));
        }

        if (request.Inbox is < 0 or > MaxRevision || request.Unread < 0
            || request.Inbox.HasValue != request.Unread.HasValue
            || request.Comments is null or { Count: > MaxNotes }
            || (!request.Inbox.HasValue && request.Comments.Count == 0)
            || request.Comments.Any(static c => c is null || c.ItemId == Guid.Empty || c.Revision is < 0 or > MaxRevision)
            || request.Comments.DistinctBy(static c => c.ItemId).Count() != request.Comments.Count)
        {
            return TypedResults.Problem(ApiProblem.Create(context, StatusCodes.Status400BadRequest,
                "changes.invalid", "Invalid subscription", "Specify an inbox and unread count or up to four distinct notes with valid revisions."));
        }

        // No response starts until the ordinary authenticated request has committed.
        context.Features.Set(new PendingChanges(who, id, request));
        return Results.Empty;
    }
}
