using System.Text.Json.Nodes;
using Nix.Domain.Properties;
using Nix.Features.Properties;

namespace Nix.Tests.Features.Properties;

public sealed class FieldValueMigrationTests
{
    private static readonly PropertyDefinition Status = new("status", "Status", PropertyType.Select, ["Doing", "Done"], false);
    private static readonly PropertyDefinition Hours = new("hours", "Hours", PropertyType.Number, [], false);

    [Fact]
    public void A_swap_uses_the_original_once_and_preserves_the_input_and_unrelated_keys()
    {
        var original = Object("""{"status":"Doing","title":"Plan","extra":{"nested":42}}""");
        var schema = Schema(Status);
        FieldChoiceChange[] swaps = [new("status", "Doing", "Done"), new("status", "Done", "Doing")];
        Assert.Null(FieldValueMigration.Validate(schema, schema, swaps));

        var (after, issues) = FieldValueMigration.Transform(original, schema, schema, swaps);
        Assert.Empty(issues);
        Assert.Equal("Done", after["status"]!.GetValue<string>());
        Assert.Equal("Doing", original["status"]!.GetValue<string>());
        Assert.Equal("Plan", after["title"]!.GetValue<string>());
        Assert.True(JsonNode.DeepEquals(original["extra"], after["extra"]));
    }

    [Fact]
    public void Multiple_choices_can_merge_or_clear_without_duplicate_values()
    {
        var field = Status with { Type = PropertyType.MultiSelect, Options = ["Queued", "Doing", "Done"] };
        var source = Object("""{"status":["Queued","Doing","Done"]}""");
        var (after, issues) = FieldValueMigration.Transform(
            source, Schema(field), Schema(field with { Options = ["Done"] }),
            [new("status", "Queued", null), new("status", "Doing", "Done")]);
        Assert.Empty(issues);
        Assert.Equal("""["Done"]""", after["status"]!.ToJsonString());
    }

    [Fact]
    public void A_missing_required_value_is_untouched_but_explicitly_clearing_one_is_refused()
    {
        var schema = Schema(Status);
        var required = Schema(Status with { Required = true });
        FieldChoiceChange[] clear = [new("status", "Doing", null)];
        Assert.Empty(FieldValueMigration.Transform(new JsonObject(), schema, required, clear).Issues);
        var before = Object("""{"status":"Doing"}""");
        Assert.NotEmpty(FieldValueMigration.Transform(before, schema, required, clear).Issues);
        var (after, issues) = FieldValueMigration.Transform(before, schema, schema, clear);
        Assert.Empty(issues);
        Assert.False(after.ContainsKey("status"));
    }

    [Fact]
    public void Explicit_required_defaults_fill_only_missing_values_and_validate_the_destination()
    {
        var schema = Schema(Hours);
        var required = Schema(Hours with { Required = true });
        var defaults = Object("""{"hours":3}""");
        var missing = FieldValueMigration.Transform(new JsonObject(), schema, required, [], defaults);
        Assert.Empty(missing.Issues);
        Assert.Equal(3, missing.After["hours"]!.GetValue<int>());
        var present = FieldValueMigration.Transform(Object("""{"hours":0}"""), schema, required, [], defaults);
        Assert.Equal(0, present.After["hours"]!.GetValue<int>());
        Assert.NotEmpty(FieldValueMigration.Transform(
            new JsonObject(), schema, required, [], Object("""{"hours":"three"}""")).Issues);
    }

    [Fact]
    public void A_removed_definition_keeps_the_value_and_resurfacing_it_never_guesses_the_type()
    {
        var before = Object("""{"hours":"5"}""");
        var text = Schema(Hours with { Type = PropertyType.Text });
        var removed = FieldValueMigration.Transform(before, text, PropertySchema.Empty, []);
        Assert.True(JsonNode.DeepEquals(before, removed.After));
        Assert.Empty(removed.Issues);
        var restored = FieldValueMigration.Transform(removed.After, PropertySchema.Empty, Schema(Hours), []);
        Assert.NotEmpty(restored.Issues);
        Assert.True(JsonNode.DeepEquals(before, restored.After));
    }

