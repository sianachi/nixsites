using System.Collections.Immutable;

namespace Nix.Domain.Views;

/// <summary>Where one item sits on a graph view's canvas, kept so a dragged note stays where it was put.</summary>
/// <param name="ItemId">The item. May name one that has since left the subtree; readers ignore it.</param>
/// <param name="X">Horizontal position, in canvas units.</param>
/// <param name="Y">Vertical position, in canvas units.</param>
public sealed record GraphPosition(Guid ItemId, double X, double Y);

/// <summary>A graph view's scope, filters and saved item positions.</summary>
/// <param name="Depth">How many levels of the subtree to draw (1 to 10); null draws all of it.</param>
/// <param name="IncludeNeighbours">Also draw items one reference away from the subtree, in the same workspace.</param>
/// <param name="Types">Item types to show; default or empty shows all.</param>
/// <param name="ColorBy">A property whose value colours each node.</param>
/// <param name="Positions">Saved positions, at most <see cref="MaximumPositions"/>.</param>
/// <remarks>
/// Stored on the view and ignored on every other kind (ADR-0020). Positions are a drawing aid, not
/// a placement: an item's sibling order is untouched.
/// </remarks>
public sealed record GraphOptions(
    int? Depth = null,
    bool IncludeNeighbours = false,
    ImmutableArray<string> Types = default,
    string? ColorBy = null,
    ImmutableArray<GraphPosition> Positions = default)
{
    /// <summary>The deepest level a graph view may ask for.</summary>
    public const int MaximumDepth = 10;

    /// <summary>The most saved positions one view may carry.</summary>
    public const int MaximumPositions = 500;

    /// <summary>The most item types one view may filter to.</summary>
    public const int MaximumTypes = 32;

    /// <summary>The longest item type name.</summary>
    public const int MaximumTypeLength = 40;

    /// <summary>The largest coordinate magnitude a position may hold.</summary>
    public const double MaximumCoordinate = 1_000_000;

    /// <summary>Whether these options say nothing a default graph would not.</summary>
    public bool IsEmpty =>
        Depth is null && !IncludeNeighbours && Types.IsDefaultOrEmpty && ColorBy is null && Positions.IsDefaultOrEmpty;

    /// <summary>The first reason these options cannot be stored, or <see langword="null"/>.</summary>
    /// <returns>A clause finishing "'&lt;view name&gt;': ...".</returns>
    public string? Refuse()
    {
        if (Depth is < 1 or > MaximumDepth)
        {
            return $"a graph's depth may be from 1 to {MaximumDepth}";
        }

        if (!Types.IsDefaultOrEmpty
            && (Types.Length > MaximumTypes
                || Types.Any(type => type is not { Length: > 0 and <= MaximumTypeLength })))
        {
            return $"a graph may filter to at most {MaximumTypes} item types of at most {MaximumTypeLength} characters";
        }

        if (ColorBy is { Length: 0 or > ViewDefinitionRules.MaximumKeyLength })
        {
            return $"the property to colour by must be named, in at most {ViewDefinitionRules.MaximumKeyLength} characters";
        }

        if (Positions.IsDefaultOrEmpty)
        {
            return null;
        }

        if (Positions.Length > MaximumPositions)
        {
            return $"a graph may save at most {MaximumPositions} positions";
        }

        var seen = new HashSet<Guid>();
        foreach (var position in Positions)
        {
            if (position is null
                || !seen.Add(position.ItemId)
                || !IsCoordinate(position.X)
                || !IsCoordinate(position.Y))
            {
                return "saved positions need a distinct item each and finite coordinates within "
                    + $"{MaximumCoordinate:0} of the origin";
            }
        }

        return null;
    }

    private static bool IsCoordinate(double value) => double.IsFinite(value) && Math.Abs(value) <= MaximumCoordinate;
}
