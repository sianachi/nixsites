using System.Reflection;
using System.Text.Json;
using Nix.Abstractions;
using Nix.Abstractions.Automations;
using Nix.Abstractions.PetRuns;
using Nix.Domain.Automations;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;

namespace Nix.Tests.Features.PetRuns;

public sealed class PetRoutinePolicyTests
{
    private static readonly TenantId Tenant = TenantId.From(Guid.NewGuid());
    private static readonly PrincipalId Owner = PrincipalId.From(Guid.NewGuid());
    private static readonly WorkspaceId Workspace = WorkspaceId.From(Guid.NewGuid());
    private static readonly ItemId Target = ItemId.From(Guid.NewGuid());

    // The policy and its types are internal and tests get no InternalsVisibleTo, so reflection reaches them.
    private static async Task<bool> AllowsAsync(string trigger)
    {
        var product = typeof(AutomationRule).Assembly;
        var rule = new AutomationRule
        {
            TenantId = Tenant,
            Id = Guid.NewGuid(),
            WorkspaceId = Workspace,
            OwnerPrincipalId = Owner,
            Name = "Pet",
            Enabled = true,
            ScopeItemId = Target,
            TriggerType = trigger,
            Trigger = "{}",
            Conditions = "[]",
            SchemaVersion = 1,
            Revision = 1,
            ConsecutiveFailures = 0,
            Actions = """[{"type":"start_pet_run","brief":"Prepare","abilities":["task.rename"],"autoRename":{"from":"A","to":"B"}}]""",
            CreatedAt = DateTimeOffset.UnixEpoch,
            UpdatedAt = DateTimeOffset.UnixEpoch,
        };
        var binding = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRoutineBinding")!, rule.Id, rule.Revision)!;
        var parameters = JsonSerializer.SerializeToElement(new { itemId = Target.Value, from = "A", to = "B" });
        var effect = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRunEffect")!, "Rename", parameters)!;
        var run = new PetRunRecord(Guid.NewGuid(), Target, Workspace, Tenant, Owner, "Prepare", [], false, ["task.rename"], "running", 1,
            default, DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch);
        var policy = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRoutinePolicy")!, new Rules(rule), new Lock())!;
        var call = (Task<bool>)policy.GetType().GetMethod("AllowsAsync")!.Invoke(policy, [binding, run, "task.rename", effect, CancellationToken.None])!;
        return await call;
    }

    [Fact]
    public async Task A_schedule_routine_may_auto_apply_its_rename() => Assert.True(await AllowsAsync("schedule"));

    [Theory]
    [InlineData("property_changed")]
    [InlineData("date_arrives")]
    public async Task An_event_started_run_never_auto_applies_even_a_stored_rename(string trigger) =>
        Assert.False(await AllowsAsync(trigger));

    private sealed class Lock : IStructuralLock
    {
        public ValueTask AcquireWorkspaceTopologyAsync(WorkspaceId workspaceId, CancellationToken cancellationToken) => ValueTask.CompletedTask;
        public ValueTask AcquireAsync(ItemId itemId, CancellationToken cancellationToken) => ValueTask.CompletedTask;
    }

    private sealed class Rules(AutomationRule rule) : IAutomationRuleStore
    {
        public Task<AutomationRule?> GetForUpdateAsync(Guid ruleId, CancellationToken cancellationToken) => Task.FromResult<AutomationRule?>(rule);
        public Task<IReadOnlyList<AutomationRule>> ListAsync(WorkspaceId workspaceId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<int> CountAsync(WorkspaceId workspaceId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationRule?> GetAsync(Guid ruleId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task LockOwnerQuotaAsync(TenantId tenantId, PrincipalId ownerId, WorkspaceId workspaceId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationRuleWrite> InsertAsync(AutomationRule rule, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationRuleWrite> ReplaceAsync(AutomationRule rule, long expectedRevision, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<bool> DeleteAsync(Guid ruleId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task RecordSuccessAsync(TenantId tenantId, Guid ruleId, DateTimeOffset at, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationFailureOutcome?> RecordFailureAsync(TenantId tenantId, Guid ruleId, DateTimeOffset at, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<AutomationDateCandidate>> DateCandidatesAsync(TenantId tenantId, Guid ruleId, DateOnly firstDay, DateOnly lastDay, int limit, CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}
