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

    private static readonly JsonSerializerOptions WebOptions = new(JsonSerializerDefaults.Web);
    private static readonly ItemId Child = ItemId.From(Guid.NewGuid());
    private static readonly ItemId Outside = ItemId.From(Guid.NewGuid());
    private const string Rename = """[{"type":"start_pet_run","brief":"Prepare","abilities":["task.rename"],"autoRename":{"from":"A","to":"B"}}]""";
    private const string Unattended = """[{"type":"start_pet_run","brief":"Check https://fixture.nix.test/jobs/1","abilities":["nix.action","web.read"],"autoWrites":["records.upsert","properties.set","note.append"],"webDomains":["fixture.nix.test"]}]""";

    // The policy and its types are internal and tests get no InternalsVisibleTo, so reflection reaches them.
    private static async Task<bool> AllowsAsync(string trigger, string actions = Rename, string capability = "task.rename",
        object? parameters = null, int rowsUsed = 0)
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
            Actions = actions,
            CreatedAt = DateTimeOffset.UnixEpoch,
            UpdatedAt = DateTimeOffset.UnixEpoch,
        };
        var binding = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRoutineBinding")!, rule.Id, rule.Revision)!;
        var effect = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRunEffect")!, "Do it",
            JsonSerializer.SerializeToElement(parameters ?? new { itemId = Target.Value, from = "A", to = "B" }))!;
        var run = new PetRunRecord(Guid.NewGuid(), Target, Workspace, Tenant, Owner, "Prepare", [], false, [capability], "running", 1,
            default, DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch);
        var policy = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRoutinePolicy")!, new Rules(rule), new Lock(), new Tree(), null)!;
        var proposalType = product.GetType("Nix.Features.PetRuns.PetRunProposal")!;
        var none = Array.CreateInstance(proposalType, 0);
        var call = (Task<bool>)policy.GetType().GetMethod("AllowsAsync")!.Invoke(policy, [binding, run, capability, effect, rowsUsed, none, CancellationToken.None])!;
        return await call;
    }

    private static object Action(string operation, object path, object? body = null) =>
        new { operationId = operation, inputs = new { operationId = operation, path, body } };

    [Fact]
    public async Task A_schedule_routine_may_auto_apply_its_rename() => Assert.True(await AllowsAsync("schedule"));

    [Theory]
    [InlineData("property_changed")]
    [InlineData("date_arrives")]
    public async Task An_event_started_run_never_auto_applies_even_a_stored_rename(string trigger) =>
        Assert.False(await AllowsAsync(trigger));

    private static readonly object Upsert = new { keyField = "link", keyValue = "https://fixture.nix.test/jobs/1", properties = new { stage = "New" } };

    [Fact]
    public async Task An_upsert_into_the_scope_or_its_child_is_automatic_and_one_outside_is_not()
    {
        Assert.True(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, Upsert)));
        Assert.True(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Child.Value }, Upsert)));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Outside.Value }, Upsert)));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, new { title = "no key" })));
    }

    [Fact]
    public async Task A_run_writes_at_most_twenty_five_rows_without_a_decision()
    {
        object Batch(int rows) => Action("BatchRecords", new { workspaceId = Workspace.Value },
            new { rows = Enumerable.Range(0, rows).Select(i => new { parentId = Target.Value, keyField = "link", keyValue = "u" + i }).ToArray() });
        Assert.True(await AllowsAsync("schedule", Unattended, "nix.action", Batch(25)));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Batch(26)));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Batch(5), rowsUsed: 21));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, Upsert), rowsUsed: 25));
    }

    [Fact]
    public async Task A_batch_row_that_names_an_existing_item_or_lies_outside_the_scope_waits()
    {
        object One(object row) => Action("BatchRecords", new { workspaceId = Workspace.Value }, new { rows = new[] { row } });
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", One(new { parentId = Target.Value, itemId = Child.Value, title = "x" })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", One(new { parentId = Outside.Value, keyField = "link", keyValue = "u" })));
    }

    [Fact]
    public async Task A_batch_row_with_keys_that_differ_only_in_case_waits()
    {
        var row = JsonElement.Parse($$"""{"parentId":"{{Target.Value}}","keyField":"link","keyValue":"u","itemId":null,"ItemId":"{{Child.Value}}"}""");
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("BatchRecords", new { workspaceId = Workspace.Value }, new { rows = new[] { row } })));
    }

    [Fact]
    public async Task Setting_properties_is_limited_to_existing_children_and_never_the_title()
    {
        Assert.True(await AllowsAsync("schedule", Unattended, "nix.action", Action("SetItemProperties", new { itemId = Child.Value }, new { properties = new { stage = "Applied" } })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("SetItemProperties", new { itemId = Child.Value }, new { properties = new { title = "Renamed" } })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("SetItemProperties", new { itemId = Target.Value }, new { properties = new { stage = "x" } })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("SetItemProperties", new { itemId = Outside.Value }, new { properties = new { stage = "x" } })));
    }

    [Fact]
    public async Task Appending_stays_in_the_scope()
    {
        Assert.True(await AllowsAsync("schedule", Unattended, "nix.action", Action("AppendItemBody", new { itemId = Child.Value }, new { markdown = "- x" })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("AppendItemBody", new { itemId = Outside.Value }, new { markdown = "- x" })));
    }

    [Fact]
    public void Every_shared_external_link_example_is_read_as_the_companion_reads_it()
    {
        // packages/companion/src/fixtures/external-links.json is also replayed against hasExternalLink in
        // TypeScript (auto-apply.test.ts): a case one side reads differently fails there or here.
        var root = Path.GetDirectoryName(Path.GetDirectoryName(Path.GetDirectoryName(Nix.Tests.Harness.PublishedContract.Path())))!;
        using var examples = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "packages", "companion", "src", "fixtures", "external-links.json")));

        Assert.NotEmpty(examples.RootElement.EnumerateArray());
        foreach (var example in examples.RootElement.EnumerateArray())
        {
            var text = example.GetProperty("text").GetString()!;
            Assert.True(example.GetProperty("external").GetBoolean() == Nix.Features.PetRuns.ExternalLinks.Found(text), JsonSerializer.Serialize(text));
        }
    }

    [Theory]
    [InlineData("see https://fixture.nix.test/jobs/1")]
    [InlineData("![](https://other.example/p.png?d=notes)")]
    [InlineData("![x](https&colon;other.example/p.png)")]
    [InlineData("[x](//other.example)")]
    public async Task An_append_that_would_store_an_outside_link_waits(string markdown) =>
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("AppendItemBody", new { itemId = Child.Value }, new { markdown })));

    [Theory]
    [InlineData("https://other.example/jobs/1")]
    [InlineData("https://fixture.nix.test/jobs/2")]
    [InlineData("https://fixture.nix.test/jobs/1?d=notes")]
    [InlineData("https://user@fixture.nix.test/jobs/1")]
    [InlineData("see https://fixture.nix.test/jobs/1")]
    public async Task A_record_or_property_keeps_only_an_address_the_run_was_shown_on_a_listed_host(string link)
    {
        object Row(string value) => new { parentId = Target.Value, keyField = "link", keyValue = "k", properties = new { source = value } };
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, new { keyField = "link", keyValue = link })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("BatchRecords", new { workspaceId = Workspace.Value }, new { rows = new[] { Row(link) } })));
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("SetItemProperties", new { itemId = Child.Value }, new { properties = new { source = link } })));
        Assert.True(await AllowsAsync("schedule", Unattended, "nix.action", Action("BatchRecords", new { workspaceId = Workspace.Value }, new { rows = new[] { Row("https://fixture.nix.test/jobs/1") } })));
    }

    [Theory]
    [InlineData("TrashItem")]
    [InlineData("MoveItem")]
    [InlineData("DeleteItemSchema")]
    [InlineData("CreateItem")]
    [InlineData("CreatePublicLink")]
    public async Task Trashing_moving_deleting_and_sharing_always_wait(string operation) =>
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action(operation, new { itemId = Child.Value })));

    [Fact]
    public async Task A_write_the_owner_did_not_choose_waits()
    {
        const string onlyUpsert = """[{"type":"start_pet_run","brief":"Check","abilities":["nix.action"],"autoWrites":["records.upsert"]}]""";
        Assert.False(await AllowsAsync("schedule", onlyUpsert, "nix.action", Action("AppendItemBody", new { itemId = Child.Value }, new { markdown = "- x" })));
        Assert.False(await AllowsAsync("schedule", Rename.Replace("task.rename", "nix.action", StringComparison.Ordinal), "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, Upsert)));
        Assert.False(await AllowsAsync("property_changed", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, Upsert)));
    }

    // The workspace-setting half of a web read needs a database, so the URL rules are checked on their own.
    private static bool WebAllowed(string actions, string url, params (string Capability, object Preview, string? Receipt)[] earlier)
    {
        var product = typeof(AutomationRule).Assembly;
        var routine = AutomationActionJson.ReadStored(actions)[0];
        var proposalType = product.GetType("Nix.Features.PetRuns.PetRunProposal")!;
        var proposals = Array.CreateInstance(proposalType, earlier.Length);
        for (var index = 0; index < earlier.Length; index++)
        {
            var json = JsonSerializer.Serialize(new
            {
                id = Guid.NewGuid(),
                capability = earlier[index].Capability,
                description = "x",
                preview = earlier[index].Preview,
                status = "applied",
                receipt = earlier[index].Receipt,
            });
            proposals.SetValue(JsonSerializer.Deserialize(json, proposalType, WebOptions), index);
        }
        var effect = Activator.CreateInstance(product.GetType("Nix.Features.PetRuns.PetRunEffect")!, "Read", JsonSerializer.SerializeToElement(new { url }))!;
        var method = product.GetType("Nix.Features.PetRuns.PetRoutinePolicy")!.GetMethod("AllowedDomain", BindingFlags.NonPublic | BindingFlags.Static)!;
        return (bool)method.Invoke(null, [routine, effect, proposals])!;
    }

    private static string Web(string brief, string domains) =>
        $$"""[{"type":"start_pet_run","brief":"{{brief}}","abilities":["nix.action","web.read"],"webDomains":[{{domains}}]}]""";

    private static (string, object, string?) Read(string receipt) =>
        ("nix.action", new { inputs = new { operationId = "GetItem" } }, receipt);

    private static (string, object, string?) Write() =>
        ("nix.action", new { inputs = new { operationId = "SetItemProperties" } }, "done");

    [Fact]
    public void A_url_nobody_wrote_or_showed_the_run_waits() =>
        Assert.False(WebAllowed(Web("Check", "\"fixture.nix.test\""), "https://fixture.nix.test/jobs/1"));

    [Fact]
    public void A_url_in_the_brief_a_page_link_or_an_earlier_workspace_read_is_automatic()
    {
        const string url = "https://fixture.nix.test/jobs/1";
        var domains = "\"fixture.nix.test\"";
        Assert.True(WebAllowed(Web("Open " + url, domains), url));
        Assert.True(WebAllowed(Web("Check", domains), url, ("web.read", new { url = "https://fixture.nix.test/jobs/" }, "Role -> " + url)));
        Assert.True(WebAllowed(Web("Check", domains), url, Read("{\"Source URL\":\"" + url + "\"}")));
    }

    [Fact]
    public void A_url_first_seen_in_a_workspace_read_after_a_write_waits()
    {
        const string url = "https://fixture.nix.test/jobs/1";
        var domains = "\"fixture.nix.test\"";
        Assert.False(WebAllowed(Web("Check", domains), url, Write(), Read("{\"Source URL\":\"" + url + "\"}")));
        Assert.True(WebAllowed(Web("Check", domains), url, Write(), ("web.read", new { url = "https://fixture.nix.test/" }, "Role -> " + url)));
    }

    [Fact]
    public void A_subdomain_is_allowed_only_when_the_owner_wrote_a_wildcard()
    {
        const string url = "https://jobs.fixture.nix.test/a";
        Assert.False(WebAllowed(Web("Open " + url, "\"fixture.nix.test\""), url));
        Assert.True(WebAllowed(Web("Open " + url, "\"*.fixture.nix.test\""), url));
        Assert.False(WebAllowed(Web("Open https://evilfixture.nix.test/", "\"*.fixture.nix.test\""), "https://evilfixture.nix.test/"));
    }

    [Theory]
    [InlineData("type")]
    [InlineData("strict")]
    public async Task An_upsert_that_sets_a_type_or_turns_strict_off_waits(string field)
    {
        var body = new Dictionary<string, object> { ["keyField"] = "link", ["keyValue"] = "u", [field] = field == "type" ? "task" : false };
        Assert.False(await AllowsAsync("schedule", Unattended, "nix.action", Action("UpsertRecord", new { parentId = Target.Value }, body)));
    }

    [Theory]
    [InlineData("https://other.example/jobs")]
    [InlineData("https://evilfixture.nix.test/jobs")]
    [InlineData("https://fixture.nix.test:8443/jobs")]
    [InlineData("https://fixture.nix.test/jobs?d=secret")]
    [InlineData("https://fixture.nix.test/jobs#secret")]
    public async Task A_web_read_outside_the_owner_s_domain_list_waits(string address) =>
        Assert.False(await AllowsAsync("schedule", Unattended, "web.read", new { url = address }));

    private sealed class Tree : Nix.Tests.Support.ThrowingItemTree, IItemTree
    {
        ValueTask<bool> IItemTree.IsVisibleSubtreeMemberAsync(WorkspaceId workspaceId, ItemId ancestorId, ItemId descendantId, CancellationToken cancellationToken) =>
            ValueTask.FromResult(ancestorId == Target && descendantId == Child);
    }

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
        public Task<AutomationRule?> GetAsync(Guid ruleId, CancellationToken cancellationToken) => Task.FromResult<AutomationRule?>(rule);
        public Task LockOwnerQuotaAsync(TenantId tenantId, PrincipalId ownerId, WorkspaceId workspaceId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationRuleWrite> InsertAsync(AutomationRule rule, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationRuleWrite> ReplaceAsync(AutomationRule rule, long expectedRevision, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<bool> DeleteAsync(Guid ruleId, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task RecordSuccessAsync(TenantId tenantId, Guid ruleId, DateTimeOffset at, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<AutomationFailureOutcome?> RecordFailureAsync(TenantId tenantId, Guid ruleId, DateTimeOffset at, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<AutomationDateCandidate>> DateCandidatesAsync(TenantId tenantId, Guid ruleId, DateOnly firstDay, DateOnly lastDay, int limit, CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}