    [Theory]
    [InlineData(PropertyType.Text, PropertyType.Number, "\"12.25\"", "12.25")]
    [InlineData(PropertyType.Number, PropertyType.Text, "73.5", "\"73.5\"")]
    [InlineData(PropertyType.Text, PropertyType.Checkbox, "\"true\"", "true")]
    [InlineData(PropertyType.Select, PropertyType.MultiSelect, "\"Doing\"", "[\"Doing\"]")]
    [InlineData(PropertyType.MultiSelect, PropertyType.Select, "[\"Doing\"]", "\"Doing\"")]
    public void Compatible_conversions_are_visible_in_the_preview(
        PropertyType from, PropertyType to, string input, string expected)
    {
        var after = ChangeType(from, to, input);
        Assert.Empty(after.Issues);
        Assert.Equal(expected, after.After["status"]!.ToJsonString());
    }

    [Theory]
    [InlineData(PropertyType.Text, PropertyType.Number, "\"1,200\"")]
    [InlineData(PropertyType.Text, PropertyType.Number, "\"NaN\"")]
    [InlineData(PropertyType.Text, PropertyType.Number, "\"12 hours\"")]
    [InlineData(PropertyType.Text, PropertyType.Date, "\"not a date\"")]
    [InlineData(PropertyType.Text, PropertyType.Checkbox, "\"yes\"")]
    [InlineData(PropertyType.MultiSelect, PropertyType.Select, "[\"Doing\",\"Done\"]")]
    public void Incompatible_values_are_reported_without_truncation(
        PropertyType from, PropertyType to, string input)
    {
        var after = ChangeType(from, to, input);
        Assert.NotEmpty(after.Issues);
        Assert.Equal(input, after.After["status"]!.ToJsonString());
    }

    [Fact]
    public void Losing_a_referenced_field_or_introducing_a_cycle_is_refused()
    {
        var formula = new PropertyDefinition("cost", "Cost", PropertyType.Formula, [], false, "[hours] * 20");
        var total = new PropertyDefinition("total", "Total", PropertyType.Rollup, [], false, Aggregate: RollupAggregate.Sum, Source: "hours");
        Assert.NotNull(FieldValueMigration.Validate(Schema(Hours, formula), Schema(formula), []));
        Assert.NotNull(FieldValueMigration.Validate(Schema(Hours, total), Schema(total), []));
        Assert.NotNull(FieldValueMigration.Validate(Schema(Hours, formula), Schema(Hours, formula with { Expression = "[cost]" }), []));
        Assert.Null(FieldValueMigration.Validate(Schema(Hours, formula), Schema(formula with { Expression = "\"[hours]\"" }), []));
    }

    [Fact]
    public void A_choice_move_must_have_one_known_source_and_an_offered_destination()
    {
        var schema = Schema(Status);
        var move = new FieldChoiceChange("status", "Doing", "Done");
        Assert.NotNull(FieldValueMigration.Validate(schema, schema, [move, move]));
        Assert.NotNull(FieldValueMigration.Validate(schema, schema, [move with { To = "Unknown" }]));
        Assert.NotNull(FieldValueMigration.Validate(schema, schema, [move with { From = "Unknown" }]));
        Assert.NotNull(FieldValueMigration.Validate(schema, schema, [null!]));
        var withoutDoing = Schema(Status with { Options = ["Done"] });
        var original = Object("""{"status":"Doing"}""");
        Assert.NotEmpty(FieldValueMigration.Transform(original, schema, withoutDoing, []).Issues);
    }

    private static (JsonObject After, IReadOnlyList<string> Issues) ChangeType(
        PropertyType from, PropertyType to, string input)
    {
        static PropertySchema As(PropertyType type) =>
            Schema(Status with { Type = type, Options = type.HasOptions() ? Status.Options : [] });

        return FieldValueMigration.Transform(new JsonObject { ["status"] = JsonNode.Parse(input) }, As(from), As(to), []);
    }

    private static PropertySchema Schema(params PropertyDefinition[] fields) =>
        new() { Properties = [.. fields], Inherit = true };

    private static JsonObject Object(string json) => JsonNode.Parse(json)!.AsObject();
}
