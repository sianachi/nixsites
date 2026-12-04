using System.Reflection;
using System.Text.Json;
using Nix.Domain.Automations;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Abstractions.PetRuns;
using Nix.Domain.Identity;

namespace Nix.Tests.Features.PetRuns;

/// <summary>A pet job says which automation rule started it, so the Chats page can name the routine.</summary>
public sealed class PetRunRoutineLinkTests
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
    private static readonly Assembly Product = typeof(AutomationRule).Assembly;

    // Everything here is internal and tests get no InternalsVisibleTo, so reflection reaches it.
    private static object? RoutineRuleId(Guid? ruleId)
    {
        var routine = ruleId is { } id ? $"{{\"ruleId\":\"{id}\",\"revision\":3}}" : "null";
        var state = JsonSerializer.Deserialize(
            $"{{\"petId\":\"{Guid.NewGuid()}\",\"proposals\":[],\"results\":[],\"answers\":[],\"turns\":0,\"routine\":{routine}}}",
            Product.GetType("Nix.Features.PetRuns.PetRunCheckpoint")!,
            Web)!;
        var target = ItemId.From(Guid.NewGuid());
        var run = new PetRunRecord(Guid.NewGuid(), target, WorkspaceId.From(Guid.NewGuid()), TenantId.From(Guid.NewGuid()),
            PrincipalId.From(Guid.NewGuid()), "Prepare", [], false, [], "running", 1, default, DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch);
        var respond = Product.GetType("Nix.Features.PetRuns.PetRunService")!
            .GetMethod("Respond", BindingFlags.NonPublic | BindingFlags.Static)!;
        var response = respond.Invoke(null, [run, state])!;
        return response.GetType().GetProperty("RoutineRuleId")!.GetValue(response);
    }

    [Fact]
    public void A_job_a_routine_started_names_its_rule()
    {
        var rule = Guid.NewGuid();
        Assert.Equal(rule, RoutineRuleId(rule));
    }

    [Fact]
    public void A_job_started_by_hand_names_none()
    {
        Assert.Null(RoutineRuleId(null));
    }
}
