using System.Collections.Immutable;

namespace Nix.Domain.Views;

/// <summary>Merges a writer's saved graph positions with the stored ones the writer cannot read.</summary>
public static class GraphPositions
{
    /// <summary>
    /// The writer's positions, cut to fit, plus every stored position it cannot read, at most
    /// <see cref="GraphOptions.MaximumPositions"/> in all: hidden positions keep their slots.
    /// </summary>
    public static ImmutableArray<GraphPosition> KeepHidden(
        ImmutableArray<GraphPosition> incoming, IEnumerable<GraphPosition> stored, Func<Guid, bool> readable)
    {
        var hidden = stored.Where(position => !readable(position.ItemId)).DistinctBy(position => position.ItemId).ToList();
        var hiddenIds = hidden.Select(position => position.ItemId).ToHashSet();
        var own = (incoming.IsDefault ? [] : incoming).Where(position => !hiddenIds.Contains(position.ItemId));
        return [.. own.Take(Math.Max(GraphOptions.MaximumPositions - hidden.Count, 0)).Concat(hidden)];
    }
}
