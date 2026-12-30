using System.Net;
using System.Text.Json;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Scheduling;
using Nix.Domain.Tenancy;
using Nix.Integration.Tests.Harness;
using Nix.Persistence.Sql.Statements;
using Npgsql;
using NpgsqlTypes;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresCollectionDefinition.Name)]
public sealed class CollaborationWorkflowTests(NixPostgresFixture fixture, ITestOutputHelper output) : IAsyncLifetime
{
    private SiteHttpHost _host = null!;
    private SiteScenario _scenario = null!;
    private string _owner = null!;
    private string _editor = null!;
    private string _viewer = null!;
    private string _other = null!;
    private Guid _note;
    private string Workflow => $"/api/v1/items/{_note}/collaboration";
    private string Comments => $"/api/v1/items/{_note}/comments";
    private static string Feed => $"/api/v1/workspaces/{TestTenants.AlphaWorkspace}/activity";
    private static string Access => $"/api/v1/workspaces/{TestTenants.AlphaWorkspace}/access-requests";

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        // The cross-tenant RLS fixture includes a sentinel decision on the root folder.
        // Start these tests with no existing activity in the workspace under test.
        await SqlAsync($"DELETE FROM collaboration_event WHERE tenant_id = '{TestTenants.Alpha}' AND item_id = '{M0SchemaSeed.Alpha.ItemId}' AND kind = 'decision' AND detail IS NULL");
        _scenario = await SiteScenario.CreateAsync(fixture);
        _host = SiteHttpHost.Create(fixture, new Dictionary<string, string?> { ["Nix:RateLimits:WritesPerMinute"] = "1000" });
        _owner = await _host.InteractiveTokenAsync(SiteScenario.Manager);
        _editor = await _host.InteractiveTokenAsync(SiteScenario.EditorContext);
        _viewer = await _host.InteractiveTokenAsync(SiteScenario.ViewerContext);
        _other = await _host.InteractiveTokenAsync(SiteScenario.OutsiderContext);
        _note = (await _scenario.CreateItemAsync("Proposal", ItemId.From(M0SchemaSeed.Alpha.ItemId))).Value;
        await SqlAsync($"UPDATE item SET settings = '{{\"comments\":true}}'::jsonb WHERE id='{_note}'");
    }

    public async ValueTask DisposeAsync()
    {
        await _host.DisposeAsync();
        await _scenario.DisposeAsync();
    }

    private async Task SqlAsync(string sql)
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await RawSql.ExecuteAsync(connection, null, sql);
    }

    private async Task<JsonElement> Request(string token, string path, object? body = null,
        HttpStatusCode expected = HttpStatusCode.OK)
    {
        using var response = await _host.SendAsync(body is null ? HttpMethod.Get : HttpMethod.Post, path, token, body);
        var text = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.True(expected == response.StatusCode, $"{path}: {response.StatusCode} {text}");
        if (text.Length == 0)
        {
            return default;
        }
        using var payload = JsonDocument.Parse(text);
        return payload.RootElement.Clone();
    }

    [Fact]
    [Trait("Category", "PlanEvidence")]
    public async Task A_sparse_inbox_finds_an_older_assignment_without_hydrating_every_intervening_edit()
    {
        var threadId = (await Request(_editor, Comments, new { body = "Check this" })).GetProperty("id").GetGuid();
        await Request(_editor, Workflow, new { action = "assign", threadId, targets = new[] { TestTenants.AlphaPrincipal } });
        await SqlAsync($"""
            INSERT INTO collaboration_event (tenant_id, workspace_id, item_id, actor_id, kind, head_seq)
            SELECT '{TestTenants.Alpha}', '{TestTenants.AlphaWorkspace}', '{_note}', '{SiteScenario.Editor}', 'edit', n
              FROM generate_series(1,50000) n;
            INSERT INTO collaboration_event (tenant_id, workspace_id, item_id, actor_id, kind, head_seq)
            SELECT '{TestTenants.Beta}', '{TestTenants.BetaWorkspace}', '{M0SchemaSeed.Beta.ItemId}', '{TestTenants.BetaPrincipal}', 'edit', n
              FROM generate_series(1,5000) n;
            ANALYZE collaboration_event;
            """);
        var stop = TestContext.Current.CancellationToken;
        await using var connection = await fixture.OpenApplicationConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync(stop);
        await RawSql.ExecuteAsync(connection, transaction, $"""
            SET LOCAL nix.tenant_id = '{TestTenants.Alpha}';
            SET LOCAL nix.principal_id = '{TestTenants.AlphaPrincipal}';
            """);
        static NpgsqlParameter Parameter(string name, NpgsqlDbType type, object? value) =>
            new(name, type) { Value = value ?? DBNull.Value };
        // EXPLAIN counts rows returned and rows rejected separately. A sparse
        // query may touch the old assignment and comment, never the 50,000 edits.
        static long Examined(JsonElement node)
        {
            long examined = 0;
            if (node.TryGetProperty("Relation Name", out var name) && name.GetString() == "collaboration_event")
            {
                var rows = node.GetProperty("Actual Rows").GetInt64();
                if (node.TryGetProperty("Rows Removed by Filter", out var filtered))
                {
                    rows += filtered.GetInt64();
                }
                examined = rows * node.GetProperty("Actual Loops").GetInt64();
            }
            if (node.TryGetProperty("Plans", out var plans))
            {
                examined += plans.EnumerateArray().Sum(Examined);
            }
            return examined;
        }
        foreach (var filter in new[] { "assignments", "inbox", "activity", "done", "mentions", "following", "unseen" })
        {
#pragma warning disable CA2100 // The fixed application query is compiled from trusted SQL. Its inputs are bound below.
            await using var command = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + CollaborationSql.Activity(false, filter), connection, transaction);
#pragma warning restore CA2100
            command.Parameters.AddRange(new NpgsqlParameter[] {
                Parameter("tenant_id", NpgsqlDbType.Uuid, TestTenants.Alpha), Parameter("workspace_id", NpgsqlDbType.Uuid, TestTenants.AlphaWorkspace),
                Parameter("me", NpgsqlDbType.Uuid, TestTenants.AlphaPrincipal), Parameter("pet", NpgsqlDbType.Boolean, false), Parameter("item_id", NpgsqlDbType.Uuid, null),
                Parameter("before", NpgsqlDbType.Bigint, long.MaxValue), Parameter("after", NpgsqlDbType.Bigint, null), Parameter("filter", NpgsqlDbType.Text, filter), Parameter("person", NpgsqlDbType.Uuid, null), Parameter("since", NpgsqlDbType.TimestampTz, null),
                Parameter("now", NpgsqlDbType.TimestampTz, DateTimeOffset.UtcNow), Parameter("closed_lock_ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid, Array.Empty<Guid>()),
            });
            var raw = Assert.IsType<string>(await command.ExecuteScalarAsync(stop));
            using var plan = JsonDocument.Parse(raw);
            var root = plan.RootElement[0];
            var scan = root.GetProperty("Plan");
            var blocks = scan.GetProperty("Shared Hit Blocks").GetInt64() + scan.GetProperty("Shared Read Blocks").GetInt64();
            var examined = Examined(scan);
            output.WriteLine($"{filter} {root.GetProperty("Execution Time")}ms {blocks} blocks, {examined} activity rows");
            if (filter is "assignments" or "inbox" or "mentions")
            {
                Assert.Contains("collaboration_discussion", raw, StringComparison.Ordinal);
                Assert.True(examined < 51, $"{filter} scanned {examined} events for two candidates.");
            }
            Assert.Contains("nix.tenant_id", raw, StringComparison.Ordinal);
            Assert.Equal(filter switch { "assignments" or "inbox" => 1, "activity" or "unseen" => 51, _ => 0 },
                scan.GetProperty("Actual Rows").GetInt32());
        }
        await transaction.RollbackAsync(stop);
        await Request(_owner, Workflow, new { action = "follow" });
        foreach (var filter in new[] { "inbox", "following" })
        {
            var events = (await Request(_owner, Feed + "?filter=" + filter)).GetProperty("entries").EnumerateArray().ToArray();
            Assert.Equal(50, events.Length);
            Assert.All(events, entry => Assert.Equal("edit", entry.GetProperty("kind").GetString()));
            Assert.Equal(50, events.Select(row => row.GetProperty("id").GetGuid()).Distinct().Count());
        }
    }

    [Fact]
    public async Task Assignment_snooze_restore_done_and_concurrent_task_conversion_keep_a_single_link()
    {
        var threadId = (await Request(_editor, Comments, new { body = "Verify prices", anchor = new { quote = "Rates" } })).GetProperty("id").GetGuid();
        var assignment = new { action = "assign", threadId, targets = new[] { TestTenants.AlphaPrincipal }, dueAt = DateTimeOffset.UtcNow.AddDays(3) };
        await Request(_viewer, Workflow, assignment, HttpStatusCode.Forbidden);
        await Request(_other, Workflow, assignment, HttpStatusCode.NotFound);
        await Request(_editor, Workflow, new { action = "assign", threadId, targets = new[] { SiteScenario.Outsider } }, HttpStatusCode.UnprocessableEntity);
        var eventId = (await Request(_editor, Workflow, assignment)).GetProperty("eventId").GetGuid();
        await Request(_editor, Workflow, assignment, HttpStatusCode.Conflict);
        var entry = Assert.Single((await Request(_owner, Feed + "?filter=assignments")).GetProperty("entries").EnumerateArray());
        Assert.Equal(eventId, entry.GetProperty("id").GetGuid());
        Assert.Equal(threadId, entry.GetProperty("threadId").GetGuid());
        Assert.Empty((await Request(_viewer, Feed + "?filter=inbox")).GetProperty("entries").EnumerateArray());
        await Request(_owner, Workflow, new { action = "snooze", eventId, dueAt = DateTimeOffset.UtcNow.AddHours(1) });
        Assert.Empty((await Request(_owner, Feed + "?filter=inbox")).GetProperty("entries").EnumerateArray());
        Assert.Single((await Request(_owner, Feed + "?filter=snoozed")).GetProperty("entries").EnumerateArray());
        await Request(_owner, Workflow, new { action = "restore", eventId });
        await Request(_owner, Workflow, new { action = "done", eventId });
        Assert.Single((await Request(_owner, Feed + "?filter=done")).GetProperty("entries").EnumerateArray());
        Assert.Empty((await Request(_editor, Feed + "?filter=done")).GetProperty("entries").EnumerateArray());
        var tasks = await Task.WhenAll(Enumerable.Range(0, 12).Select(_ => Request(_owner, Workflow,
            new { action = "task", threadId, assignmentId = eventId, detail = "Check final pricing" })));
        var task = Assert.Single(tasks.Select(t => t.GetProperty("taskId").GetGuid()).Distinct());
        var source = Assert.Single((await Request(_owner, Feed + $"?itemId={task}")).GetProperty("entries").EnumerateArray());
        Assert.Equal(threadId, source.GetProperty("threadId").GetGuid());
        Assert.Equal(_note, source.GetProperty("itemId").GetGuid());
        var folder = (await _scenario.CreateItemAsync("Move target", ItemId.From(M0SchemaSeed.Alpha.ItemId))).Value;
        await Request(_owner, $"/api/v1/items/{task}/move", new { parentId = folder, afterId = (Guid?)null });
        var afterMove = (await Request(_owner, Workflow)).GetProperty("threads")[0];
        Assert.Equal(task, afterMove.GetProperty("taskId").GetGuid());
        using var locked = await _host.SendAsync(HttpMethod.Put, $"/api/v1/items/{folder}/lock", _owner, new { password = "task-parent-demo" });
        Assert.True(locked.IsSuccessStatusCode);
        var afterLock = (await Request(_editor, Workflow)).GetProperty("threads")[0];
        Assert.Equal(JsonValueKind.Null, afterLock.GetProperty("taskId").ValueKind);
        Assert.DoesNotContain(task.ToString("D"), (await Request(_editor, Feed)).GetRawText(), StringComparison.Ordinal);
        await Request(_editor, Workflow, new { action = "task", threadId, assignmentId = eventId, detail = "Duplicate" }, HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task Racing_the_last_two_comment_slots_keeps_every_accepted_reply_visible()
    {
        var thread = (await Request(_owner, Comments, new { body = "Near capacity" })).GetProperty("id").GetGuid();
        await SqlAsync($"""
            INSERT INTO note_comment (id, tenant_id, item_id, thread_id, author_principal_id, body, mention_ids, created_at)
            SELECT gen_random_uuid(), '{TestTenants.Alpha}', '{_note}', '{thread}', '{TestTenants.AlphaPrincipal}', 'filler', ARRAY[]::uuid[], now()
            FROM generate_series(1,1997);
            """);
        var attempts = await Task.WhenAll(Enumerable.Range(0, 16).Select(async i =>
        {
            var body = $"Concurrent reply {i}";
            using var response = await _host.SendAsync(HttpMethod.Post, $"{Comments}/{thread}/replies", i % 2 == 0 ? _editor : _owner, new { body });
            if (response.StatusCode == HttpStatusCode.Conflict)
            {
                Assert.Equal("comments.limit", await SiteHttpHost.ProblemCodeAsync(response));
                return null;
            }
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var result = await SiteHttpHost.JsonAsync(response);
            Assert.Contains(result.RootElement.GetProperty("comments").EnumerateArray(), x => x.GetProperty("body").GetString() == body);
            return body;
        }));
        var accepted = attempts.OfType<string>().Order(StringComparer.Ordinal).ToArray();
        Assert.Equal(2, accepted.Length);
        var listed = (await Request(_viewer, Comments)).GetProperty("threads")[0].GetProperty("comments");
        Assert.Equal(2000, listed.GetArrayLength());
        var visible = listed.EnumerateArray().Select(c => c.GetProperty("body").GetString()!)
            .Where(text => text.StartsWith("Concurrent reply", StringComparison.Ordinal)).Order(StringComparer.Ordinal);
        Assert.Equal(accepted, visible);
        var activity = (await Request(_viewer, Feed)).GetProperty("entries").EnumerateArray()
            .Where(e => e.GetProperty("kind").GetString() == "reply")
            .Select(e => e.GetProperty("detail").GetString()!).Order(StringComparer.Ordinal);
        Assert.Equal(accepted, activity);
    }

    [Fact]
    public async Task Simultaneous_reassignments_have_one_winner_and_schedule_only_the_winning_notification()
    {
        var threadId = (await Request(_owner, Comments, new { body = "Pick an owner" })).GetProperty("id").GetGuid();
        var calls = Enumerable.Range(0, 24).Select(async i =>
        {
            using var response = await _host.SendAsync(HttpMethod.Post, Workflow, _owner, new
            {
                action = "assign",
                threadId,
                targets = new[] { SiteScenario.Editor },
                detail = i.ToString(System.Globalization.CultureInfo.InvariantCulture),
            });
            return response.StatusCode;
        });
        var statuses = await Task.WhenAll(calls);
        Assert.Equal(1, statuses.Count(status => status == HttpStatusCode.OK));
        Assert.Equal(23, statuses.Count(status => status == HttpStatusCode.Conflict));
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        Assert.Equal(1, await RawSql.CountAsync(connection, null,
            $"SELECT count(*) FROM scheduled_trigger WHERE source = 'note.collaboration' AND source_item_id = '{_note}' AND principal_id = '{SiteScenario.Editor}'"));
        var entry = Assert.Single((await Request(_editor, Feed + "?filter=assignments")).GetProperty("entries").EnumerateArray());
        await Request(_owner, Workflow, new { action = "assign", threadId, assignmentId = entry.GetProperty("id").GetGuid(), targets = Array.Empty<Guid>() });
        Assert.Empty((await Request(_editor, Feed + "?filter=assignments")).GetProperty("entries").EnumerateArray());
    }

    private async Task<TriggerFireStatus> DeliverReviewAsync(Guid itemId, Guid requestId)
    {
        var stop = TestContext.Current.CancellationToken;
        var work = await fixture.Application.BeginUnitOfWorkAsync(SiteScenario.EditorContext, stop);
        await using (work.ConfigureAwait(false))
        {
            var source = work.Resolve<IEnumerable<ITriggerSource>>().Single(candidate => candidate.Name == "note.collaboration");
            var outcome = await source.FireAsync(new DueTrigger(
                TenantId.From(TestTenants.Alpha), Guid.NewGuid(), WorkspaceId.From(TestTenants.AlphaWorkspace),
                PrincipalId.From(SiteScenario.Editor), TriggerKind.System, source.Name, itemId, requestId, DateTimeOffset.UtcNow,
                $"collaboration:{requestId}:review", 0), stop);
            await work.CommitAsync(stop);
            return outcome.Status;
        }
    }

    [Fact]
    public async Task Reviews_cover_collection_sheet_and_canvas_pages_and_hold_the_parent_site()
    {
        var site = (await Request(_owner, "/api/v1/sites", new { rootItemId = _note, slug = "collection-review", layout = "docs" },
            HttpStatusCode.Created)).GetProperty("id").GetGuid();
        var publish = $"/api/v1/sites/{site}/publish";
        var build = new { idempotencyKey = "collection-build", refreshPaths = false, acknowledgeDisclosure = true };
        foreach (var type in new[] { "folder", "spreadsheet", "canvas" })
        {
            var child = await _scenario.CreateItemAsync(type, ItemId.From(_note), type);
            var path = $"/api/v1/items/{child.Value}/collaboration";
            var version = (await Request(_owner, path)).GetProperty("version").GetString();
            var reviewId = (await Request(_owner, path, new { action = "review", version, targets = new[] { SiteScenario.Editor } }))
                .GetProperty("eventId").GetGuid();
            Assert.Equal(TriggerFireStatus.Fired, await DeliverReviewAsync(child.Value, reviewId));
            var pending = (await Request(_editor, Feed + "?filter=reviews")).GetProperty("entries");
            Assert.Equal(child.Value, Assert.Single(pending.EnumerateArray()).GetProperty("itemId").GetGuid());
            var blocked = await Request(_owner, publish, build, HttpStatusCode.UnprocessableEntity);
            Assert.Contains("sites.review_required", blocked.GetRawText(), StringComparison.Ordinal);
            await Request(_editor, path, new { action = "approve", version, reviewId });
            Assert.Equal(TriggerFireStatus.Skipped, await DeliverReviewAsync(child.Value, reviewId));
        }
        await Request(_owner, publish, build, HttpStatusCode.Accepted);
    }

    [Fact]
    public async Task Review_is_version_bound_and_a_stale_page_cannot_be_built()
    {
        var site = (await Request(_owner, "/api/v1/sites", new { rootItemId = _note, slug = "review-demo", layout = "docs" },
            HttpStatusCode.Created)).GetProperty("id").GetGuid();
        var publish = $"/api/v1/sites/{site}/publish";
        var build = new { idempotencyKey = "review-build", refreshPaths = false, acknowledgeDisclosure = true };
        var version = (await Request(_owner, Workflow)).GetProperty("version").GetString();
        var reviewId = (await Request(_owner, Workflow, new { action = "review", version, targets = new[] { SiteScenario.Editor } }))
            .GetProperty("eventId").GetGuid();
        var blocked = await Request(_owner, publish, build, HttpStatusCode.UnprocessableEntity);
        Assert.Contains("sites.review_required", blocked.GetRawText(), StringComparison.Ordinal);
        var approve = new { action = "approve", version, reviewId, detail = "Checked rates" };
        await Request(_owner, Workflow, approve, HttpStatusCode.Forbidden);
        await Request(_editor, Workflow, approve);
        await Request(_editor, Workflow, approve, HttpStatusCode.Conflict);
        var approved = await Request(_owner, Workflow);
        Assert.Equal("approved", approved.GetProperty("status").GetString());
        Assert.Equal("Checked rates", approved.GetProperty("review").GetProperty("reviewerNotes")[0].GetString());
        await SqlAsync($"UPDATE item SET properties = '{{\"title\":\"Changed\"}}'::jsonb WHERE id = '{_note}'");
        await Request(_owner, publish, build, HttpStatusCode.UnprocessableEntity);
        var changed = await Request(_editor, Workflow);
        Assert.Equal("stale", changed.GetProperty("status").GetString());
        await Request(_editor, Workflow, approve, HttpStatusCode.Conflict);
        version = changed.GetProperty("version").GetString();
        await Request(_editor, Workflow, new { action = "review", version, reviewId, targets = new[] { TestTenants.AlphaPrincipal } },
            HttpStatusCode.Forbidden);
        reviewId = (await Request(_owner, Workflow, new { action = "review", version, reviewId, targets = new[] { SiteScenario.Editor } }))
            .GetProperty("eventId").GetGuid();
        await Request(_editor, Workflow, new { action = "approve", version, reviewId });
        await Request(_owner, publish, build, HttpStatusCode.Accepted);
        var history = (await Request(_viewer, Feed + "?filter=decisions")).GetProperty("entries");
        Assert.Equal(2, history.GetArrayLength());
        Assert.Equal("Checked rates", history[1].GetProperty("detail").GetString());
    }

    [Fact]
    public async Task Visit_boundary_is_private_monotonic_and_cannot_clear_newer_activity()
    {
        var path = $"/api/v1/items/{_note}/open";
        var first = new { action = "decision", detail = "Use May because the venue is booked in April." };
        await Request(_owner, Workflow, first);
        var arrival = (await Request(_editor, path)).GetProperty("activity");
        Assert.Equal(1, arrival.GetProperty("count").GetInt32());
        var through = arrival.GetProperty("through").GetInt64();
        await Request(_owner, Workflow, new { action = "decision", detail = "Ship in two stages" });
        await Request(_editor, Workflow, new { action = "visit", through });
        var later = (await Request(_editor, path)).GetProperty("activity");
        Assert.Equal(1, later.GetProperty("count").GetInt32());
        Assert.Equal(0, arrival.GetProperty("after").GetInt64());
        Assert.Equal(through, later.GetProperty("after").GetInt64());
        Assert.Equal(2, (await Request(_viewer, path)).GetProperty("activity").GetProperty("count").GetInt32());
        await Request(_editor, Workflow, new { action = "visit", through = later.GetProperty("through").GetInt64() });
        await Request(_editor, Workflow, new { action = "visit", through });
        Assert.Equal(JsonValueKind.Null, (await Request(_editor, path)).GetProperty("activity").ValueKind);
        Assert.Empty((await Request(_editor, Feed + "?filter=unseen")).GetProperty("entries").EnumerateArray());
        var frozen = await Request(_editor, Feed + $"?filter=unseen&itemId={_note}&after={through}");
        Assert.Equal("Ship in two stages", Assert.Single(frozen.GetProperty("entries").EnumerateArray()).GetProperty("detail").GetString());
        await Request(_editor, Feed + "?filter=unseen&after=0", expected: HttpStatusCode.UnprocessableEntity);
    }

    [Fact]
    public async Task Requests_are_private_and_inviting_does_not_bypass_acceptance()
    {
        await Request(_other, Access, new { action = "request" }, HttpStatusCode.NoContent);
        await Request(_other, Access, new { action = "request" }, HttpStatusCode.NoContent);
        await Request(_other, Feed, expected: HttpStatusCode.NotFound);
        var requestId = Assert.Single((await Request(_owner, Feed + "?filter=inbox")).GetProperty("requests").EnumerateArray())
            .GetProperty("id").GetGuid();
        Assert.Empty((await Request(_editor, Feed + "?filter=inbox")).GetProperty("requests").EnumerateArray());
        var invitation = new { action = "invite", requestId, role = "commenter" };
        await Request(_editor, Access, invitation, HttpStatusCode.NotFound);
        await Request(_owner, Access, invitation, HttpStatusCode.NoContent);
        await Request(_owner, Access, invitation, HttpStatusCode.Conflict);
        await Request(_other, Workflow, expected: HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Disabling_comments_hides_threads_and_their_private_actions_even_with_known_ids()
    {
        var threadId = (await Request(_editor, Comments, new { body = "Check this" })).GetProperty("id").GetGuid();
        var assigned = await Request(_editor, Workflow, new { action = "assign", threadId, targets = new[] { TestTenants.AlphaPrincipal } });
        var eventId = assigned.GetProperty("eventId").GetGuid();
        await SqlAsync($"UPDATE item SET settings = '{{}}'::jsonb WHERE id='{_note}'");
        Assert.Empty((await Request(_owner, Feed)).GetProperty("entries").EnumerateArray());
        Assert.Empty((await Request(_owner, Workflow)).GetProperty("threads").EnumerateArray());
        await Request(_owner, Workflow, new { action = "done", eventId }, HttpStatusCode.NotFound);
        await Request(_owner, Workflow, new { action = "follow", threadId }, HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Concurrent_replies_are_paged_once_and_revocation_removes_every_source()
    {
        var threadId = (await Request(_owner, Comments, new { body = "Start here" })).GetProperty("id").GetGuid();
        await Request(_viewer, Workflow, new { action = "follow", threadId });
        for (var batch = 0; batch < 8; batch++)
        {
            await Task.WhenAll(Enumerable.Range(0, 8).Select(i => Request(_editor, $"{Comments}/{threadId}/replies",
                new { body = $"Reply {batch}-{i}", mentionIds = new[] { SiteScenario.Viewer } })));
        }
        var page = await Request(_viewer, Feed + "?filter=mentions");
        Assert.False(page.GetProperty("canComment").GetBoolean());
        Assert.True((await Request(_editor, Feed)).GetProperty("canComment").GetBoolean());
        Assert.Equal(50, (await Request(_viewer, Feed + "?filter=following")).GetProperty("entries").GetArrayLength());
        Assert.Equal(50, (await Request(_viewer, Feed + "?filter=inbox")).GetProperty("entries").GetArrayLength());
        var next = await Request(_viewer, Feed + "?filter=mentions&before=" + page.GetProperty("before").GetInt64());
        Assert.Equal(64, page.GetProperty("entries").EnumerateArray().Concat(next.GetProperty("entries").EnumerateArray())
            .Select(entry => entry.GetProperty("id").GetGuid()).Distinct().Count());
        Assert.Equal(50, (await Request(_owner, Feed + "?filter=replies")).GetProperty("entries").GetArrayLength());
        var latest = page.GetProperty("entries")[0].GetProperty("seq").GetInt64();
        await Request(_viewer, Workflow, new { action = "visit", through = latest });
        Assert.Empty((await Request(_viewer, Feed + "?filter=unseen")).GetProperty("entries").EnumerateArray());
        await SqlAsync($"UPDATE item SET settings = settings || '{{\"withholdFromPets\":true}}'::jsonb WHERE id = '{_note}'");
        Assert.Empty((await Request(_host.PetTurnToken(SiteScenario.ViewerContext), Feed)).GetProperty("entries").EnumerateArray());
        await SqlAsync($"DELETE FROM workspace_member WHERE workspace_id = '{TestTenants.AlphaWorkspace}' AND subject_id = '{SiteScenario.Viewer}'");
        await Request(_viewer, Feed + "?filter=following", expected: HttpStatusCode.NotFound);
        await Request(_viewer, Workflow, expected: HttpStatusCode.NotFound);
    }
}
