using Nix.Domain.Automations;

namespace Nix.Tests.Domain.Automations;

public sealed class AutomationGuardsTests
{
    [Theory]
    [InlineData("schedule", true)]
    [InlineData("date_arrives", false)]
    [InlineData("property_changed", false)]
    public void Only_a_schedule_routine_may_auto_apply_a_pet_effect(string trigger, bool allowed) =>
        Assert.Equal(allowed, AutomationGuards.MayAutoApplyPetEffect(trigger));
}
