using Nix.Domain.Items;

namespace Nix.Domain.Graph;

/// <summary>One item's subtree as a graph, and which of its nodes sit outside that subtree.</summary>
/// <param name="Graph">The nodes (subtree first, then neighbours) and the reference edges between them.</param>
/// <param name="NeighbourIds">The nodes that are one reference outside the subtree, not part of it.</param>
public sealed record ItemGraph(WorkspaceGraph Graph, IReadOnlyList<ItemId> NeighbourIds);
