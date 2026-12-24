using System.Text.Json;
using System.Text.Json.Nodes;
using Nix.Domain.Habits;

namespace Nix.Domain.Items;

/// <summary>
/// Reserved <c>$</c> properties that an imported document may carry. Generic writes
/// refuse reserved keys.
/// </summary>
/// <remarks>
/// <para>
/// Imported trackers may carry habit settings (<c>$habit_</c>). Core reassigns set-by
/// stamps to the importing principal and strips calendar sync keys and all other reserved
/// properties.
/// </para>
/// <para>
/// <see cref="Refuse"/> checks the imported habit settings with the same validator as
/// the tracker endpoints before writing them.
/// </para>
/// </remarks>
public static class ReservedPropertyContent
{
    /// <summary>The prefixes imported content may carry.</summary>
    public static readonly IReadOnlyList<string> ContentPrefixes = [ItemProperties.HabitPrefix];

    /// <summary>Whether a key is in the reserved space and outside <paramref name="allowed"/>.</summary>
    /// <param name="key">The key.</param>
    /// <param name="allowed">The prefixes the feature allows.</param>
    /// <returns><see langword="true"/> when the key must not be carried.</returns>
    public static bool IsForbidden(string key, IReadOnlyList<string> allowed)
    {
        ArgumentNullException.ThrowIfNull(key);
        ArgumentNullException.ThrowIfNull(allowed);
        return key.Length > 0 && key[0] == '$' && !allowed.Any(prefix => key.StartsWith(prefix, StringComparison.Ordinal));
    }

    /// <summary>A bag with every key outside the allowlist removed.</summary>
    /// <param name="bag">The bag as JSON, or null.</param>
    /// <param name="allowed">The prefixes the feature allows.</param>
    /// <returns>The bag, unchanged when it carries nothing to drop or does not parse.</returns>
    public static string? Strip(string? bag, IReadOnlyList<string> allowed)
    {
        if (bag is null)
        {
            return bag;
        }

        try
        {
            if (JsonNode.Parse(bag) is not JsonObject document)
            {
                return bag;
            }

            var forbidden = document.Select(pair => pair.Key).Where(key => IsForbidden(key, allowed)).ToList();
            if (forbidden.Count == 0)
            {
                return bag;
            }

            foreach (var key in forbidden)
            {
                document.Remove(key);
            }

            return document.ToJsonString();
        }
        catch (Exception error) when (error is JsonException or ArgumentException)
        {
            // Returned unchanged so the caller's envelope validation refuses it, as WithTitle does.
            return bag;
        }
    }

    /// <summary>
    /// The sentence refusing an allowlisted group whose values its own validator rejects, or null.
    /// </summary>
    /// <param name="bag">The bag about to be applied.</param>
    /// <returns>The reason, or <see langword="null"/>.</returns>
    /// <remarks>
    /// Habit settings and their history are judged by <see cref="HabitHistory.Read"/> whenever
    /// their defining key is present.
    /// Decoded property names are checked, so JSON escapes cannot bypass the reserved-key rules.
    /// </remarks>
    public static string? Refuse(string? bag)
    {
        if (bag is null)
        {
            return null;
        }

        JsonObject content;
        try
        {
            if (JsonNode.Parse(bag) is not JsonObject parsed)
            {
                return "property content is malformed";
            }

            content = parsed;
            // Enumeration also refuses duplicate member names before the feature readers run.
            _ = content.Count;
        }
        catch (Exception error) when (error is JsonException or ArgumentException)
        {
            return "property content is malformed";
        }

        if (content.ContainsKey("$habit_frequency") && HabitHistory.Read(bag) is null)
        {
            return "a habit's settings or history are malformed";
        }

        return null;
    }
}
