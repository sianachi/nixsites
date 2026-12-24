using System.Collections.Immutable;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Nix.Domain.Properties;

namespace Nix.Features.Properties;

/// <summary>An explicit choice reassignment. A null target clears that choice.</summary>
public sealed record FieldChoiceChange(string Key, string From, string? To);

/// <summary>Pure, shared preview and apply rules for an explicitly requested structure change.</summary>
public static class FieldValueMigration
{
    /// <summary>Checks the proposed schema and any moves of existing choices in its scope.</summary>
    public static string? Validate(
        PropertySchema before,
        PropertySchema after,
        IReadOnlyList<FieldChoiceChange> choices)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);
        ArgumentNullException.ThrowIfNull(choices);

        if (PropertySchemaRules.Refuse(after) is { } refusal)
        {
            return refusal;
        }

        foreach (var field in after.Properties)
        {
            if (field.Options.Any(string.IsNullOrWhiteSpace)
                || field.Options.Distinct(StringComparer.Ordinal).Count() != field.Options.Length)
            {
                return $"Give each choice in {field.Label} a distinct name.";
            }

            // A rollup may use a field declared only on children. Refuse a reference we
            // are breaking here, without claiming to know the full schema of each child.
            foreach (var key in Dependencies(field))
            {
                if (after.Find(key) is null && before.Find(key) is { } lost)
                {
                    return $"{field.Label} uses {lost.Label}. Change that reference or keep {lost.Label}.";
                }
            }
        }

        var seen = new HashSet<(string Key, string From)>();
        foreach (var move in choices)
        {
            if (move is null || string.IsNullOrEmpty(move.Key) || string.IsNullOrWhiteSpace(move.From)
                || !seen.Add((move.Key, move.From)))
            {
                return "Specify each original field and choice once.";
            }

            var source = before.Find(move.Key);
            var target = after.Find(move.Key);
            if (source is null || !source.Type.HasOptions() || !source.Options.Contains(move.From, StringComparer.Ordinal)
                || target is null || !target.Type.HasOptions())
            {
                return $"Choose an existing option from {move.Key} to reassign.";
            }

            if (move.To is not null && !target.Options.Contains(move.To, StringComparer.Ordinal))
            {
                return $"Choose a replacement from the new options for {target.Label}.";
            }
        }

        return null;
    }

    /// <summary>
    /// Proposes a new bag without touching the input. The effective schemas and scoped
    /// reassignments exclude any field shadowed by a nearer declaration. Removed fields retain
    /// their stored values, as on ordinary schema writes.
    /// </summary>
    public static (JsonObject After, IReadOnlyList<string> Issues) Transform(
        JsonObject before,
        PropertySchema oldSchema,
        PropertySchema newSchema,
        IReadOnlyList<FieldChoiceChange> choices,
        JsonObject? fills = null)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(oldSchema);
        ArgumentNullException.ThrowIfNull(newSchema);
        ArgumentNullException.ThrowIfNull(choices);

        var after = before.DeepClone().AsObject();
        var touched = ImmutableArray.CreateBuilder<string>();
        var check = ImmutableArray.CreateBuilder<PropertyDefinition>();
        foreach (var next in newSchema.Properties)
        {
            if (before[next.Key] is not { } value)
            {
                // Only absence counts as empty. False, zero and an empty string are values.
                if (next.Required && fills?[next.Key] is { } fill)
                {
                    touched.Add(next.Key);
                    check.Add(next);
                    after[next.Key] = fill.DeepClone();
                }

                continue;
            }

            var old = oldSchema.Find(next.Key);
            var moves = choices.Count == 0 ? null : choices.Where(c => c.Key == next.Key)
                .ToDictionary(c => c.From, c => c.To, StringComparer.Ordinal);
            if (moves is not { Count: > 0 } && old is not null && old.Type == next.Type
                && old.ChoiceSource == next.ChoiceSource && old.Options.SequenceEqual(next.Options, StringComparer.Ordinal))
            {
                continue;
            }

            check.Add(next);
            // A restored declaration can reveal a retained value. Do not coerce it based
            // on a guess about the type it had when the declaration was removed.
            if (old is null)
            {
                continue;
            }

            var proposed = moves is { Count: > 0 } ? Reassign(value, moves) : value;
            if (proposed is not null && old.Type != next.Type)
            {
                proposed = ConvertValue(proposed, next.Type);
            }

            if (JsonNode.DeepEquals(value, proposed))
            {
                continue;
            }

            touched.Add(next.Key);
            if (proposed is null)
            {
                after.Remove(next.Key);
            }
            else
            {
                after[next.Key] = proposed;
            }
        }

        if (check.Count == 0)
        {
            return (after, []);
        }

        // The ordinary validator checks the whole bag on a value write. A schema-only
        // change checks just the values being reinterpreted, without reviving old issues.
        var write = new PropertyWrite(after.ToJsonString(), touched.ToImmutable());
        var schema = touched.Count > 0 ? newSchema : newSchema with { Properties = check.ToImmutable() };
        return (after, PropertyValidator.ValidateWrite(write, schema).Select(v => v.Reason).ToArray());
    }

    private static IEnumerable<string> Dependencies(PropertyDefinition field)
    {
        if (field.Source is { } source)
        {
            yield return source;
        }

        if (field.ChoiceSource is { ItemId: null } choice)
        {
            yield return choice.Field;
        }

        foreach (var key in FormulaReferences.Read(field.Expression))
        {
            yield return key;
        }
    }

    private static JsonNode? Reassign(JsonNode value, Dictionary<string, string?> moves)
    {
        if (value is not JsonArray array)
        {
            return value is JsonValue scalar && scalar.TryGetValue<string>(out var text)
                && moves.TryGetValue(text, out var replacement) ? JsonValue.Create(replacement) : value;
        }

        // Look up each original once so a swap is a swap. A many-to-one move can
        // join two options already selected together, which should appear only once.
        var result = new JsonArray();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var changed = false;
        foreach (var element in array)
        {
            if (element is not JsonValue member || !member.TryGetValue<string>(out var text))
            {
                return value;
            }

            if (moves.TryGetValue(text, out var replacement))
            {
                changed |= text != replacement;
                if (replacement is null)
                {
                    continue;
                }

                text = replacement;
            }

            if (seen.Add(text))
            {
                result.Add(text);
            }
        }

        return !changed ? value : result.Count == 0 ? null : result;
    }

    // Unsupported conversions keep the original and let the target type's validator
    // explain why it doesn't fit. In particular, never silently take the first of many.
    private static JsonNode ConvertValue(JsonNode value, PropertyType target)
    {
        if (value is JsonArray array)
        {
            return target == PropertyType.Select && array.Count == 1 && array[0] is { } only
                ? only.DeepClone()
                : value;
        }

        if (value is not JsonValue scalar)
        {
            return value;
        }

        if (!scalar.TryGetValue<string>(out var text))
        {
            return target is PropertyType.Text or PropertyType.LongText ? JsonValue.Create(value.ToJsonString()) : value;
        }

        if (target == PropertyType.MultiSelect)
        {
            return new JsonArray(JsonValue.Create(text));
        }

        if (target == PropertyType.Checkbox && bool.TryParse(text, out var flag))
        {
            return JsonValue.Create(flag);
        }

        if (target == PropertyType.Number
            && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
            && double.IsFinite(number))
        {
            // Preserve the actual decimal digits instead of round-tripping a double.
            try
            {
                if (JsonNode.Parse(text) is JsonValue parsed && parsed.GetValueKind() == JsonValueKind.Number)
                {
                    return parsed;
                }
            }
            catch (JsonException)
            {
                // A localized or padded number such as 001 is not an unambiguous JSON number.
            }
        }

        return value;
    }
}
