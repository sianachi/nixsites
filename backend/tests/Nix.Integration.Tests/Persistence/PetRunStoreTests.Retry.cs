using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.PetRuns;
using Nix.Domain.Items;
using Nix.Features.Items;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class PetRunStoreTests
{
    [Theory]
    [InlineData(true, "Nix refused your last action: An action body parameter is not part of the current API operation.")]
    [InlineData(false, "Nix could not use your last step: ")]
    public async Task A_rejected_step_is_sent_back_to_the_pet_once_and_the_run_then_completes(bool invalidAction, string expectedNote)
    {
        var (note, _) = await CreateNoteWithPetAsync();
        using var planner = new RetryPlanner(invalidAction, note.Value);
        await using var host = CreatePetHost(planner);
        var browser = await SignInAsync(host);
        var route = $"/api/v1/items/{note.Value:D}/pet-runs";
        using var started = await host.SendAsync(HttpMethod.Post, route, browser,
            new { brief = "Append a checklist item while preserving the note.", includeTargetText = false });
        started.EnsureSuccessStatusCode();
        using var initial = await SiteHttpHost.JsonAsync(started);
        route += $"/{initial.RootElement.GetProperty("id").GetGuid():D}";

        var completed = await WaitForRunAsync(host, browser, route, "completed");

        Assert.Equal(JsonValueKind.Null, completed.GetProperty("failure").ValueKind);
        Assert.Contains(expectedNote, planner.SecondRequest, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_path_with_a_wrong_key_and_no_workspace_is_repaired_from_what_the_run_knows()
    {
        var (note, _) = await CreateNoteWithPetAsync();
        using var planner = new RetryPlanner(true, note.Value, repairable: true);
        await using var host = CreatePetHost(planner);
        var browser = await SignInAsync(host);
        var route = $"/api/v1/items/{note.Value:D}/pet-runs";
        using var started = await host.SendAsync(HttpMethod.Post, route, browser,
            new { brief = "Read the note.", includeTargetText = false });
        started.EnsureSuccessStatusCode();
        using var initial = await SiteHttpHost.JsonAsync(started);
        route += $"/{initial.RootElement.GetProperty("id").GetGuid():D}";

        // The test host has no loopback to apply the read, so the run stops there; the preview already passed with the stray key dropped.
        var done = await WaitForRunAsync(host, browser, route, "review_required");

        var path = Assert.Single(done.GetProperty("proposals").EnumerateArray()).GetProperty("preview").GetProperty("inputs").GetProperty("path");
        Assert.Equal(note.Value, path.GetProperty("itemId").GetGuid());
        Assert.Single(path.EnumerateObject());
    }

    [Fact]
    public async Task A_routine_may_read_the_children_of_its_scope_item_but_another_run_may_not()
    {
        var (note, _) = await CreateNoteWithPetAsync();
        Item child;
        await using (var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            var created = await work.Resolve<NixDispatcher>().SendAsync<CreateItem, Item>(new(AlphaWorkspace, "note", "Child", note, null), Cancellation);
            Assert.True(created.IsSuccess);
            child = created.Value;
            await work.CommitAsync(Cancellation);
        }
        // The capability types are internal to Core, so they are reached by reflection.
        await using var host = CreatePetHost();
        // The capability types are internal to Core, so they are reached by reflection.
        var contract = typeof(NixDispatcher).Assembly.GetType("Nix.Features.PetRuns.IPetRunCapability")!;
        var routine = NewRun(note, JsonDocument.Parse("{}").RootElement) with { SourceItemIds = [], ScopeRootItemId = note.Value };
        var args = JsonSerializer.SerializeToElement(new
        {
            operationId = "ListItems",
            path = new { workspaceId = AlphaWorkspace.Value },
            query = new { parentId = note.Value },
        });
        var receipt = $"Core completed ListItems (200).\n{{\"items\":[{{\"id\":\"{child.Id.Value:D}\"}}]}}";

        var observed = await host.InScopeAsync(TestTenants.AlphaContext, async provider =>
        {
            var capability = provider.GetServices(contract)
                .Single(candidate => (string)contract.GetProperty("Name")!.GetValue(candidate)! == "nix.action")!;
            async Task<object?> CallAsync(string method, params object[] arguments)
            {
                var task = (Task)contract.GetMethod(method)!.Invoke(capability, arguments)!;
                await task;
                return task.GetType().GetProperty("Result")!.GetValue(task);
            }
            var preview = await CallAsync("PreviewAsync", routine, args, Cancellation);
            var effect = preview!.GetType().GetProperty("Value")!.GetValue(preview)!;
            return (
                await CallAsync("CanObserveAsync", routine, effect, receipt, Cancellation),
                await CallAsync("CanObserveAsync", routine with { ScopeRootItemId = null }, effect, receipt, Cancellation));
        });

        Assert.Equal((true, false), observed);
    }

    [Fact]
    public async Task A_routine_lists_a_source_folder_and_sees_its_children_but_may_not_read_a_child_s_body()
    {
        var (note, _) = await CreateNoteWithPetAsync();
        Item folder, child;
        await using (var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            var dispatcher = work.Resolve<NixDispatcher>();
            var made = await dispatcher.SendAsync<CreateItem, Item>(new(AlphaWorkspace, "collection", "Reading list", null, null), Cancellation);
            Assert.True(made.IsSuccess);
            folder = made.Value;
            var created = await dispatcher.SendAsync<CreateItem, Item>(new(AlphaWorkspace, "note", "Book", folder.Id, null), Cancellation);
            Assert.True(created.IsSuccess);
            child = created.Value;
            await work.CommitAsync(Cancellation);
        }
        await using var host = CreatePetHost();
        var contract = typeof(NixDispatcher).Assembly.GetType("Nix.Features.PetRuns.IPetRunCapability")!;
        var routine = NewRun(note, JsonDocument.Parse("{}").RootElement) with
        {
            SourceItemIds = [],
            ReadOnlySourceItemIds = [folder.Id.Value],
            ScopeRootItemId = note.Value,
        };
        var args = JsonSerializer.SerializeToElement(new { operationId = "ListItems", query = new { parentId = folder.Id.Value } });
        var receipt = $"Core completed ListItems (200).\n{{\"items\":[{{\"id\":\"{child.Id.Value:D}\"}}]}}";

        var observed = await host.InScopeAsync(TestTenants.AlphaContext, async provider =>
        {
            var capability = provider.GetServices(contract)
                .Single(candidate => (string)contract.GetProperty("Name")!.GetValue(candidate)! == "nix.action")!;
            async Task<object?> CallAsync(string method, params object[] arguments)
            {
                var task = (Task)contract.GetMethod(method)!.Invoke(capability, arguments)!;
                await task;
                return task.GetType().GetProperty("Result")!.GetValue(task);
            }
            var preview = await CallAsync("PreviewAsync", routine, args, Cancellation);
            var effect = preview!.GetType().GetProperty("Value")!.GetValue(preview)!;
            var body = await CallAsync("PreviewAsync", routine, JsonSerializer.SerializeToElement(new
            {
                operationId = "GetItemBody",
                path = new { itemId = child.Id.Value },
            }), Cancellation);
            return (
                await CallAsync("CanObserveAsync", routine, effect, receipt, Cancellation),
                await CallAsync("CanObserveAsync", routine with { ScopeRootItemId = null }, effect, receipt, Cancellation),
                (bool)body!.GetType().GetProperty("IsFailure")!.GetValue(body)!);
        });

        Assert.Equal((true, false, true), observed);
    }

    [Fact]
    public async Task A_routine_read_without_a_target_defaults_to_the_scope_item_and_drops_unknown_query_parameters_but_a_write_is_refused()
    {
        var (note, _) = await CreateNoteWithPetAsync();
        await using var host = CreatePetHost();
        var contract = typeof(NixDispatcher).Assembly.GetType("Nix.Features.PetRuns.IPetRunCapability")!;
        var routine = NewRun(note, JsonDocument.Parse("{}").RootElement) with { SourceItemIds = [], ScopeRootItemId = note.Value };

        var (listing, listingIgnored, write) = await host.InScopeAsync(TestTenants.AlphaContext, async provider =>
        {
            var capability = provider.GetServices(contract)
                .Single(candidate => (string)contract.GetProperty("Name")!.GetValue(candidate)! == "nix.action")!;
            async Task<object?> PreviewAsync(object args)
            {
                var task = (Task)contract.GetMethod("PreviewAsync")!.Invoke(capability, [routine, JsonSerializer.SerializeToElement(args), Cancellation])!;
                await task;
                return task.GetType().GetProperty("Result")!.GetValue(task);
            }
            static JsonElement Parameters(object? result) => (JsonElement)result!.GetType().GetProperty("Value")!.GetValue(result)!
                .GetType().GetProperty("Parameters")!.GetValue(result.GetType().GetProperty("Value")!.GetValue(result))!;
            var read = Parameters(await PreviewAsync(new { operationId = "ListItems", query = new { bogus = "x", limit = 5 } }));
            var refused = await PreviewAsync(new { operationId = "AppendItemBody", query = new { bogus = "x" }, body = new { markdown = "- x" } });
            return (read.GetProperty("inputs").GetProperty("query").Clone(), read.GetProperty("ignored").Clone(), (bool)refused!.GetType().GetProperty("IsFailure")!.GetValue(refused)!);
        });

        Assert.Equal(note.Value, listing.GetProperty("parentId").GetGuid());
        Assert.Equal(5, listing.GetProperty("limit").GetInt32());
        Assert.False(listing.TryGetProperty("bogus", out _));
        Assert.Equal(["bogus"], listingIgnored.EnumerateArray().Select(name => name.GetString()));
        Assert.True(write);
    }

    private static string Act(string operation, object path, object? body = null) =>
        JsonSerializer.Serialize(new { kind = "action", capability = "nix.action", arguments = new { operationId = operation, path, body } });

    private async Task<(JsonElement Run, List<string> Requests)> RunScriptedAsync(Func<int, Guid, string> script, string status)
    {
        var (note, _) = await CreateNoteWithPetAsync();
        using var planner = new ScriptedPlanner(turn => script(turn, note.Value));
        await using var host = CreatePetHost(planner);
        var browser = await SignInAsync(host);
        var route = $"/api/v1/items/{note.Value:D}/pet-runs";
        using var started = await host.SendAsync(HttpMethod.Post, route, browser, new { brief = "Read the note.", includeTargetText = false });
        started.EnsureSuccessStatusCode();
        using var initial = await SiteHttpHost.JsonAsync(started);
        route += $"/{initial.RootElement.GetProperty("id").GetGuid():D}";
        var run = await WaitForRunAsync(host, browser, route, status);
        return (run, [.. planner.Requests]);
    }

    [Fact]
    public async Task A_path_that_names_the_item_under_a_wrong_key_is_refused_not_filled_from_the_scope()
    {
        var (run, requests) = await RunScriptedAsync((turn, note) => turn == 1 ? Act("GetItem", new { id = note }) : """{"kind":"complete","text":"Done."}""", "completed");
        Assert.Equal(JsonValueKind.Null, run.GetProperty("failure").ValueKind);
        Assert.Contains("Nix refused your last action", requests[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_item_is_never_filled_into_a_write()
    {
        var (run, requests) = await RunScriptedAsync((turn, _) => turn == 1 ? Act("AppendItemBody", new { }, new { markdown = "- x" }) : """{"kind":"complete","text":"Done."}""", "completed");
        Assert.Equal(JsonValueKind.Null, run.GetProperty("failure").ValueKind);
        Assert.Contains("Nix refused your last action", requests[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task Refused_actions_are_sent_back_twice_and_an_unusable_step_once_then_the_run_fails()
    {
        var (_, actions) = await RunScriptedAsync((_, _) => Act("AppendItemBody", new { }, new { markdown = "- x" }), "failed");
        Assert.Equal(3, actions.Count);
        var (_, steps) = await RunScriptedAsync((_, _) => "not json", "failed");
        Assert.Equal(2, steps.Count);
    }

    private sealed class ScriptedPlanner(Func<int, string> reply) : HttpMessageHandler
    {
        internal List<string> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(await request.Content!.ReadAsStringAsync(cancellationToken));
            return PlanningResult(reply(Requests.Count));
        }
    }

    private sealed class RetryPlanner(bool invalidAction, Guid noteId, bool repairable = false) : HttpMessageHandler
    {
        private int _turns;
        internal string SecondRequest { get; private set; } = "";

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var turn = Interlocked.Increment(ref _turns);
            if (turn == 2)
            {
                SecondRequest = await request.Content!.ReadAsStringAsync(cancellationToken);
            }
            if (turn == 1)
            {
                return PlanningResult(repairable
                    ? JsonSerializer.Serialize(new { kind = "action", capability = "nix.action", arguments = new { operationId = "GetItem", path = new { itemId = noteId, id = "extra" } } })
                    : invalidAction
                        ? JsonSerializer.Serialize(new { kind = "action", capability = "nix.action", arguments = new { operationId = "AppendItemBody", path = new { itemId = noteId }, body = new { text = "invalid property" } } })
                        : "not json");
            }
            return PlanningResult("""{"kind":"complete","text":"Done."}""");
        }
    }
}
