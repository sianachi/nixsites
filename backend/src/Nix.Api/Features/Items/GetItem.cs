using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Properties;
using Nix.Messaging;

namespace Nix.Features.Items;

/// <summary>Reads one item.</summary>
/// <param name="ItemId">The item.</param>
/// <remarks>
/// An item the caller may not read is reported as not found, never as forbidden: "you may not see
/// this" confirms the thing exists, which is how an outsider enumerates a workspace one identifier
/// at a time. Row-level security makes the two indistinguishable here by construction - an
/// invisible row simply is not returned. Row-level security answers the tenant question; the
/// permission resolver answers the workspace one, and both must agree before a row is returned.
/// </remarks>
public sealed record GetItem(ItemId ItemId) : IQuery<Result<Item>>;

/// <summary>Reads one item.</summary>
/// <remarks>
/// An item the caller may not read is reported as not found, never as forbidden: "you may not see
/// this" confirms the thing exists, which is how an outsider enumerates a workspace one identifier
/// at a time. Row-level security makes the two indistinguishable here by construction - an
/// invisible row simply is not returned. Row-level security answers the tenant question; the
/// permission resolver answers the workspace one, and both must agree before a row is returned.
/// </remarks>
public sealed class GetItemHandler(
    IVisibleItems visible,
    IItemLocks locks,
    AccessTokenSessionContext scope)
    : IQueryHandler<GetItem, Result<Item>>
{
    /// <summary>Reads the item.</summary>
    /// <param name="query">The item to read.</param>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The item, or why it could not be read.</returns>
    public async ValueTask<Result<Item>> HandleAsync(GetItem query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);

        var itemId = query.ItemId;

        // A pet turn learns nothing past a closed lock: it keeps the plain not-found below.
        var found = await visible.FindAsync(itemId, ItemAccess.Read, cancellationToken, lockJudgedByCaller: !scope.IsPetTurn)
            .ConfigureAwait(false);

        // A member who follows a link into a closed lock is told which lock opens it, so the page can
        // ask for that password. The item's own fields stay withheld: only the lock's id is said.
        if (found.IsSuccess
            && found.Value.ParentId is { } parent
            && await locks.HidesChildrenOfAsync(parent, cancellationToken).ConfigureAwait(false))
        {
            var lockItemId = (await locks.GetStateAsync(parent, cancellationToken).ConfigureAwait(false)).LockItemId;
            return lockItemId is { } holder
                ? Result.Failure<Item>(ItemErrors.Locked($"Item {holder} is locked. Unlock it to open what is inside it."))
                : Result.Failure<Item>(ItemErrors.NotFound($"No item {itemId} is visible."));
        }

        return found;
    }
}

/// <summary>
/// Route handler for reading one item.
/// </summary>
/// <remarks>
/// Named apart from <see cref="GetItem"/> itself: the query record already owns that identifier in
/// this namespace, and a route handler with the same name would be an ambiguous simple name at the
/// <c>MapGet</c> call site.
/// </remarks>
internal static class GetItemEndpoint
{
    /// <summary>Handles a request for one item.</summary>
    /// <param name="itemId">The item.</param>
    /// <param name="httpContext">The current request.</param>
    /// <param name="dispatcher">Sends the query to its handler.</param>
    /// <returns>The item, or a problem describing why it could not be read.</returns>
    internal static async Task<Results<Ok<ItemResponse>, ProblemHttpResult>> Handle(
        Guid itemId,
        HttpContext httpContext,
        [FromServices] NixDispatcher dispatcher,
        [FromServices] IItemTree tree)
    {
        var result = await dispatcher
            .QueryAsync<GetItem, Result<Item>>(new GetItem(ItemId.From(itemId)), httpContext.RequestAborted)
            .ConfigureAwait(false);

        if (result.IsFailure)
        {
            return TypedResults.Problem(ItemEndpoints.Problem(httpContext, result.Error));
        }

        var item = result.Value;

        var withChildren = await dispatcher
            .QueryAsync<ItemsWithChildren, IReadOnlySet<ItemId>>(
                new ItemsWithChildren(item.WorkspaceId, [item.Id]),
                httpContext.RequestAborted)
            .ConfigureAwait(false);

        // Folded from the item's own schema, because a rollup declared at an item is about that
        // item's children - which is the same question a listing asks of its container.
        var rollups = await dispatcher
            .QueryAsync<ItemRollups, IReadOnlyDictionary<ItemId, JsonObject>>(
                new ItemRollups(item.WorkspaceId, [item.Id], item.Id),
                httpContext.RequestAborted)
            .ConfigureAwait(false);

        // Withholding covers the subtree, and a client that prepares model input from this row (the
        // companion in the browser) has no other way to learn about the items above it.
        var withheld = await tree.IsWithheldFromPetsAsync(item.Id, httpContext.RequestAborted).ConfigureAwait(false);

        var response = ItemMapping.ToResponse(
            item,
            withChildren.Contains(item.Id),
            rollups.TryGetValue(item.Id, out var computed) ? computed : new JsonObject());
        return TypedResults.Ok(response with { WithheldFromPets = withheld });
    }
}
