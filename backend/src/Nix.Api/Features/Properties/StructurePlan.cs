using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Properties;
using Nix.Domain.Views;
using Nix.Features.Views;
using Nix.Serialization;

namespace Nix.Features.Properties;

/// <summary>The same in-memory plan drives preview and apply. Only changed keys enter the two patches.</summary>
internal sealed record StructurePlan(
    PropertySchema Schema,
    StoredViews Views,
    Dictionary<Guid, JsonObject> Updates,
    Dictionary<Guid, JsonObject> Inverse,
    string[] Keys,
    StructureChangeResponse Preview)
{
    private const int MaximumPreviewBytes = 512 * 1024;

    internal static Result<StructurePlan> Create(
        StructureChangeRequest request, PropertySchema inherited, StructureBranch branch)
    {
        var root = branch.Members[0];
        if (request.BaseSchema is null || request.Schema is null || request.Views?.Views is null
            || !PropertyMapping.TryToDomain(request.BaseSchema, out var basis, out _)
            || !PropertyMapping.TryToDomain(request.Schema, out var next, out _))
        {
            return Result.Failure<StructurePlan>(PropertyErrors.InvalidSchema(
                "Provide the original fields, proposed fields and views."));
        }

        var declared = PropertySchemaJson.Read(root.Item.Schema);
        if (PropertySchemaJson.Write(basis) != PropertySchemaJson.Write(declared))
        {
            return Result.Failure<StructurePlan>(PropertyErrors.SchemaBaseChanged());
        }

        if (ViewConfigurationVersion.FromStored(root.Item.Views) != request.Views.ExpectedVersion)
        {
            return Result.Failure<StructurePlan>(PropertyErrors.ViewVersionConflict());
        }

        if (!ViewMapping.TryToDomain(request.Views, out var mapped, out var refusal))
        {
            return Result.Failure<StructurePlan>(PropertyErrors.InvalidViews(refusal));
        }

        var stored = ViewDefinitionsJson.Read(root.Item.Views);
        var views = new StoredViews(mapped, request.Views.Default, request.Views.HideDocument ?? stored.HideDocument);
        if (SetContainerViewsHandler.Validate(mapped, views.Default, views.HideDocument) is { } invalid)
        {
            return Result.Failure<StructurePlan>(invalid);
        }

        var choices = request.Choices ?? [];
        if (choices.Any(c => c is null || string.IsNullOrEmpty(c.Key)
            || declared.Find(c.Key) is null || next.Find(c.Key) is null))
        {
            return Result.Failure<StructurePlan>(PropertyErrors.InvalidSchema(
                "Only choices on fields declared here can be reassigned."));
        }

        var effective = StructureBranch.Merge(inherited, next);
        if (SetItemSchemaHandler.Validate(next) is { } error)
        {
            return Result.Failure<StructurePlan>(error);
        }

        foreach (var original in declared.Properties)
        {
            if (next.Find(original.Key) is null && effective.Find(original.Key) is { } fallback
                && fallback.Type != original.Type)
            {
                return Result.Failure<StructurePlan>(PropertyErrors.InvalidSchema(
                    $"Removing {original.Label} would expose a different inherited type. Match that type first."));
            }
        }

        if (FieldValueMigration.Validate(root.Before, effective, choices) is { } reason)
        {
            return Result.Failure<StructurePlan>(PropertyErrors.InvalidSchema(reason));
        }

        var fills = request.Fills ?? new JsonObject();
        if (fills.Any(pair => next.Find(pair.Key) is not { Required: true }
            || pair.Value is null or JsonArray { Count: 0 }
            || pair.Value is JsonValue scalar && scalar.TryGetValue<string>(out var text) && string.IsNullOrWhiteSpace(text)))
        {
            return Result.Failure<StructurePlan>(PropertyErrors.InvalidSchema(
                "Fill only required fields declared here, using a non-empty value."));
        }

        var fillKeys = fills.Select(pair => pair.Key).ToArray();
        if (fillKeys.Length != 0)
        {
            var violations = PropertyValidator.ValidateWrite(new PropertyWrite(fills.ToJsonString(), [.. fillKeys]), next);
            if (!violations.IsEmpty)
            {
                return Result.Failure<StructurePlan>(PropertyErrors.InvalidProperties(violations));
            }
        }

        if (Encoding.UTF8.GetByteCount(PropertySchemaJson.Write(next)) > PropertyValidator.MaximumBytes
            || Encoding.UTF8.GetByteCount(ViewDefinitionsJson.Write(mapped, views.Default, views.HideDocument) ?? string.Empty)
                > ViewDefinitionsJson.MaximumBytes)
        {
            return Result.Failure<StructurePlan>(PropertyErrors.InvalidSchema("The field or view definition is too large."));
        }

        var keys = root.Before.Properties.Concat(effective.Properties).Select(p => p.Key)
            .Where(k => !QueryFields.IsReserved(k)).Distinct(StringComparer.Ordinal).ToArray();
        var guarded = keys.Where(key =>
        {
            var previous = root.Before.Find(key);
            var proposed = effective.Find(key);
            return previous is null || proposed is null || previous.Type != proposed.Type || previous.Unique != proposed.Unique
                || previous.ChoiceSource != proposed.ChoiceSource
                || !previous.Options.SequenceEqual(proposed.Options, StringComparer.Ordinal)
                || fills.ContainsKey(key) || choices.Any(c => c.Key == key);
        }).ToArray();
        var after = new Dictionary<ItemId, PropertySchema>();
        var patches = new Dictionary<Guid, JsonObject>();
        var inverse = new Dictionary<Guid, JsonObject>();
        var claimed = new HashSet<(string Key, string Value)>();
        var rows = new List<StructureImpactRow>();
        var issues = new List<string>();
        var truncated = branch.Truncated;
        var remaining = MaximumPreviewBytes;
        foreach (var member in branch.Members)
        {
            var item = member.Item;
            var isRoot = member.Depth == 0;
            var local = PropertySchemaJson.Read(item.Schema);
            var proposed = isRoot ? effective : StructureBranch.Merge(after[item.ParentId!.Value], local);
            after[item.Id] = proposed;
            var moves = choices.Where(c => !member.Shadowed.Contains(c.Key)).ToArray();
            var before = ReadBag(item);
            var defaults = isRoot || fillKeys.Length == 0 ? null : Project(fills, fillKeys, member.Shadowed);
            var (values, problems) = FieldValueMigration.Transform(before, member.Before, proposed, moves, defaults);
            var rowIssues = problems.Take(10).ToList();
            if (member.Depth == 1)
            {
                foreach (var field in next.Properties.Where(field => field.Unique))
                {
                    if (values[field.Key] is not JsonValue scalar || !scalar.TryGetValue<string>(out var value))
                    {
                        continue;
                    }

                    var canonical = RecordKeyCanonical.Canonicalize(field.Type, value, out var keyRefusal);
                    if (canonical is null)
                    {
                        rowIssues.Add($"{field.Label} {keyRefusal}");
                    }
                    else if (canonical.Length > 0 && !claimed.Add((field.Key, canonical)))
                    {
                        rowIssues.Add($"Two items would have the same {field.Label}. Choose distinct values.");
                    }
                    else if (!JsonNode.DeepEquals(before[field.Key], values[field.Key]))
                    {
                        values[field.Key] = canonical;
                    }
                }
            }

            if (!isRoot && !local.IsEmpty && FieldValueMigration.Validate(member.Before, proposed, moves) is { } dependency)
            {
                rowIssues.Add(dependency);
            }

            var previous = ViewDefinitionsJson.Read(item.Views);
            foreach (var view in (isRoot ? views : previous).Views)
            {
                var oldView = previous.Views.FirstOrDefault(v => v.Id == view.Id);
                if ((!view.CanRender(proposed) && (oldView is null || oldView.CanRender(member.Before)))
                    || LostReference(view, member.Before, proposed, moves))
                {
                    rowIssues.Add($"Update the fields used by {view.Name} before saving.");
                }
            }

            var patch = new JsonObject();
            var undo = new JsonObject();
            foreach (var key in guarded.Where(k => !member.Shadowed.Contains(k)))
            {
                if (!JsonNode.DeepEquals(before[key], values[key]))
                {
                    patch[key] = values[key]?.DeepClone();
                    undo[key] = before[key]?.DeepClone();
                }
            }

            if (patch.Count != 0)
            {
                patches.Add(item.Id.Value, patch);
                inverse.Add(item.Id.Value, undo);
                if (item.ManagedBy is not null || item.Type == MessageItem.Type)
                {
                    rowIssues.Add("This item has protected values that cannot be migrated.");
                }

                var inverseWrite = new PropertyWrite(before.ToJsonString(), [.. undo.Select(pair => pair.Key)]);
                if (!PropertyValidator.ValidateWrite(inverseWrite, member.Before).IsEmpty)
                {
                    rowIssues.Add("Fix the existing values first so this change can be undone.");
                }
            }

            if (isRoot && patch.Count == 0 && rowIssues.Count == 0)
            {
                continue;
            }

            if (rowIssues.Count > 0 && issues.Count == 0)
            {
                issues.Add(rowIssues[0]);
            }

            var row = new StructureImpactRow(item.Id.Value, isRoot ? null : item.ParentId?.Value,
                ItemProperties.ReadTitle(item.Properties), member.Depth,
                Project(before, keys, member.Shadowed), Project(values, keys, member.Shadowed), rowIssues);
            remaining -= JsonSerializer.SerializeToUtf8Bytes(row, StructureJsonContext.Default.StructureImpactRow).Length;
            if (remaining < 0)
            {
                truncated = true;
                continue;
            }

            rows.Add(row);
        }

        if (truncated && guarded.Length > 0)
        {
            issues.Add("Some items could not be checked. Unlock them or make this change in a smaller branch.");
        }

        var draft = JsonSerializer.Serialize(request with { Apply = false, ExpectedPreview = null },
            StructureJsonContext.Default.StructureChangeRequest);
        var version = ViewConfigurationVersion.FromStored(draft + Fingerprint(branch, keys));
        var response = new StructureChangeResponse(version, rows, truncated, issues, null);
        return Result.Success(new StructurePlan(next, views, patches, inverse, guarded, response));
    }

    // A descendant owns its own views. Never silently rewrite its options or leave an
    // explicit group, column or filter orphaned by the change made above it.
    private static bool LostReference(
        ViewDefinition view, PropertySchema before, PropertySchema after, FieldChoiceChange[] moves)
    {
        bool Lost(string? key) => key is not null && before.Find(key) is not null && after.Find(key) is null;
        bool LostChoice(string? key, string value) => key is not null &&
            ((before.Find(key)?.Options.Contains(value) == true && after.Find(key)?.Options.Contains(value) != true)
            || moves.Any(move => move.Key == key && move.From == value && move.To != value));
        bool LostFilter(FilterRule rule) => rule.IsGroup
            ? rule.Any.Any(LostFilter)
            : Lost(rule.Property) || LostChoice(rule.Property, rule.Value);

        return Lost(view.GroupBy) || Lost(view.SortBy) || Lost(view.RowBy)
            || Lost(view.DateProperty) || Lost(view.EndDateProperty) || Lost(view.DoneProperty)
            || Lost(view.CoverProperty) || Lost(view.MeasureProperty) || Lost(view.Chart?.SplitBy) || Lost(view.Graph?.ColorBy)
            || (!view.Columns.IsDefaultOrEmpty && view.Columns.Any(Lost))
            || (!view.Sorts.IsDefaultOrEmpty && view.Sorts.Any(sort => Lost(sort.Property)))
            || (!view.Aggregates.IsDefaultOrEmpty && view.Aggregates.Any(aggregate => Lost(aggregate.Property)))
            || (!view.GroupOrder.IsDefaultOrEmpty && view.GroupOrder.Any(group => LostChoice(view.GroupBy, group)))
            || (!view.CollapsedGroups.IsDefaultOrEmpty && view.CollapsedGroups.Any(group => LostChoice(view.GroupBy, group)))
            || (!view.GroupLimits.IsDefaultOrEmpty && view.GroupLimits.Any(limit => LostChoice(view.GroupBy, limit.Group)))
            || (!view.Filters.IsDefaultOrEmpty && view.Filters.Any(LostFilter));
    }

    // Undo guards the changed fields and the definitions that give them meaning. An unrelated
    // property edit on a child survives Undo. A move or a new inheriting item makes Undo stale.
    internal static string Fingerprint(StructureBranch branch, string[] keys)
    {
        var input = new StringBuilder();
        foreach (var member in branch.Members.OrderBy(m => m.Item.Id.Value))
        {
            var item = member.Item;
            input.Append(item.Id.Value).Append(item.ParentId?.Value)
                .Append(ViewConfigurationVersion.FromStored(item.Schema))
                .Append(ViewConfigurationVersion.FromStored(item.Views))
                .Append(ViewConfigurationVersion.FromStored(Project(ReadBag(item), keys, member.Shadowed).ToJsonString()));
        }

        input.Append(ViewConfigurationVersion.FromStored(PropertySchemaJson.Write(branch.Members[0].Before)));
        return ViewConfigurationVersion.FromStored(input.ToString());
    }

    private static JsonObject ReadBag(Item item) => JsonNode.Parse(item.Properties ?? "{}") as JsonObject ?? [];

    private static JsonObject Project(JsonObject values, string[] keys, IReadOnlySet<string> shadowed)
    {
        var projected = new JsonObject();
        foreach (var key in keys)
        {
            if (!shadowed.Contains(key) && values.TryGetPropertyValue(key, out var value))
            {
                projected[key] = value?.DeepClone();
            }
        }

        return projected;
    }
}
