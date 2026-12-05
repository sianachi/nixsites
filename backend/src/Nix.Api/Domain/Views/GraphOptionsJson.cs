using System.Collections.Immutable;
using System.Text.Json.Nodes;

namespace Nix.Domain.Views;

/// <summary>
/// Stores a graph view's <see cref="GraphOptions"/> as the <c>graph</c> object of its view entry.
/// </summary>
/// <remarks>
/// Written sparsely, so a graph nobody configured stores no <c>graph</c> key. Read fail-soft: an
/// entry this build cannot use is dropped rather than costing the view.
/// </remarks>
internal static class GraphOptionsJson
{
    /// <summary>The key the options are stored under on a view entry.</summary>
    internal const string Key = "graph";

    internal static JsonObject? Write(GraphOptions? options)
    {
        if (options is null || options.IsEmpty)
        {
            return null;
        }

        var entry = new JsonObject();
        if (options.Depth is { } depth)
        {
            entry["depth"] = depth;
        }

        if (options.IncludeNeighbours)
        {
            entry["includeNeighbours"] = true;
        }

        if (!options.Types.IsDefaultOrEmpty)
        {
            entry["types"] = new JsonArray([.. options.Types.Select(type => (JsonNode?)JsonValue.Create(type))]);
        }

        if (options.ColorBy is not null)
        {
            entry["colorBy"] = options.ColorBy;
        }

        if (!options.Positions.IsDefaultOrEmpty)
        {
            entry["positions"] = new JsonArray([.. options.Positions.Select(position => (JsonNode?)new JsonObject
            {
                ["itemId"] = position.ItemId.ToString("D"),
                ["x"] = position.X,
                ["y"] = position.Y,
            })]);
        }

        return entry;
    }

    internal static GraphOptions? Read(JsonNode? node)
    {
        if (node is not JsonObject stored)
        {
            return null;
        }

        var types = stored["types"] is JsonArray typeArray
            ? typeArray
                .Select(entry => entry is JsonValue value && value.TryGetValue(out string? text) ? text : null)
                .Where(text => text is { Length: > 0 and <= GraphOptions.MaximumTypeLength })
                .Take(GraphOptions.MaximumTypes)
                .Select(text => text!)
                .ToImmutableArray()
            : default;

        var seen = new HashSet<Guid>();
        var positions = stored["positions"] is JsonArray positionArray
            ? positionArray
                .Select(ReadPosition)
                .Where(position => position is not null && seen.Add(position.ItemId))
                .Take(GraphOptions.MaximumPositions)
                .Select(position => position!)
                .ToImmutableArray()
            : default;

        var options = new GraphOptions(
            stored["depth"] is JsonValue depth
                && depth.TryGetValue(out int levels)
                && levels is >= 1 and <= GraphOptions.MaximumDepth
                    ? levels
                    : null,
            stored["includeNeighbours"] is JsonValue flag && flag.TryGetValue(out bool include) && include,
            types,
            stored["colorBy"] is JsonValue color && color.TryGetValue(out string? key) && key is { Length: > 0 }
                ? key
                : null,
            positions);

        return options.IsEmpty ? null : options;
    }

    private static GraphPosition? ReadPosition(JsonNode? node) =>
        node is JsonObject entry
            && entry["itemId"] is JsonValue id
            && id.TryGetValue(out string? text)
            && Guid.TryParse(text, out var item)
            && entry["x"] is JsonValue x
            && x.TryGetValue(out double left)
            && entry["y"] is JsonValue y
            && y.TryGetValue(out double top)
            && double.IsFinite(left)
            && double.IsFinite(top)
            && Math.Abs(left) <= GraphOptions.MaximumCoordinate
            && Math.Abs(top) <= GraphOptions.MaximumCoordinate
                ? new GraphPosition(item, left, top)
                : null;
}
