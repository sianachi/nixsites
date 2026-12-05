using Nix.Domain.Graph;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;

namespace Nix.Abstractions;

/// <summary>
/// Reads one item's subtree as a graph with the same filters as <see cref="IWorkspaceGraph"/>:
/// readable workspaces, lifecycle, closed locks, hidden ancestors and pet withholding are
/// predicates in the statement, never a pass over its rows.
/// </summary>
public interface IItemGraph
{
    /// <summary>The subtree under <paramref name="rootId"/>, and optionally its one-hop neighbours.</summary>
    /// <param name="workspaceId">The workspace the root belongs to.</param>
    /// <param name="readableWorkspaces">Where the caller is allowed to look.</param>
    /// <param name="rootId">The item the graph is drawn from.</param>
    /// <param name="depth">Levels below the root to include, or <see langword="null"/> for all.</param>
    /// <param name="includeNeighbours">Whether to add items one reference outside the subtree.</param>
    /// <param name="nodeLimit">The most nodes to return, neighbours included.</param>
    /// <param name="linkLimit">The most links to return.</param>
    /// <param name="cancellationToken">Cancels the read.</param>
    /// <returns>The graph, which may be empty.</returns>
    public ValueTask<ItemGraph> ReadAsync(
        WorkspaceId workspaceId,
        IReadOnlyList<WorkspaceId> readableWorkspaces,
        ItemId rootId,
        int? depth,
        bool includeNeighbours,
        int nodeLimit,
        int linkLimit,
        CancellationToken cancellationToken);
}
