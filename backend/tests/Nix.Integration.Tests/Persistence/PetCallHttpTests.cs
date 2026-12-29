using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Features.Pets;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed partial class PetCallHttpTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private const string Calls = "/api/v1/me/pets/calls";
    private const string Receipts = "/internal/pets/calls/receipt";
    private const string Providers = "/api/v1/me/pets/providers";
    private const string PersonalKey = "fixture-personal-openai-key-1234";
    private const string SharedKey = "fixture-instance-calls-only-5678";
    private const string TextKey = "fixture-anthropic-text-only-9012";
    private const string Offer = "v=0\r\ns=fixture-offer\r\n";
    private const string Answer = "v=0\r\ns=fixture-answer\r\n";
    private static readonly Guid PetId = new("c4a2d1c4-3353-4f4d-9b3b-9fd217aeb9ca");
    private static readonly Guid MemberId = new("c4a2d1c4-3353-4f4d-9b3b-9fd217aeb9cb");
    private readonly PinnableTimeProvider _clock = new();
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task One_private_OpenAi_key_powers_calls_and_text_models_for_its_owner()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext, provider: "openai");
        var otherTenant = await host.InteractiveTokenAsync(TestTenants.BetaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);

        Assert.Equal("1234", (await CallAsync(host, owner, new("info"))).KeyHint);
        Assert.Null((await CallAsync(host, otherTenant, new("info"))).KeyHint);
        using (var list = await host.SendAsync(HttpMethod.Get, Providers, owner))
        {
            list.EnsureSuccessStatusCode();
            var body = await list.Content.ReadAsStringAsync(Cancellation);
            Assert.DoesNotContain("openai-live", body, StringComparison.Ordinal);
            Assert.DoesNotContain(PersonalKey, body, StringComparison.Ordinal);
            using var json = JsonDocument.Parse(body);
            var key = Assert.Single(json.RootElement.GetProperty("keys").EnumerateArray());
            Assert.Equal("openai", key.GetProperty("provider").GetString());
            Assert.Equal("1234", key.GetProperty("keyHint").GetString());
        }
        using (var list = await host.SendAsync(HttpMethod.Get, Providers, otherTenant))
        {
            list.EnsureSuccessStatusCode();
            using var json = await SiteHttpHost.JsonAsync(list);
            Assert.Empty(json.RootElement.GetProperty("keys").EnumerateArray());
        }
        using (var model = await host.SendAsync(HttpMethod.Post, Providers + "/openai/models", otherTenant, new { }))
        {
            Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(model));
        }
        using (var model = await host.SendAsync(HttpMethod.Post, Providers + "/anthropic/models", owner, new { }))
        {
            Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(model));
        }
        Assert.Empty(worker.Requests);

        using (var model = await host.SendAsync(HttpMethod.Post, Providers + "/openai/models", owner, new { }))
        {
            model.EnsureSuccessStatusCode();
            Assert.True(model.Headers.CacheControl?.NoStore);
            using var catalog = await SiteHttpHost.JsonAsync(model);
            Assert.Equal("gpt-6-luna", catalog.RootElement.GetProperty("models")[0].GetProperty("id").GetString());
        }
        var openAi = Assert.Single(worker.Requests);
        Assert.Equal("/v1/companion", openAi.Path);
        Assert.Equal("openai", openAi.Body.GetProperty("provider").GetString());
        Assert.Equal(PersonalKey, openAi.Body.GetProperty("apiKey").GetString());

        await SaveKeyAsync(host, owner, "anthropic", TextKey);
        using (var model = await host.SendAsync(HttpMethod.Post, Providers + "/anthropic/models", owner, new { }))
        {
            model.EnsureSuccessStatusCode();
        }
        var text = Assert.Single(worker.Requests, entry => entry.Body.GetProperty("provider").GetString() == "anthropic");
        Assert.Equal("/v1/companion", text.Path);
        Assert.Equal("anthropic", text.Body.GetProperty("provider").GetString());
        Assert.Equal(TextKey, text.Body.GetProperty("apiKey").GetString());

        var call = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        using var connected = await SendAsync(host, owner, new("connect", call.CallId, Offer: Offer));
        connected.EnsureSuccessStatusCode();
        var payload = await connected.Content.ReadAsStringAsync(Cancellation);
        Assert.Contains("fixture-answer", payload, StringComparison.Ordinal);
        foreach (var credential in new[] { PersonalKey, SharedKey, TextKey, SiteHttpHost.InternalSecret })
        {
            Assert.DoesNotContain(credential, payload, StringComparison.Ordinal);
        }
        var audio = Assert.Single(worker.Requests, entry => entry.Path == "/v1/pets/call");
        Assert.Equal(PersonalKey, audio.Body.GetProperty("key").GetString());
        Assert.Equal(Offer, audio.Body.GetProperty("offer").GetString());
        Assert.DoesNotContain(audio.Body.GetProperty("receiptTicket").GetString()!, payload, StringComparison.Ordinal);
        Assert.DoesNotContain(TextKey, audio.Body.GetRawText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Legacy_call_key_writes_and_deletes_use_the_same_OpenAi_credential()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext, provider: "openai");
        using (var legacy = await host.SendAsync(HttpMethod.Put, Providers + "/openai-live/key", owner, new { key = PersonalKey }))
        {
            legacy.EnsureSuccessStatusCode();
            using var json = await SiteHttpHost.JsonAsync(legacy);
            Assert.Equal("openai-live", json.RootElement.GetProperty("provider").GetString());
        }
        Assert.Equal("1234", (await CallAsync(host, owner, new("info"))).KeyHint);

        const string rotated = "fixture-rotated-openai-key-9876";
        await SaveKeyAsync(host, owner, "openai", rotated);
        using (var models = await host.SendAsync(HttpMethod.Post, Providers + "/openai/models", owner, new { }))
        {
            models.EnsureSuccessStatusCode();
        }
        Assert.Equal(rotated, Assert.Single(worker.Requests).Body.GetProperty("apiKey").GetString());
        Assert.Equal("9876", (await CallAsync(host, owner, new("info"))).KeyHint);

        using var removed = await host.SendAsync(HttpMethod.Delete, Providers + "/openai-live/key", owner);
        Assert.Equal(HttpStatusCode.NoContent, removed.StatusCode);
        using var missingModels = await host.SendAsync(HttpMethod.Post, Providers + "/openai/models", owner, new { });
        Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(missingModels));
        using var missingCall = await SendAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(missingCall));
        Assert.Null((await CallAsync(host, owner, new("info"))).KeyHint);
        Assert.Single(worker.Requests);
    }

    [Fact]
    public async Task Payer_is_explicit_and_a_missing_or_rejected_key_cannot_switch_it()
    {
        using var worker = new CallWorker { RejectConnect = true };
        await using (var sharedHost = CreateHost(worker, sharedMinutes: 1))
        {
            var owner = await ConfigureAsync(sharedHost, TestTenants.AlphaContext, provider: "openai");
            Assert.True((await CallAsync(sharedHost, owner, new("info"))).InstanceAvailable);
            using (var missing = await SendAsync(sharedHost, owner, Reserve(TestTenants.AlphaWorkspace, "personal")))
            {
                Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(missing));
            }
            using (var model = await sharedHost.SendAsync(HttpMethod.Post, Providers + "/openai/models", owner, new { }))
            {
                Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(model));
            }
            Assert.Empty(worker.Requests);
            await SaveKeyAsync(sharedHost, owner, "openai", PersonalKey);
            using (var unspecified = await SendAsync(sharedHost, owner, Reserve(TestTenants.AlphaWorkspace, "personal") with { Payer = null }))
            {
                Assert.Equal(HttpStatusCode.UnprocessableEntity, unspecified.StatusCode);
            }
            var reservation = await CallAsync(sharedHost, owner, Reserve(TestTenants.AlphaWorkspace, "instance"));
            using (var rejected = await SendAsync(sharedHost, owner, new("connect", reservation.CallId, Offer: Offer, Payer: "personal")))
            {
                Assert.False(rejected.IsSuccessStatusCode);
            }
            var attempted = Assert.Single(worker.Requests);
            Assert.Equal(SharedKey, attempted.Body.GetProperty("key").GetString());
        }

        using var disabledWorker = new CallWorker();
        await using var personalHost = CreateHost(disabledWorker, sharedMinutes: 1, sharedKeyVerified: false);
        var sameOwner = await personalHost.InteractiveTokenAsync(TestTenants.AlphaContext);
        await SaveKeyAsync(personalHost, sameOwner, "openai", PersonalKey);
        Assert.False((await CallAsync(personalHost, sameOwner, new("info"))).InstanceAvailable);
        using var noShared = await SendAsync(personalHost, sameOwner, Reserve(TestTenants.AlphaWorkspace, "instance"));
        Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(noShared));
        Assert.Empty(disabledWorker.Requests);
    }

    [Fact]
    public async Task Api_tokens_and_pet_turn_tokens_cannot_manage_calls_or_provider_keys()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker, sharedMinutes: 1);
        var pat = await host.TokenAsync(TestTenants.AlphaContext);
        var pet = host.PetTurnToken(TestTenants.AlphaContext);
        foreach (var token in new[] { pat, pet })
        {
            foreach (var command in new PetCallRequest[]
            {
                new("info"), Reserve(TestTenants.AlphaWorkspace, "instance"),
                new("history", WorkspaceId: TestTenants.AlphaWorkspace, PetId: PetId), new("end", Guid.NewGuid()),
            })
            {
                using var denied = await SendAsync(host, token, command);
                Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            }
            using var key = await host.SendAsync(HttpMethod.Put, Providers + "/openai/key", token, new { key = PersonalKey });
            Assert.Equal(HttpStatusCode.Forbidden, key.StatusCode);
        }
        Assert.Empty(worker.Requests);
        Assert.Equal(0L, await CountAsync("SELECT count(*) FROM pet_call"));
    }

    [Fact]
    public async Task Saved_history_is_owner_only_even_for_workspace_members_and_can_be_forgotten_after_revocation()
    {
        var workspace = RawSql.Literal(TestTenants.AlphaWorkspace);
        var member = RawSql.Literal(MemberId);
        using var worker = new CallWorker();
        await using var host = CreateHost(worker);
        var memberContext = await SeedWorkspaceMemberAsync();
        var owner = await ConfigureAsync(host, memberContext);
        var workspaceOwner = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        var otherTenant = await ConfigureAsync(host, TestTenants.BetaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        await SaveKeyAsync(host, otherTenant, "openai", "fixture-other-tenant-calls-only-abcd");
        Assert.Null((await CallAsync(host, workspaceOwner, new("info"))).KeyHint);
        using (var model = await host.SendAsync(HttpMethod.Post, Providers + "/openai/models", workspaceOwner, new { }))
        {
            Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(model));
        }
        using (var crossTenant = await SendAsync(host, otherTenant, Reserve(TestTenants.AlphaWorkspace, "personal")))
        {
            Assert.False(crossTenant.IsSuccessStatusCode);
        }

        var call = (await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"))).CallId;
        await CallAsync(host, owner, new("connect", call, Offer: Offer));
        var request = new PetCallRequest("save", call, Kind: "summary", Content: "Private call summary");
        var history = new PetCallRequest("history", WorkspaceId: TestTenants.AlphaWorkspace, PetId: PetId);
        using (var duringCall = await SendAsync(host, owner, request))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, duringCall.StatusCode);
        }
        await CallAsync(host, owner, new("end", call));
        Assert.Empty((await CallAsync(host, owner, history)).History!);
        await CallAsync(host, owner, request);
        var record = Assert.Single((await CallAsync(host, owner, history)).History!);
        Assert.Equal(call, record.Id);
        Assert.Equal("summary", record.Kind);
        Assert.Equal(request.Content, (await CallAsync(host, owner, new("read", call))).Content);

        Assert.Empty((await CallAsync(host, workspaceOwner, history)).History!);
        await AssertMissingAsync(host, otherTenant, history);
        foreach (var outsider in new[] { workspaceOwner, otherTenant })
        {
            await AssertMissingAsync(host, outsider, new("read", call));
            await AssertMissingAsync(host, outsider, request with { Content = "Replaced" });
            await AssertMissingAsync(host, outsider, new("forget", call));
            await AssertMissingAsync(host, outsider, new("status", call));
            await AssertMissingAsync(host, outsider, new("end", call));
        }
        Assert.Equal(request.Content, (await CallAsync(host, owner, new("read", call))).Content);
        Assert.Equal(1L, await VisibleHistoryRowsAsync(memberContext));
        Assert.Equal(0L, await VisibleHistoryRowsAsync(TestTenants.AlphaContext));
        Assert.Equal(0L, await VisibleHistoryRowsAsync(TestTenants.BetaContext));

        await ExecuteAsync($"DELETE FROM workspace_member WHERE workspace_id = {workspace} AND subject_id = {member}");
        await AssertMissingAsync(host, owner, history);
        await AssertMissingAsync(host, owner, new("read", call));
        await AssertMissingAsync(host, owner, request);
        await CallAsync(host, owner, new("forget", call));
        Assert.Equal(0L, await VisibleHistoryRowsAsync(memberContext));
        Assert.Equal(1L, await CountAsync("SELECT count(*) FROM pet_call"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_late_save_cannot_restore_a_discarded_call(bool committed)
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker, sharedMinutes: 2);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext);
        var call = (await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "instance"))).CallId;
        await CallAsync(host, owner, new("connect", call, Offer: Offer));
        await CallAsync(host, owner, new("end", call));
        var save = new PetCallRequest("save", call, Kind: "transcript", Content: "Do not retain this.");
        if (committed)
        {
            await CallAsync(host, owner, save);
        }
        await CallAsync(host, owner, new("forget", call));
        await CallAsync(host, owner, new("forget", call));
        await AssertMissingAsync(host, owner, save);
        await AssertMissingAsync(host, owner, new("read", call));
        Assert.Equal(0L, await VisibleHistoryRowsAsync(TestTenants.AlphaContext));
        Assert.Equal(1L, await CountAsync("SELECT count(*) FROM pet_call"));
    }

    [Fact]
    public async Task Concurrent_reservations_in_two_tenants_cannot_both_spend_the_last_instance_minute()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker, sharedMinutes: 1);
        var alpha = await ConfigureAsync(host, TestTenants.AlphaContext);
        var beta = await ConfigureAsync(host, TestTenants.BetaContext);
        await SaveKeyAsync(host, alpha, "openai", PersonalKey);
        await SaveKeyAsync(host, beta, "openai", PersonalKey);
        var pending = await Task.WhenAll(
            SendAsync(host, alpha, Reserve(TestTenants.AlphaWorkspace, "instance")),
            SendAsync(host, beta, Reserve(TestTenants.BetaWorkspace, "instance")));
        using var fromAlpha = pending[0];
        using var fromBeta = pending[1];
        var reserved = Assert.Single(pending, response => response.StatusCode == HttpStatusCode.OK);
        var refused = Assert.Single(pending, response => response.StatusCode == HttpStatusCode.Forbidden);
        Assert.Equal("pets.budget_exhausted", await SiteHttpHost.ProblemCodeAsync(refused));
        var winner = await ReadCallAsync(reserved);
        Assert.Equal(60, winner.Seconds);
        Assert.Empty(worker.Requests);

        var bearer = ReferenceEquals(reserved, fromAlpha) ? alpha : beta;
        await CallAsync(host, bearer, new("connect", winner.CallId, Offer: Offer));
        var repeated = await Task.WhenAll(
            CallAsync(host, bearer, new("end", winner.CallId)),
            CallAsync(host, bearer, new("end", winner.CallId)));
        Assert.All(repeated, ended => Assert.Equal("closed", ended.State));
        Assert.Equal(1L, await CountAsync("SELECT count(*) FROM pet_usage WHERE provider = 'openai-live' AND source = 'call.instance'"));
        var requests = worker.Requests.ToArray();
        await CallAsync(host, bearer, new("end", winner.CallId));
        Assert.Equal(requests, worker.Requests);
    }

    [Fact]
    public async Task Repeating_a_reservation_request_cannot_create_a_second_call_even_after_end()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var request = Reserve(TestTenants.AlphaWorkspace, "personal");
        var replies = await Task.WhenAll(SendAsync(host, owner, request), SendAsync(host, owner, request));
        using var first = replies[0];
        using var second = replies[1];
        var reservation = await ReadCallAsync(first);
        Assert.Equal(reservation.CallId, (await ReadCallAsync(second)).CallId);
        await CallAsync(host, owner, new("end", reservation.CallId));
        using var replay = await SendAsync(host, owner, request);
        Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
        Assert.Equal(1L, await CountAsync("SELECT count(*) FROM pet_call"));
        Assert.Empty(worker.Requests);
    }

    [Fact]
    public async Task A_reservation_that_never_connected_expires_and_releases_the_shared_minute()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker, sharedMinutes: 1);
        var alpha = await ConfigureAsync(host, TestTenants.AlphaContext);
        var beta = await ConfigureAsync(host, TestTenants.BetaContext);
        var hold = await CallAsync(host, alpha, Reserve(TestTenants.AlphaWorkspace, "instance"));
        await ExecuteAsync($"""
            UPDATE pet_call SET expires_at = now() - interval '1 second', lease_until = now() - interval '1 second'
            WHERE id = {RawSql.Literal(hold.CallId!.Value)}
            """);

        using var expired = await SendAsync(host, alpha, new("connect", hold.CallId, Offer: Offer));
        Assert.False(expired.IsSuccessStatusCode);
        Assert.Equal(60, (await CallAsync(host, beta, Reserve(TestTenants.BetaWorkspace, "instance"))).Seconds);
        Assert.Equal(0L, await CountAsync("SELECT count(*) FROM pet_usage WHERE provider = 'openai-live'"));
        Assert.Empty(worker.Requests);
    }

    [Fact]
    public async Task Key_rotation_fences_a_reservation_before_connect_and_closes_an_active_call()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var reserved = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        await SaveKeyAsync(host, owner, "openai", "fixture-personal-calls-rotation-r1");
        using (var stale = await SendAsync(host, owner, new("connect", reserved.CallId, Offer: Offer)))
        {
            Assert.Equal("pets.no_provider_key", await SiteHttpHost.ProblemCodeAsync(stale));
        }
        Assert.Empty(worker.Requests);
        await CallAsync(host, owner, new("end", reserved.CallId));

        var next = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        await CallAsync(host, owner, new("connect", next.CallId, Offer: Offer));
        await SaveKeyAsync(host, owner, "openai", "fixture-personal-calls-rotation-r2");
        Assert.Equal("closed", (await CallAsync(host, owner, new("status", next.CallId))).State);
        Assert.Equal(["connect", "end"], worker.Requests.Select(entry => entry.Operation));
    }

    [Fact]
    public async Task The_browser_that_reserved_a_call_owns_the_media_connection_but_the_account_can_end_it()
    {
        using var worker = new CallWorker
        {
            OnConnect = async () => Assert.Equal(1L,
                await CountAsync("SELECT count(*) FROM pet_call WHERE state = 'connecting' AND budget_usd > 0")),
        };
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext);
        var secondBrowser = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);

        var reserve = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        await AssertMissingAsync(host, secondBrowser, new("connect", reserve.CallId, Offer: Offer));
        Assert.Empty(worker.Requests);
        await CallAsync(host, owner, new("connect", reserve.CallId, Offer: Offer));
        await AssertMissingAsync(host, secondBrowser, new("status", reserve.CallId));
        Assert.Equal("closed", (await CallAsync(host, secondBrowser, new("end", reserve.CallId))).State);
    }

    [Fact]
    public async Task Reducing_a_personal_budget_mid_call_stops_work_until_another_payer_is_selected()
    {
        using var worker = new CallWorker();
        await using var host = CreateHost(worker, sharedMinutes: 1);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext, budget: 0.10m);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var call = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        await CallAsync(host, owner, new("connect", call.CallId, Offer: Offer));

        _ = await ConfigureAsync(host, TestTenants.AlphaContext, budget: 0.01m);
        Assert.Equal("closed", (await CallAsync(host, owner, new("status", call.CallId))).State);
        Assert.Equal(["connect", "end"], worker.Requests.Select(entry => entry.Operation));
        Assert.Equal(PersonalKey, worker.Requests.First().Body.GetProperty("key").GetString());
        using var retry = await SendAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        Assert.Equal("pets.budget_exhausted", await SiteHttpHost.ProblemCodeAsync(retry));
        Assert.Equal(0L, await CountAsync("SELECT count(*) FROM pet_call WHERE shared"));

        var next = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "instance"));
        await CallAsync(host, owner, new("connect", next.CallId, Offer: Offer));
        Assert.Equal(["connect", "end", "connect"], worker.Requests.Select(entry => entry.Operation));
        Assert.Equal(SharedKey, worker.Requests.Last().Body.GetProperty("key").GetString());
    }

    [Fact]
    public async Task Budget_caps_a_call_and_core_closes_it_when_its_allowance_expires()
    {
        using var worker = new CallWorker { ClosedSeconds = 60, VideoSeconds = 60 };
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext, budget: 0.03m);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var reserved = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        Assert.InRange(reserved.Seconds!.Value, 15, 59);
        await CallAsync(host, owner, new("connect", reserved.CallId, Offer: Offer));

        _clock.Pin(DateTimeOffset.UtcNow.AddSeconds(reserved.Seconds.Value + 1));
        var ended = await CallAsync(host, owner, new("status", reserved.CallId));
        Assert.Equal("closed", ended.State);
        Assert.Equal(reserved.Seconds, ended.Seconds);
        Assert.Equal(["connect", "end"], worker.Requests.Select(entry => entry.Operation));
        _clock.Unpin();

        using var denied = await SendAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        Assert.Equal("pets.budget_exhausted", await SiteHttpHost.ProblemCodeAsync(denied));
        Assert.Equal(1L, await CountAsync("SELECT count(*) FROM pet_usage WHERE provider = 'openai-live' AND source = 'call.personal' AND cost_usd > 0 AND cost_usd <= 0.03"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_disconnect_settles_once_and_unavailable_worker_retains_the_reservation(bool dropWorker)
    {
        using var worker = new CallWorker { DropAfterConnect = dropWorker, ClosedSeconds = 20 };
        await using var host = CreateHost(worker, sharedMinutes: 1);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext);
        var otherTenant = await ConfigureAsync(host, TestTenants.BetaContext);
        var reserved = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "instance"));
        await CallAsync(host, owner, new("connect", reserved.CallId, Offer: Offer));
        var disconnected = await CallAsync(host, owner, new("status", reserved.CallId));
        Assert.Equal(dropWorker ? "unconfirmed" : "closed", disconnected.State);
        Assert.Equal(dropWorker ? 60 : 20, disconnected.Seconds);
        Assert.Equal(disconnected.State, (await CallAsync(host, owner, new("end", reserved.CallId))).State);
        Assert.Equal(dropWorker ? 0L : 1L, await CountAsync("SELECT count(*) FROM pet_usage WHERE provider = 'openai-live' AND cost_usd > 0"));

        using var another = await SendAsync(host, otherTenant, Reserve(TestTenants.BetaWorkspace, "instance"));
        if (dropWorker)
        {
            Assert.Equal(HttpStatusCode.Forbidden, another.StatusCode);
            Assert.Equal("pets.budget_exhausted", await SiteHttpHost.ProblemCodeAsync(another));
        }
        else
        {
            Assert.Equal(40, (await ReadCallAsync(another)).Seconds);
        }
    }

    [Fact]
    public async Task A_missing_worker_cannot_free_a_personal_call_budget_for_another_call()
    {
        using var worker = new CallWorker { DropAfterConnect = true };
        await using var host = CreateHost(worker);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext, budget: 0.03m);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var reserve = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        await CallAsync(host, owner, new("connect", reserve.CallId, Offer: Offer));
        Assert.Equal("unconfirmed", (await CallAsync(host, owner, new("status", reserve.CallId))).State);
        using var retry = await SendAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"));
        Assert.Equal(HttpStatusCode.Forbidden, retry.StatusCode);
        Assert.Equal("pets.budget_exhausted", await SiteHttpHost.ProblemCodeAsync(retry));
    }

    [Fact]
    public async Task A_delayed_worker_receipt_needs_both_proofs_and_reconciles_the_held_usage_once()
    {
        using var worker = new CallWorker { DropAfterConnect = true };
        await using var host = CreateHost(worker, sharedMinutes: 1);
        var owner = await ConfigureAsync(host, TestTenants.AlphaContext, budget: 0.03m);
        var other = await ConfigureAsync(host, TestTenants.BetaContext);
        await SaveKeyAsync(host, owner, "openai", PersonalKey);
        var reserved = await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "instance"));
        await CallAsync(host, owner, new("connect", reserved.CallId, Offer: Offer));
        var ticket = Assert.Single(worker.Requests).Body.GetProperty("receiptTicket").GetString();
        Assert.False(string.IsNullOrEmpty(ticket));
        Assert.Equal("unconfirmed", (await CallAsync(host, owner, new("status", reserved.CallId))).State);

        var receipt = new
        {
            state = "closed",
            seconds = 30,
            video = 5,
            activeSeconds = 24,
            pausedSeconds = 6,
            input = 100,
            output = 20,
            cachedInput = 5,
            cacheWrite = 0,
            delegatedCostUsd = 0.00002m,
        };
        Assert.Equal(HttpStatusCode.NotFound, await PostReceiptAsync(host, ticket, receipt, sendSecret: false));
        Assert.Equal(HttpStatusCode.Unauthorized, await PostReceiptAsync(host, "invalid-ticket", receipt));
        object[] malformed =
        [
            new { state = "closed" },
            new { state = "closed", seconds = "30" },
            new { state = "closed", seconds = -1 },
            new { state = "closed", seconds = 7201 },
            receipt with { video = 31 },
            receipt with { activeSeconds = 25 },
            receipt with { cacheWrite = 96 },
            receipt with { delegatedCostUsd = -0.01m },
        ];
        foreach (var invalid in malformed)
        {
            Assert.Equal(HttpStatusCode.BadRequest, await PostReceiptAsync(host, ticket, invalid));
        }
        Assert.Equal(0L, await CountAsync("SELECT count(*) FROM pet_usage WHERE provider = 'openai-live'"));

        var accepted = await Task.WhenAll(PostReceiptAsync(host, ticket, receipt), PostReceiptAsync(host, ticket, receipt));
        Assert.All(accepted, status => Assert.Equal(HttpStatusCode.NoContent, status));
        Assert.Equal(1L, await CountAsync("""
            SELECT count(*) FROM pet_usage WHERE provider = 'openai-live' AND source = 'call.instance'
              AND duration_ms = 30000 AND input_tokens = 95 AND cache_read_tokens = 5 AND output_tokens = 20
              AND cost_usd = 0.023687
            """));
        Assert.Equal("closed", (await CallAsync(host, owner, new("status", reserved.CallId))).State);
        Assert.Equal(30, (await CallAsync(host, other, Reserve(TestTenants.BetaWorkspace, "instance"))).Seconds);
        Assert.InRange((await CallAsync(host, owner, Reserve(TestTenants.AlphaWorkspace, "personal"))).Seconds!.Value, 15, 59);
    }

    private SiteHttpHost CreateHost(CallWorker worker, int sharedMinutes = 0, bool sharedKeyVerified = true) => SiteHttpHost.Create(fixture,
        new Dictionary<string, string?>
        {
            ["Nix:Pets:WorkerUrl"] = "https://fixture-companion.test/",
            ["Nix:Pets:Calls:Enabled"] = "true",
            ["Nix:Pets:Calls:AllowShared"] = sharedMinutes > 0 ? "true" : "false",
            ["Nix:Pets:Calls:SharedKeyVerified"] = sharedKeyVerified ? "true" : "false",
            ["Nix:Pets:Calls:OpenAiKey"] = SharedKey,
            ["Nix:Pets:Calls:InstanceMinutes"] = sharedMinutes.ToString(CultureInfo.InvariantCulture),
            ["Nix:Pets:Calls:UserMinutes"] = "1",
            ["Nix:Workers:Families:0"] = "notify",
        },
        services =>
        {
            services.AddSingleton<TimeProvider>(_clock);
            services.AddSingleton<IDataProtectionProvider, EphemeralDataProtectionProvider>();
            services.AddHttpClient<PetWorkerClient>().ConfigurePrimaryHttpMessageHandler(() => worker);
        });

    private static async Task<string> ConfigureAsync(SiteHttpHost host, NixSessionContext identity, decimal? budget = null,
        string provider = "anthropic")
    {
        var bearer = await host.InteractiveTokenAsync(identity);
        using var current = await host.SendAsync(HttpMethod.Get, "/api/v1/me/pets/settings", bearer);
        current.EnsureSuccessStatusCode();
        using var body = await SiteHttpHost.JsonAsync(current);
        using var saved = await host.SendAsync(HttpMethod.Put, "/api/v1/me/pets/settings", bearer,
            new SavePetSettingsRequest(body.RootElement.GetProperty("revision").GetInt64(),
                new PetSettings(true, PetId, [new(PetId, "Fixture", "owl", "", Provider: provider)], MonthlyBudgetUsd: budget)));
        saved.EnsureSuccessStatusCode();
        return bearer;
    }

    private static async Task SaveKeyAsync(SiteHttpHost host, string bearer, string provider, string key)
    {
        using var response = await host.SendAsync(HttpMethod.Put, $"{Providers}/{provider}/key", bearer, new { key });
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadAsStringAsync(Cancellation);
        Assert.DoesNotContain(key, body, StringComparison.Ordinal);
    }

    private static PetCallRequest Reserve(Guid workspace, string payer) =>
        new("reserve", RequestId: Guid.NewGuid(), WorkspaceId: workspace, PetId: PetId, Payer: payer, Minutes: 1);

    private static Task<HttpResponseMessage> SendAsync(SiteHttpHost host, string bearer, PetCallRequest command) =>
        host.SendAsync(HttpMethod.Post, Calls, bearer, command);

    private static async Task<HttpStatusCode> PostReceiptAsync(SiteHttpHost host, string? ticket, object receipt, bool sendSecret = true)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, Receipts) { Content = JsonContent.Create(new { ticket, receipt }) };
        if (sendSecret)
        {
            request.Headers.Add(InternalBoundaryMiddleware.SecretHeaderName, SiteHttpHost.InternalSecret);
        }
        using var response = await host.Client.SendAsync(request, Cancellation);
        return response.StatusCode;
    }

    private static async Task<PetCallResponse> CallAsync(SiteHttpHost host, string bearer, PetCallRequest command)
    {
        using var response = await SendAsync(host, bearer, command);
        return await ReadCallAsync(response);
    }

    private static async Task<PetCallResponse> ReadCallAsync(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync(Cancellation));
        Assert.True(response.Headers.CacheControl?.NoStore);
        return (await response.Content.ReadFromJsonAsync<PetCallResponse>(Cancellation))!;
    }

    private static async Task AssertMissingAsync(SiteHttpHost host, string bearer, PetCallRequest command)
    {
        using var response = await SendAsync(host, bearer, command);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("pets.not_found", await SiteHttpHost.ProblemCodeAsync(response));
    }

    private async Task<long> CountAsync(string sql)
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        return await RawSql.CountAsync(connection, null, sql);
    }

    private async Task ExecuteAsync(string sql)
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await RawSql.ExecuteAsync(connection, null, sql);
    }

    private async Task<NixSessionContext> SeedWorkspaceMemberAsync()
    {
        var tenant = RawSql.Literal(TestTenants.Alpha);
        var workspace = RawSql.Literal(TestTenants.AlphaWorkspace);
        var member = RawSql.Literal(MemberId);
        await ExecuteAsync($"""
            INSERT INTO principal (tenant_id, principal_id, external_subject, kind, display_name, email, status)
            VALUES ({tenant}, {member}, 'call-member', 'user', 'Call member', 'call-member@example.test', 'active');
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({workspace}, 'principal', {member}, {tenant}, 'editor', {RawSql.Literal(TestTenants.AlphaPrincipal)}, now());
            """);
        return TestTenants.ContextFor(TestTenants.Alpha, TestTenants.AlphaWorkspace, MemberId);
    }

    private async Task<long> VisibleHistoryRowsAsync(NixSessionContext identity)
    {
        await using var connection = await fixture.OpenApplicationConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync(Cancellation);
        await RawSql.ExecuteAsync(connection, transaction, $"""
            SET LOCAL nix.tenant_id = '{identity.TenantId.Value:D}';
            SET LOCAL nix.principal_id = '{identity.PrincipalId.Value:D}';
            """);
        return await RawSql.CountAsync(connection, transaction, "SELECT count(*) FROM pet_call WHERE history IS NOT NULL");
    }

    private sealed record WorkerRequest(string Path, string Operation, JsonElement Body);

    private sealed class CallWorker : HttpMessageHandler
    {
        private readonly ConcurrentDictionary<Guid, int> _limit = new();
        internal ConcurrentQueue<WorkerRequest> Requests { get; } = new();
        internal bool RejectConnect { get; init; }
        internal bool DropAfterConnect { get; init; }
        internal int ClosedSeconds { get; init; } = 30;
        internal int VideoSeconds { get; init; }
        internal Func<Task>? OnConnect { get; init; }
        internal Func<WorkerRequest, HttpResponseMessage?>? RespondToTool { get; init; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri!;
            Assert.Equal("fixture-companion.test", uri.Host);
            Assert.Equal(SiteHttpHost.InternalSecret, Assert.Single(request.Headers.GetValues(InternalBoundaryMiddleware.SecretHeaderName)));
            using var document = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken));
            var body = document.RootElement.Clone();
            var operation = body.GetProperty("operation").GetString()!;
            var call = new WorkerRequest(uri.AbsolutePath, operation, body);
            Requests.Enqueue(call);
            if (uri.AbsolutePath == "/v1/companion")
            {
                Assert.Equal("models", operation);
                return Reply(new PetConnectionResponse(body.GetProperty("provider").GetString()!, "connected", "", false,
                    Models: [new("gpt-6-luna", "Fixture model", true)]));
            }
            Assert.Equal("/v1/pets/call", uri.AbsolutePath);
            var id = body.GetProperty("id").GetGuid();
            if (operation == "connect")
            {
                if (OnConnect is { } check)
                {
                    await check();
                }
                _limit[id] = body.GetProperty("seconds").GetInt32();
                return RejectConnect ? Reply(new { state = "rejected" }) : Reply(new { state = "active", answer = Answer });
            }
            if (RespondToTool?.Invoke(call) is { } reply)
            {
                return reply;
            }
            Assert.True(operation is "end" or "status" or "reconcile", $"Unexpected call operation '{operation}'.");
            var seconds = Math.Min(ClosedSeconds, _limit[id]);
            return DropAfterConnect ? new(HttpStatusCode.ServiceUnavailable)
                : Reply(new { state = "closed", seconds, video = Math.Min(VideoSeconds, seconds), input = 123, output = 45 });
        }

        private static HttpResponseMessage Reply(object value) => new(HttpStatusCode.OK) { Content = JsonContent.Create(value) };
    }
}
