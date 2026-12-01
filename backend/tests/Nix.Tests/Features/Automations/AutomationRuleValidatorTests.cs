using System.Text.Json.Nodes;
using Nix.Domain.Automations;
using Nix.Features.Automations;

namespace Nix.Tests.Features.Automations;

/// <summary>
/// The whole-rule checks the three JSON readers cannot make alone: a name, which references make
/// sense for which trigger, and which refusal code a caller receives.
/// </summary>
public sealed class AutomationRuleValidatorTests
{
    private static readonly Guid Scope = Guid.Parse("0199a000-0000-7000-8000-0000000000c0");
    private const string Schedule = """{"type":"schedule","freq":"daily","interval":1,"time":"09:00"}""";

    private static AutomationRuleInput Input(
        string trigger,
        string actions,
        string? conditions = null,
        Guid? scope = null,
        string name = "My rule") =>
        new(
            name,
            true,
            scope,
            JsonNode.Parse(trigger)!.AsObject(),
            conditions is null ? null : JsonNode.Parse(conditions)!.AsArray(),
            JsonNode.Parse(actions)!.AsArray());

    [Fact]
    public void A_property_rule_with_conditions_and_a_triggering_item_target_is_valid()
    {
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"property_changed","key":"status","to":{"value":"done"}}""",
            """[{"type":"set_property","target":"triggering_item","key":"done_on","value":"today"}]""",
            """[{"key":"priority","op":"equals","value":"high"}]"""));

        Assert.True(result.IsSuccess, result.IsFailure ? result.Error.Message : string.Empty);
        Assert.Equal("My rule", result.Value.Name);
        Assert.Single(result.Value.Conditions);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void A_blank_name_is_refused(string name)
    {
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"schedule","freq":"daily","interval":1,"time":"09:00"}""",
            """[{"type":"notify","title":"Hi"}]""",
            name: name));

        Assert.Equal(AutomationErrors.InvalidCode, result.Error.Code);
    }

    [Fact]
    public void Five_actions_that_each_fit_but_together_exceed_the_stored_bound_are_refused()
    {
        var value = new string('v', 4000);
        var action = $$"""{"type":"set_property","target":"triggering_item","key":"k","value":"{{value}}"}""";
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"property_changed","key":"status"}""",
            $"[{string.Join(',', Enumerable.Repeat(action, 5))}]"));

        Assert.True(result.IsFailure);
        Assert.Equal(AutomationErrors.InvalidCode, result.Error.Code);
        Assert.Contains("12 KiB", result.Error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Five_actions_inside_the_aggregate_bound_are_valid()
    {
        var value = new string('v', 2000);
        var action = $$"""{"type":"set_property","target":"triggering_item","key":"k","value":"{{value}}"}""";
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"property_changed","key":"status"}""",
            $"[{string.Join(',', Enumerable.Repeat(action, 5))}]"));

        Assert.True(result.IsSuccess, result.IsFailure ? result.Error.Message : string.Empty);
    }

    [Fact]
    public void A_name_over_200_characters_is_refused() =>
        Assert.True(AutomationRuleValidator.Validate(Input(
            """{"type":"schedule","freq":"daily","interval":1,"time":"09:00"}""",
            """[{"type":"notify","title":"Hi"}]""",
            name: new string('n', 201))).IsFailure);

    [Fact]
    public void A_schedule_rule_refuses_conditions()
    {
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"schedule","freq":"daily","interval":1,"time":"09:00"}""",
            """[{"type":"notify","title":"Hi"}]""",
            """[{"key":"status","op":"is_empty"}]"""));

        Assert.Equal(AutomationErrors.InvalidCode, result.Error.Code);
    }

    [Theory]
    [InlineData("""[{"type":"set_property","target":"triggering_item","key":"status","value":1}]""")]
    [InlineData("""[{"type":"create_item","parent":"triggering_item","itemType":"task","title":"x"}]""")]
    public void A_schedule_rule_has_no_triggering_item_to_act_on(string actions)
    {
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"schedule","freq":"daily","interval":1,"time":"09:00"}""", actions));

        Assert.Equal(AutomationErrors.InvalidCode, result.Error.Code);
    }

    [Fact]
    public void Creating_under_the_scope_needs_a_scope()
    {
        const string actions = """[{"type":"create_item","parent":"scope","itemType":"task","title":"x"}]""";
        const string trigger = """{"type":"schedule","freq":"daily","interval":1,"time":"09:00"}""";

        Assert.True(AutomationRuleValidator.Validate(Input(trigger, actions)).IsFailure);
        Assert.True(AutomationRuleValidator.Validate(Input(trigger, actions, scope: Scope)).IsSuccess);
    }

    [Fact]
    public void An_unavailable_action_is_reported_with_its_own_code()
    {
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"property_changed","key":"status"}""",
            """[{"type":"create_from_template","templateId":"0199a000-0000-7000-8000-0000000000c1"}]"""));

        Assert.Equal(AutomationErrors.ActionUnavailableCode, result.Error.Code);
    }

    [Fact]
    public void A_missing_trigger_or_action_list_is_refused()
    {
        var noTrigger = new AutomationRuleInput("r", true, null, null!, null, new JsonArray(new JsonObject { ["type"] = "notify", ["title"] = "x" }));
        var noActions = new AutomationRuleInput("r", true, null, new JsonObject { ["type"] = "property_changed", ["key"] = "k" }, null, null!);

        Assert.Equal(AutomationErrors.InvalidCode, AutomationRuleValidator.Validate(noTrigger).Error.Code);
        Assert.Equal(AutomationErrors.InvalidCode, AutomationRuleValidator.Validate(noActions).Error.Code);
    }

    [Fact]
    public void Every_violation_is_reported_at_once()
    {
        var result = AutomationRuleValidator.Validate(Input(
            """{"type":"schedule","freq":"daily","interval":0,"time":"09:00"}""",
            """[{"type":"notify","title":""}]"""));

        Assert.Contains("trigger", result.Error.Message, StringComparison.Ordinal);
        Assert.Contains("actions", result.Error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("item_created")]
    [InlineData("comment_added")]
    [InlineData("file_uploaded")]
    [InlineData("message_received")]
    public void An_event_trigger_may_start_a_pet_run_but_never_with_an_automatic_rename(string type)
    {
        var trigger = $$"""{"type":"{{type}}"}""";
        const string plain = """[{"type":"start_pet_run","brief":"Prepare"}]""";
        const string renaming = """[{"type":"start_pet_run","brief":"Prepare","abilities":["task.rename"],"autoRename":{"from":"A","to":"B"}}]""";

        Assert.True(AutomationRuleValidator.Validate(Input(trigger, plain, scope: Scope)).IsSuccess);
        Assert.True(AutomationRuleValidator.Validate(Input(trigger, "[{\"type\":\"notify\",\"title\":\"x\"}]")).IsSuccess);
        var refused = AutomationRuleValidator.Validate(Input(trigger, renaming, scope: Scope));
        Assert.True(refused.IsFailure);
        Assert.Contains("requires a schedule", refused.Error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(false)]
    [InlineData(true)]
    public void A_pet_routine_preserves_its_exact_titles_named_sources_and_note_text_consent(bool? includeTargetText)
    {
        var source = Guid.NewGuid();
        var action = $$"""[{"type":"start_pet_run","brief":"Prepare the next shift","sourceItemIds":["{{source:D}}"],"abilities":["task.rename"],"autoRename":{"from":" Task ","to":"Next shift"} }]""";

        var input = Input(Schedule, action, scope: Scope);
        if (includeTargetText is { } includeText)
        {
            input.Actions[0]!.AsObject()["includeTargetText"] = includeText;
        }
        var checkedRule = AutomationRuleValidator.Validate(input);

        Assert.True(checkedRule.IsSuccess);
        Assert.Equal(source, Assert.Single(AutomationRuleValidator.NamedItems(checkedRule.Value)));
        var stored = AutomationActionJson.WriteAll(checkedRule.Value.Actions).ToJsonString();
        var reread = Assert.IsType<StartPetRunAction>(Assert.Single(AutomationActionJson.ReadStored(stored)));
        Assert.Equal(new PetRoutineRename(" Task ", "Next shift"), reread.AutoRename);
        Assert.Equal(includeTargetText, reread.IncludeTargetText);
    }

    [Fact]
    public void An_unattended_routine_keeps_its_writes_domains_and_notify_flag_and_refuses_what_they_need()
    {
        const string good = """[{"type":"start_pet_run","brief":"Check","abilities":["nix.action","web.read"],"autoWrites":["records.upsert"],"webDomains":["fixture.nix.test"]},{"type":"notify","title":"New","body":"{run.summary}","onlyWhenChanged":true}]""";
        var checkedRule = AutomationRuleValidator.Validate(Input(Schedule, good, scope: Scope));
        Assert.True(checkedRule.IsSuccess);
        var reread = AutomationActionJson.ReadStored(AutomationActionJson.WriteAll(checkedRule.Value.Actions).ToJsonString());
        var pet = Assert.IsType<StartPetRunAction>(reread[0]);
        Assert.Equal(["records.upsert"], pet.AutoWrites);
        Assert.Equal(["fixture.nix.test"], pet.WebDomains);
        Assert.True(Assert.IsType<NotifyAction>(reread[1]).OnlyWhenChanged);

        // A write without nix.action, a domain without web.read, an unknown write and a host with a scheme all fail.
        foreach (var bad in new[]
        {
            """[{"type":"start_pet_run","brief":"Check","autoWrites":["records.upsert"]}]""",
            """[{"type":"start_pet_run","brief":"Check","abilities":["nix.action"],"webDomains":["fixture.nix.test"]}]""",
            """[{"type":"start_pet_run","brief":"Check","abilities":["nix.action"],"autoWrites":["records.delete"]}]""",
            """[{"type":"start_pet_run","brief":"Check","abilities":["web.read"],"webDomains":["https://fixture.nix.test"]}]""",
        })
        {
            Assert.True(AutomationRuleValidator.Validate(Input(Schedule, bad, scope: Scope)).IsFailure, bad);
        }

        // An event rule never runs unattended.
        Assert.True(AutomationRuleValidator.Validate(Input("""{"type":"item_created"}""", good, scope: Scope)).IsFailure);
    }

    [Fact]
    public void A_pet_routine_requires_a_schedule_and_a_scoped_task()
    {
        const string PetAction = """[{"type":"start_pet_run","brief":"Prepare the next shift"}]""";

        Assert.Equal(AutomationErrors.InvalidCode, AutomationRuleValidator.Validate(Input(Schedule, PetAction)).Error.Code);
    }

    [Theory]
    [InlineData("""{"type":"property_changed","key":"status"}""")]
    [InlineData("""{"type":"date_arrives","key":"due","offsetMinutes":-30}""")]
    public void An_event_pet_routine_may_be_workspace_wide_or_scoped_but_never_auto_renames(string trigger)
    {
        const string PetAction = """[{"type":"start_pet_run","brief":"Prepare"}]""";
        const string Renaming = """[{"type":"start_pet_run","brief":"Prepare","abilities":["task.rename"],"autoRename":{"from":"A","to":"B"}}]""";

        Assert.True(AutomationRuleValidator.Validate(Input(trigger, PetAction)).IsSuccess);
        Assert.True(AutomationRuleValidator.Validate(Input(trigger, PetAction, scope: Scope)).IsSuccess);
        Assert.Equal(AutomationErrors.InvalidCode, AutomationRuleValidator.Validate(Input(trigger, Renaming)).Error.Code);
    }

    [Theory]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare","workspaceScope":true}]""")]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare","includeTargetText":"false"}]""")]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare","autoRename":{"from":"Today","to":"Later"}}]""")]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare","abilities":["task.rename"],"autoRename":{"from":"Today","to":"Today"}}]""")]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare","abilities":["task.rename"],"autoRename":{"from":"Today","to":"Later","target":"somewhere else"}}]""")]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare"},{"type":"create_item","parent":"scope","itemType":"task","title":"Later"}]""")]
    [InlineData("""[{"type":"start_pet_run","brief":"Prepare"},{"type":"start_pet_run","brief":"Again"}]""")]
    [InlineData("""[{"type":"notify","title":"First"},{"type":"start_pet_run","brief":"Prepare"}]""")]
    public void A_pet_routine_rejects_more_scope_or_automatic_authority_than_was_bound(string actions) =>
        Assert.Equal(AutomationErrors.InvalidCode, AutomationRuleValidator.Validate(Input(Schedule, actions, scope: Scope)).Error.Code);

    [Theory]
    [InlineData("""{"type":"property_changed","key":"status"}""")]
    [InlineData("""{"type":"item_created"}""")]
    public void A_pet_routine_may_list_set_property_and_notify_after_the_pet_run(string trigger)
    {
        const string Actions = """
            [{"type":"start_pet_run","brief":"Prepare"},
             {"type":"set_property","target":"triggering_item","key":"status","value":"done"},
             {"type":"notify","title":"Prepared {item.title}"}]
            """;

        var checkedRule = AutomationRuleValidator.Validate(Input(trigger, Actions));

        Assert.True(checkedRule.IsSuccess, checkedRule.IsFailure ? checkedRule.Error.Message : null);
        Assert.Equal(["start_pet_run", "set_property", "notify"], checkedRule.Value.Actions.Select(action => action.TypeText));
    }
}
