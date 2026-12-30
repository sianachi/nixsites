using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Http;
using Nix.Messaging;

namespace Nix.Features.Collaboration;

internal static class CollaborationEndpoints
{
    internal static void MapCollaboration(this IEndpointRouteBuilder routes)
    {
        var group = routes.MapGroup("/api/v1").WithTags("Collaboration");
        group.MapGet("/workspaces/{workspaceId:guid}/activity", List).WithName("ListCollaborationActivity")
            .WithSummary("Read authorized activity, personal follow-ups and decisions")
            .Produces<ActivityPage>().ProducesProblem(404).ProducesProblem(422);
        group.MapGet("/items/{itemId:guid}/collaboration", Read).WithName("ReadCollaboration")
            .WithSummary("Read the current review and thread assignments")
            .Produces<CollaborationInfo>().ProducesProblem(404);
        group.MapPost("/items/{itemId:guid}/collaboration", Change).WithName("ChangeCollaboration")
            .WithSummary("Assign or follow a discussion, create a task, record a decision or review a version")
            .Produces<CollaborationResult>().ProducesProblem(403).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        group.MapPost("/workspaces/{workspaceId:guid}/access-requests", Access).WithName("ChangeWorkspaceAccessRequest")
            .WithSummary("Request workspace membership, decline a request or send an invitation")
            .Produces(204).ProducesProblem(403).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
    }

    private static async Task<IResult> List(Guid workspaceId, Guid? itemId, string? filter, long? before, Guid? person,
        DateTimeOffset? since, long? after, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        context.Response.Headers.CacheControl = "private, no-store";
        var result = await dispatcher.QueryAsync<ReadActivity, Result<ActivityPage>>(new(WorkspaceId.From(workspaceId),
            itemId is { } id ? ItemId.From(id) : null, filter ?? "activity", before, person, since, after), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(context, result.Error);
    }

    private static async Task<IResult> Read(Guid itemId, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        context.Response.Headers.CacheControl = "private, no-store";
        var result = await dispatcher.QueryAsync<ReadCollaboration, Result<CollaborationInfo>>(new(ItemId.From(itemId)),
            context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(context, result.Error);
    }

    private static async Task<IResult> Change(Guid itemId, CollaborationAction request, HttpContext context,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<ChangeCollaboration, CollaborationResult>(new(ItemId.From(itemId), request),
            context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(context, result.Error);
    }

    private static async Task<IResult> Access(Guid workspaceId, AccessAction request, HttpContext context,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<ChangeAccess, bool>(new(WorkspaceId.From(workspaceId), request),
            context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.NoContent() : Problem(context, result.Error);
    }

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult Problem(HttpContext context, NixError error) =>
        TypedResults.Problem(ApiProblem.Create(context, error.Code switch
        {
            "collaboration.not_found" => 404,
            "collaboration.forbidden" => 403,
            "collaboration.conflict" => 409,
            _ => 422,
        }, error.Code, "Collaboration request refused", error.Message));
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(ActivityPage))]
[JsonSerializable(typeof(CollaborationInfo))]
[JsonSerializable(typeof(CollaborationAction))]
[JsonSerializable(typeof(CollaborationResult))]
[JsonSerializable(typeof(AccessAction))]
internal sealed partial class CollaborationJson : JsonSerializerContext;
