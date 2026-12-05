using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Graph;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Features.Items;
using Nix.Messaging;

namespace Nix.Features.Graph;

/// <summary>Reads one item's subtree as a graph.</summary>
/// <param name="ItemId">The item the graph is drawn from.</param>
/// <param name="Depth">Levels below the item to draw, or <see langword="null"/> for the whole subtree.</param>
/// <param name="IncludeNeighbours">Whether to add items one reference outside the subtree.</param>
public sealed record GetItemGraph(ItemId ItemId, int? Depth, bool IncludeNeighbours)
    : IQuery<Result<ItemGraphResults>>;

/// <summary>What a subtree graph read found, and the ceilings it was read under.</summary>
/// <param name="Item">The item the graph was drawn from.</param>
/// <param name="Graph">The nodes and the edges between them.</param>
/// <param name="NeighbourIds">Which nodes are outside the subtree.</param>
/// <param name="NodeLimit">The node ceiling that was applied.</param>
/// <param name="LinkLimit">The link ceiling that was applied.</param>
public sealed record ItemGraphResults(Item Item, WorkspaceGraph Graph, IReadOnlyList<ItemId> NeighbourIds, int NodeLimit, int LinkLimit)
{
    /// <summary>Whether the node ceiling was reached.</summary>
    public bool NodesTruncated => Graph.Nodes.Count >= NodeLimit;

    /// <summary>Whether the link ceiling was reached.</summary>
    public bool LinksTruncated => Graph.Links.Count >= LinkLimit;
}

/// <summary>
/// Reads one item's subtree and the reference edges between its items.
/// </summary>
/// <remarks>
/// <para>
/// The root is resolved exactly as <see cref="GetItem"/> resolves it, so an item the caller cannot
/// read is not found and one inside a closed lock answers what a plain read answers. A pet turn
/// also gets not found for an item withheld from pets. Everything else - which nodes and edges
/// come back - is decided inside the statement by the filters the workspace graph uses, and shares
/// its ceilings.
/// </para>
/// </remarks>
public sealed class GetItemGraphHandler(
    IItemGraph graph,
    IVisibleItems visible,
    IItemLocks locks,
    IItemTree tree,
    IPermissionResolver permissions,
    AccessTokenSessionContext scope)
    : IQueryHandler<GetItemGraph, Result<ItemGraphResults>>
{
    /// <inheritdoc />
    public async ValueTask<Result<ItemGraphResults>> HandleAsync(GetItemGraph query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);

        var found = await new GetItemHandler(visible, locks, scope).HandleAsync(new GetItem(query.ItemId), cancellationToken)
            .ConfigureAwait(false);
        if (found.IsFailure)
        {
            return Result.Failure<ItemGraphResults>(found.Error);
        }

        var item = found.Value;
        if (scope.IsPetTurn && await tree.IsWithheldFromPetsAsync(item.Id, cancellationToken).ConfigureAwait(false))
        {
            return Result.Failure<ItemGraphResults>(ItemErrors.NotFound($"No item {query.ItemId} is visible."));
        }

        var workspaces = await permissions.ReadableWorkspacesAsync(cancellationToken).ConfigureAwait(false);
        if (!workspaces.Contains(item.WorkspaceId))
        {
            return Result.Failure<ItemGraphResults>(ItemErrors.NotFound($"No item {query.ItemId} is visible."));
        }

        var read = await graph
            .ReadAsync(
                item.WorkspaceId,
                workspaces,
                item.Id,
                query.Depth is { } levels ? Math.Clamp(levels, 1, Nix.Domain.Views.GraphOptions.MaximumDepth) : null,
                query.IncludeNeighbours,
                GetWorkspaceGraphHandler.MaximumNodes,
                GetWorkspaceGraphHandler.MaximumLinks,
                cancellationToken)
            .ConfigureAwait(false);

        return Result.Success(new ItemGraphResults(
            item,
            read.Graph,
            read.NeighbourIds,
            GetWorkspaceGraphHandler.MaximumNodes,
            GetWorkspaceGraphHandler.MaximumLinks));
    }
}

/// <summary>Route handler for reading an item's graph.</summary>
internal static class GetItemGraphEndpoint
{
    /// <summary>Handles a graph request.</summary>
    internal static async Task<Results<Ok<ItemGraphResponse>, ProblemHttpResult>> Handle(
        Guid itemId,
        int? depth,
        bool? neighbours,
        HttpContext httpContext,
        [FromServices] NixDispatcher dispatcher)
    {
        var result = await dispatcher
            .QueryAsync<GetItemGraph, Result<ItemGraphResults>>(
                new GetItemGraph(ItemId.From(itemId), depth, neighbours ?? false),
                httpContext.RequestAborted)
            .ConfigureAwait(false);

        if (result.IsFailure)
        {
            return TypedResults.Problem(ItemEndpoints.Problem(httpContext, result.Error));
        }

        var found = result.Value;
        return TypedResults.Ok(new ItemGraphResponse(
            itemId,
            found.Item.WorkspaceId.Value,
            GraphMapping.ToNodeResponses(found.Graph.Nodes),
            GraphMapping.ToLinkResponses(found.Graph.Links),
            [.. found.NeighbourIds.Select(neighbour => neighbour.Value)],
            found.NodeLimit,
            found.LinkLimit,
            found.NodesTruncated,
            found.LinksTruncated));
    }
}
