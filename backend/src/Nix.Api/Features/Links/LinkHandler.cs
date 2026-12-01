using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Features.Items;
using Nix.Http;
using Nix.Messaging;
using Nix.Persistence;

namespace Nix.Features.Links;

/// <summary>Creates a link item. <c>ParentId</c> null puts it at the workspace root; a blank <c>Title</c> reads "Link"; the target's title is never copied.</summary>
public sealed record CreateLinkRequest(Guid TargetItemId, Guid? ParentId, string? Title);

/// <summary>Creates a link item in a workspace.</summary>
public sealed record CreateLink(WorkspaceId WorkspaceId, CreateLinkRequest Request) : ICommand<Item>;

/// <summary>Resolves a link for the calling viewer.</summary>
public sealed record ResolveLink(ItemId LinkId) : IQuery<Result<LinkResolution>>;

/// <summary>What a link's target is, as far as this viewer may know.</summary>
public sealed record LinkTarget(Guid ItemId, Guid WorkspaceId, string Type, string? Title);

/// <summary>
/// The link's own title and <c>state</c> (<c>available</c> or <c>unavailable</c>). <c>Target</c> is set only when
/// the viewer may read the target right now; an unavailable link carries nothing about it.
/// </summary>
public sealed record LinkResolution(Guid ItemId, string Title, string State, LinkTarget? Target);

/// <summary>Creates and resolves link items.</summary>
public sealed class LinkHandler(
    IVisibleItems visible,
    NixDispatcher dispatcher,
    NixDbContext database,
    INixSessionContextAccessor session,
    AccessTokenSessionContext scope,
    TimeProvider clock)
    : ICommandHandler<CreateLink, Item>, IQueryHandler<ResolveLink, Result<LinkResolution>>
{
    private const string TargetCode = "items.not_found";

    private static NixError NotFound => new(TargetCode, "No such item is visible.");

    private const string LockedText = "The item is locked.";

    /// <inheritdoc />
    public async ValueTask<Result<Item>> HandleAsync(CreateLink command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var request = command.Request;
        var context = session.Current ?? throw new InvalidOperationException("No session context.");

        // Links are made by a person; the policy lists the route as human-only, this is the second lock.
        if (scope.IsPetTurn)
        {
            return Result.Failure<Item>(new NixError("links.interactive_only", "Pets cannot create links."));
        }

        // Creating needs read on the target now; one answer for missing, trashed, locked and other-workspace.
        var target = await ReadableTargetAsync(ItemId.From(request.TargetItemId), command.WorkspaceId, cancellationToken).ConfigureAwait(false);
        if (target is null)
        {
            return Result.Failure<Item>(NotFound);
        }

        // The target's title may be unreadable to people who can read the link, so it is never copied.
        var title = string.IsNullOrWhiteSpace(request.Title) ? "Link" : request.Title.Trim();
        var created = await dispatcher.SendAsync<CreateItem, Item>(
            new CreateItem(command.WorkspaceId, LinkItem.Type, title,
                request.ParentId is { } parent ? ItemId.From(parent) : null, null)
            { LinkWrite = true },
            cancellationToken).ConfigureAwait(false);
        if (created.IsFailure)
        {
            return created;
        }

        await database.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO item_link_target (tenant_id, item_id, target_item_id, created_by, created_at)
            VALUES ({context.TenantId.Value}, {created.Value.Id.Value}, {target.Id.Value}, {context.PrincipalId.Value}, {clock.GetUtcNow()})
            """, cancellationToken).ConfigureAwait(false);
        return created;
    }

    /// <inheritdoc />
    public async ValueTask<Result<LinkResolution>> HandleAsync(ResolveLink query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var link = await visible.FindAsync(query.LinkId, ItemAccess.Read, cancellationToken, lockedDetail: LockedText).ConfigureAwait(false);
        if (link.IsFailure || link.Value.Type != LinkItem.Type)
        {
            return Result.Failure<LinkResolution>(NotFound);
        }

        var title = ItemProperties.ReadTitle(link.Value.Properties);
        var stored = await database.Database.SqlQuery<Guid>($"""
            SELECT target_item_id AS "Value" FROM item_link_target WHERE item_id = {link.Value.Id.Value}
            """).ToListAsync(cancellationToken).ConfigureAwait(false);
        var target = stored.Count == 1
            ? await ReadableTargetAsync(ItemId.From(stored[0]), link.Value.WorkspaceId, cancellationToken).ConfigureAwait(false)
            : null;
        return Result.Success(target is null
            ? new LinkResolution(link.Value.Id.Value, title, "unavailable", null)
            : new LinkResolution(link.Value.Id.Value, title, "available",
                new LinkTarget(target.Id.Value, target.WorkspaceId.Value, target.Type, ItemProperties.ReadTitle(target.Properties))));
    }

    // The same checks as reading the target directly: workspace access, active, not locked, and, for a pet turn, not withheld.
    // A pet turn also never crosses workspaces here: its run is confined to the link's own workspace.
    private async ValueTask<Item?> ReadableTargetAsync(ItemId id, WorkspaceId home, CancellationToken cancellationToken)
    {
        var found = await visible.FindAsync(id, ItemAccess.Read, cancellationToken, lockedDetail: LockedText).ConfigureAwait(false);
        if (found.IsFailure || scope.IsPetTurn && (found.Value.WorkspaceId != home || ItemSettings.Read(found.Value.Settings).WithholdFromPets))
        {
            return null;
        }

        return found.Value;
    }
}

public static class LinkEndpoints
{
    public static IEndpointRouteBuilder MapLinkEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/v1/workspaces/{workspaceId:guid}/links", Create).WithTags("Links").WithName("CreateLink")
            .WithSummary("Create a link item that points at one other item, in this workspace or another you can read")
            .Produces<ItemResponse>(StatusCodes.Status201Created).ProducesProblem(404).ProducesProblem(409).ProducesProblem(422)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        endpoints.MapGet("/api/v1/items/{itemId:guid}/link", Resolve).WithTags("Links").WithName("ResolveLink")
            .WithSummary("Where a link leads, for this viewer")
            .WithDescription("State 'available' names the target; 'unavailable' (the target is missing, in the trash, locked, withheld or in a workspace the caller cannot read) names nothing about it.")
            .Produces<LinkResolution>().ProducesProblem(404);
        return endpoints;
    }

    private static async Task<Results<Created<ItemResponse>, ProblemHttpResult>> Create(
        Guid workspaceId, CreateLinkRequest request, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher.SendAsync<CreateLink, Item>(new(WorkspaceId.From(workspaceId), request), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess
            ? TypedResults.Created($"/api/v1/items/{result.Value.Id}", ItemMapping.ToResponse(result.Value, false))
            : Problem(context, result.Error);
    }

    private static async Task<Results<Ok<LinkResolution>, ProblemHttpResult>> Resolve(
        Guid itemId, HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await dispatcher.QueryAsync<ResolveLink, Result<LinkResolution>>(new(ItemId.From(itemId)), context.RequestAborted).ConfigureAwait(false);
        return result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(context, result.Error);
    }

    private static ProblemHttpResult Problem(HttpContext context, NixError error)
    {
        var status = error.Code switch
        {
            "items.invalid_properties" => 422,
            "items.children_protected" or "items.reserved_type" => 409,
            "items.locked" => 423,
            "links.interactive_only" => 403,
            _ => 404,
        };
        return TypedResults.Problem(ApiProblem.Create(context, status, error.Code, "Link request refused", error.Message));
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(CreateLinkRequest))]
[JsonSerializable(typeof(LinkResolution))]
internal sealed partial class LinkJson : JsonSerializerContext;
