#pragma warning disable CA1816, CA2100, CA1869, CA2002, CA1031, CA1062, CA1051, CA1002, CA1819, CA1822, CA1861, CA5394, CA1305, CA1307, CA1310, CA1812, CA1852, CA2007, CA1848, CA1849, CA1859, CA2000, CA1508, CA1802, CA1805, CA1806, CA1303, CA1304, CA1311, CA1860, IDE0059, IDE0060, CA1506, CA1502
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.Scheduling;
using Nix.Features.Messages;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Persistence.Scheduling;

namespace Nix.Integration.Tests.Stress;

/// <summary>
/// Stress scenarios 1 to 5 for automations. Opt-in: see <see cref="StressScale"/>. Each test asserts
/// exactly-once behaviour and the documented guards, and appends its numbers to the results file.
/// </summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
[Trait("Category", "Stress")]
public sealed class AutomationStressTests(NixPostgresFixture fixture) : StressBase(fixture)
{
    private const string NotifyChanged = """[{"type":"notify","title":"Changed {item.title}"}]""";
    private static readonly TimeSpan Timeout = TimeSpan.FromMinutes(25);

    // ------------------------------------------------------------------ 1. fan-out

    [Fact(Explicit = true)]
    public async Task S1_fan_out_every_rule_item_pair_runs_exactly_once()
    {
        var owners = await SeedPeopleAsync(StressScale.Pick(3, 10));
        var rulesPerOwner = StressScale.Pick(5, 40);
        var itemCount = StressScale.Pick(20, 50);
        var dispatchers = StressScale.Pick(1, 1);

        var ruleOwner = new Dictionary<Guid, Guid>();
        foreach (var owner in owners)
        {
            for (var index = 0; index < rulesPerOwner; index++)
            {
                var id = await CreateRuleAsync(owner, $"Watch {index}", """{"type":"property_changed","key":"status"}""", NotifyChanged);
                ruleOwner[id] = owner.PrincipalId.Value;
            }
        }

        var items = new List<Guid>();
        await ForEachAsync(Enumerable.Range(0, itemCount), async n =>
        {
            var id = await CreateItemAsync(Actor, $"Item {n}");
            lock (items)
            {
                items.Add(id);
            }
        });
        await ExecAsync("DELETE FROM scheduled_trigger");

        var eventTimes = new ConcurrentDictionary<Guid, DateTimeOffset>();
        var (stats, seconds) = await RunAsync(dispatchers, () => ForEachAsync(items, async item =>
        {
            await SetAsync(Actor, item, """{"status":"s1"}""");
            eventTimes[item] = DateTimeOffset.UtcNow;
        }));

        var expected = (long)ruleOwner.Count * itemCount;
        var rows = await RowsAsync("SELECT rule_id, item_id, status, count(*) FROM automation_run WHERE origin = 'property' AND depth = 0 GROUP BY 1, 2, 3");
        var covered = new HashSet<(Guid, Guid)>();
        long duplicated = 0, refused = 0, succeeded = 0;
        foreach (var row in rows)
        {
            var count = (long)row[3]!;
            if ((string)row[2]! == "succeeded")
            {
                succeeded += count;
            }
            else
            {
                refused += count;
            }

            if (row[1] is Guid item)
            {
                covered.Add(((Guid)row[0]!, item));
            }

            duplicated += count - 1;
        }

        var pairs = ruleOwner.Keys.SelectMany(rule => items.Select(item => (rule, item)));
        var dropped = pairs.Count(pair => !covered.Contains(pair));
        var notifications = await CountAsync("SELECT count(*) FROM notification WHERE kind = 'automation'");

        // Per owner: the unread count the store reports equals the rows and the runs.
        var unreadMismatch = 0;
        foreach (var owner in owners)
        {
            var work = await Fixture.Application.BeginUnitOfWorkAsync(owner, Cancellation);
            await using (work.ConfigureAwait(false))
            {
                var (unread, _) = await work.Resolve<Nix.Abstractions.INotificationStore>().SummaryAsync(owner.TenantId, owner.PrincipalId, Cancellation);
                if (unread != rulesPerOwner * itemCount)
                {
                    unreadMismatch++;
                }
            }
        }

        var result = new StressResult("S1 fan-out property_changed")
        {
            Events = itemCount,
            Expected = expected,
            Runs = succeeded,
            Notifications = notifications,
            WallSeconds = seconds,
            Refused = refused,
            Dropped = dropped,
            Duplicated = duplicated,
            EventToRunMs = await EventToRunAsync(eventTimes, "origin = 'property'"),
            RunToNotificationMs = await RunToNotificationAsync("r.origin = 'property'"),
        };
        result.Detail["rules"] = ruleOwner.Count;
        result.Detail["owners"] = owners.Count;
        result.Detail["dispatchers"] = dispatchers;
        result.Detail["dispatchErrors"] = stats.Errors;
        result.Detail["peakBacklog"] = stats.PeakBacklog;
        result.Detail["unreadMismatchOwners"] = unreadMismatch;
        result.Detail["writeRetries"] = Interlocked.Read(ref WriteRetries);
        result.Emit();

        Assert.Equal(0, dropped);
        Assert.Equal(0, duplicated);
        Assert.Equal(expected, succeeded);
        Assert.Equal(expected, notifications);
        Assert.Equal(0, unreadMismatch);
        Assert.Equal(0, await OpenTriggersAsync());
    }

    [Fact(Explicit = true)]
    public async Task S1b_the_fifty_rule_ceiling_holds_under_concurrent_creates()
    {
        var owner = (await SeedPeopleAsync(1))[0];
        var attempts = StressScale.Pick(60, 120);
        var results = new ConcurrentBag<(bool Ok, Guid Id, string? Error)>();
        var clock = Stopwatch.StartNew();
        await ForEachAsync(Enumerable.Range(0, attempts), async n =>
            results.Add(await TryCreateRuleAsync(owner, $"R{n}", """{"type":"property_changed","key":"status"}""", NotifyChanged)));
        var stored = await CountAsync($"SELECT count(*) FROM automation_rule WHERE owner_principal_id = '{owner.PrincipalId.Value}'");

        var result = new StressResult("S1b rule ceiling (50 per owner)") { Events = attempts, Expected = 50, Runs = stored, WallSeconds = clock.Elapsed.TotalSeconds };
        result.Detail["accepted"] = results.Count(r => r.Ok);
        result.Detail["refusedCodes"] = string.Join(',', results.Where(r => !r.Ok).Select(r => r.Error).Distinct());
        result.Emit();
        Assert.Equal(50, stored);
    }

    [Fact(Explicit = true)]
    public Task S1c_hourly_cap_stops_at_200_even_with_racing_dispatchers() => HourlyCapAsync(2, strict: true);

    [Fact(Explicit = true)]
    public Task S1c1_hourly_cap_is_exact_with_one_dispatcher() => HourlyCapAsync(1, strict: true);

    [Fact(Explicit = true)]
    public Task S1c4_hourly_cap_overshoot_with_four_dispatchers_is_recorded() => HourlyCapAsync(4, strict: false);

    private async Task HourlyCapAsync(int dispatchers, bool strict)
    {
        var owner = (await SeedPeopleAsync(1))[0];
        var ruleId = await CreateRuleAsync(owner, "Hot", """{"type":"property_changed","key":"hot"}""", NotifyChanged);
        var total = StressScale.Pick(230, 400);
        var items = new List<Guid>();
        await ForEachAsync(Enumerable.Range(0, total), async n =>
        {
            var id = await CreateItemAsync(Actor, $"Hot {n}");
            lock (items)
            {
                items.Add(id);
            }
        });
        await ExecAsync("DELETE FROM scheduled_trigger");

        var (stats, seconds) = await RunAsync(dispatchers, () => ForEachAsync(items, item => SetAsync(Actor, item, """{"hot":1}""")));

        var byStatus = (await RowsAsync($"SELECT status, count(*) FROM automation_run WHERE rule_id = '{ruleId}' GROUP BY 1"))
            .ToDictionary(row => (string)row[0]!, row => (long)row[1]!);
        var triggerStates = (await RowsAsync($"SELECT status, count(*) FROM scheduled_trigger WHERE rule_id = '{ruleId}' GROUP BY 1"))
            .ToDictionary(row => (string)row[0]!, row => (long)row[1]!);
        var succeeded = byStatus.GetValueOrDefault("succeeded");
        var result = new StressResult($"S1c hourly cap 200/rule ({dispatchers} dispatcher{(dispatchers == 1 ? "" : "s")})")
        {
            Events = total,
            Expected = 200,
            Runs = succeeded,
            Notifications = await CountAsync("SELECT count(*) FROM notification WHERE kind = 'automation'"),
            WallSeconds = seconds,
            Refused = total - succeeded,
            Duplicated = Math.Max(0, succeeded - 200),
        };
        result.Detail["runsByStatus"] = byStatus;
        result.Detail["triggersByStatus"] = triggerStates;
        result.Detail["dispatchErrors"] = stats.Errors;
        result.Emit();

        // The cap is documented as 200 per rolling hour; more than that is a guard overshoot.
        if (strict)
        {
            Assert.True(succeeded <= 200, $"hourly cap overshot: {succeeded} runs succeeded");
        }

        Assert.True(succeeded >= 200, $"fewer than 200 runs succeeded: {succeeded}");
        Assert.Equal(0, await OpenTriggersAsync());
    }

    [Fact(Explicit = true)]
    public async Task S1d_one_run_per_item_per_minute_guard()
    {
        var owner = (await SeedPeopleAsync(1))[0];
        var ruleId = await CreateRuleAsync(owner, "Guarded", """{"type":"property_changed","key":"g"}""", NotifyChanged);
        var items = new List<Guid>();
        await ForEachAsync(Enumerable.Range(0, StressScale.Pick(20, 100)), async n =>
        {
            var id = await CreateItemAsync(Actor, $"G {n}");
            lock (items)
            {
                items.Add(id);
            }
        });
        await ExecAsync("DELETE FROM scheduled_trigger");

        // Start late in a minute so the second edit lands in a new trigger bucket within seconds.
        while (DateTime.UtcNow.Second < 50)
        {
            await Task.Delay(500, Cancellation);
        }

        await RunAsync(1, () => ForEachAsync(items, item => SetAsync(Actor, item, """{"g":"v1"}""")));
        while (DateTime.UtcNow.Second >= 50 || DateTime.UtcNow.Second < 1)
        {
            await Task.Delay(250, Cancellation);
        }

        await Task.Delay(1500, Cancellation);
        await RunAsync(1, () => ForEachAsync(items, item => SetAsync(Actor, item, """{"g":"v2"}""")));

        var byStatus = (await RowsAsync($"SELECT status, count(*) FROM automation_run WHERE rule_id = '{ruleId}' GROUP BY 1"))
            .ToDictionary(row => (string)row[0]!, row => (long)row[1]!);
        var reasons = await RowsAsync($"SELECT detail->>'reason', count(*) FROM automation_run WHERE rule_id = '{ruleId}' AND status <> 'succeeded' GROUP BY 1");
        var result = new StressResult("S1d per-item 60 s guard")
        {
            Events = items.Count * 2,
            Expected = items.Count,
            Runs = byStatus.GetValueOrDefault("succeeded"),
            Refused = byStatus.GetValueOrDefault("throttled") + byStatus.GetValueOrDefault("skipped"),
        };
        result.Detail["runsByStatus"] = byStatus;
        result.Detail["refusalReasons"] = reasons.ToDictionary(row => (string)(row[0] ?? "null"), row => (long)row[1]!);
        result.Emit();
        Assert.Equal(items.Count, byStatus.GetValueOrDefault("succeeded"));
        Assert.Equal(items.Count, byStatus.GetValueOrDefault("throttled"));
    }

    // ------------------------------------------------------------------ 2. event triggers

    [Fact(Explicit = true)]
    public async Task S2_event_triggers_fire_exactly_once_per_event()
    {
        var ownerCount = StressScale.Pick(3, 8);
        var events = StressScale.Pick(20, 120);
        var owners = await SeedPeopleAsync(ownerCount);
        var folder = await CreateItemAsync(Actor, "Folder");

        // Fixtures first, so no rule exists while they are built.
        var notes = new List<Guid>();
        var fileChildren = new Dictionary<Guid, Guid>(); // note -> child the file version is attached to
        var messageParents = new List<Guid>();
        await ForEachAsync(Enumerable.Range(0, events), async n =>
        {
            var note = await CreateItemAsync(Actor, $"Note {n}", folder, "note");
            var child = await CreateItemAsync(Actor, $"File {n}", note);
            var parent = await CreateItemAsync(Actor, $"Thread parent {n}", folder, "note");
            lock (notes)
            {
                notes.Add(note);
                fileChildren[note] = child;
                messageParents.Add(parent);
            }
        });

        var types = new[] { "item_created", "comment_added", "file_uploaded", "message_received" };
        var ruleType = new Dictionary<Guid, (string Type, Guid Owner)>();
        var everyone = owners.Append(Actor).ToList();
        foreach (var owner in everyone)
        {
            foreach (var type in types)
            {
                ruleType[await CreateRuleAsync(owner, $"{type} wide", $$"""{"type":"{{type}}"}""", NotifyChanged)] = (type, owner.PrincipalId.Value);
                ruleType[await CreateRuleAsync(owner, $"{type} scoped", $$"""{"type":"{{type}}"}""", NotifyChanged, folder)] = (type, owner.PrincipalId.Value);
            }
        }

        await ExecAsync("DELETE FROM scheduled_trigger");
        var actorId = Actor.PrincipalId.Value;

        // 2a item_created: the creator's own rules fire too (the feed passes no actor).
        var created = new ConcurrentDictionary<Guid, DateTimeOffset>();
        var (_, secondsA) = await RunAsync(1, () => ForEachAsync(Enumerable.Range(0, events), async n =>
        {
            var id = await CreateItemAsync(Actor, $"New {n}", folder);
            created[id] = DateTimeOffset.UtcNow;
        }));
        await Report("S2a item_created", "item_created", created.Keys, ruleType, everyone.Count, 0, secondsA, created, actorId, ownersFire: true);

        // 2b comment_added: authored by the actor; the actor's own rules must not fire.
        var commentTimes = new ConcurrentDictionary<Guid, DateTimeOffset>();
        var (_, secondsB) = await RunAsync(1, () => ForEachAsync(notes, async note =>
        {
            await ExecAsync($"""
                INSERT INTO note_comment (id, tenant_id, item_id, thread_id, author_principal_id, imported_author, body, mention_ids, created_at)
                SELECT c.id, '{TestTenants.Alpha}', '{note}', c.id, '{actorId}', NULL, 'hello', ARRAY[]::uuid[], now()
                  FROM (SELECT gen_random_uuid() AS id) c;
                """);
            commentTimes[note] = DateTimeOffset.UtcNow;
        }));
        await Report("S2b comment_added", "comment_added", notes, ruleType, owners.Count, 0, secondsB, commentTimes, actorId, ownersFire: false);

        // 2c file_uploaded: triggering item is the file's parent note; the uploader's rules fire too.
        var fileTimes = new ConcurrentDictionary<Guid, DateTimeOffset>();
        var (_, secondsC) = await RunAsync(1, () => ForEachAsync(notes, async note =>
        {
            await ExecAsync($"""
                INSERT INTO file_version (file_version_id, tenant_id, workspace_id, item_id, version, object_key, file_name, media_type, byte_length, sha256, previewable, created_by, created_at, state)
                VALUES (gen_random_uuid(), '{TestTenants.Alpha}', '{TestTenants.AlphaWorkspace}', '{fileChildren[note]}', 1, 'files/stress/{fileChildren[note]}/1', 'a.pdf', 'application/pdf', 4, repeat('c', 64), false, '{actorId}', now(), 'draft');
                """);
            fileTimes[note] = DateTimeOffset.UtcNow;
        }));
        await Report("S2c file_uploaded", "file_uploaded", notes, ruleType, everyone.Count, 0, secondsC, fileTimes, actorId, ownersFire: true);

        // 2d message_received: addressed to every rule owner but the poster.
        var messageTimes = new ConcurrentDictionary<Guid, DateTimeOffset>();
        var rootByParent = new ConcurrentDictionary<Guid, Guid>();
        var addresses = owners.Select(o => new MessageAddress(o.PrincipalId.Value, "person")).ToList();
        var (_, secondsD) = await RunAsync(1, () => ForEachAsync(messageParents, async parent =>
        {
            var work = await Fixture.Application.BeginUnitOfWorkAsync(Actor, Cancellation);
            await using (work.ConfigureAwait(false))
            {
                var posted = await work.Resolve<NixDispatcher>().SendAsync<PostMessage, PostedMessage>(
                    new(Nix.Domain.Items.ItemId.From(parent), new PostMessageRequest("stress", addresses)), Cancellation);
                Assert.True(posted.IsSuccess, posted.IsSuccess ? "" : posted.Error.Message);
                await work.CommitAsync(Cancellation);
                var root = posted.Value.Message.Id.Value;
                rootByParent[parent] = root;
                messageTimes[root] = DateTimeOffset.UtcNow;
            }
        }));
        await Report("S2d message_received", "message_received", messageTimes.Keys, ruleType, owners.Count, 0, secondsD, messageTimes, actorId, ownersFire: false);
    }

    private async Task Report(string name, string type, IEnumerable<Guid> triggeringItems, Dictionary<Guid, (string Type, Guid Owner)> rules,
        int firingOwners, long unused, double seconds, ConcurrentDictionary<Guid, DateTimeOffset> times, Guid actor, bool ownersFire)
    {
        var items = triggeringItems.ToList();
        var typeRules = rules.Where(r => r.Value.Type == type).ToDictionary(r => r.Key, r => r.Value.Owner);
        var firing = typeRules.Where(r => ownersFire || r.Value != actor).Select(r => r.Key).ToList();
        var ruleList = RuleIn(typeRules.Keys);
        var rows = await RowsAsync($"SELECT rule_id, item_id, status, count(*) FROM automation_run WHERE {ruleList} AND depth = 0 GROUP BY 1, 2, 3");
        var seen = new Dictionary<(Guid, Guid), long>();
        long succeeded = 0, refused = 0;
        foreach (var row in rows)
        {
            var count = (long)row[3]!;
            if ((string)row[2]! == "succeeded")
            {
                succeeded += count;
            }
            else
            {
                refused += count;
            }

            if (row[1] is Guid item)
            {
                seen[((Guid)row[0]!, item)] = seen.GetValueOrDefault(((Guid)row[0]!, item)) + count;
            }
        }

        var expected = (long)firing.Count * items.Count;
        var dropped = firing.SelectMany(rule => items.Select(item => (rule, item))).Count(pair => !seen.ContainsKey(pair));
        var duplicated = seen.Values.Sum(count => count - 1);
        var excluded = typeRules.Where(r => !ownersFire && r.Value == actor).Select(r => r.Key).ToList();
        var excludedRuns = excluded.Count == 0 ? 0 : await CountAsync($"SELECT count(*) FROM automation_run WHERE {RuleIn(excluded)}");
        var result = new StressResult(name)
        {
            Events = items.Count,
            Expected = expected,
            Runs = succeeded,
            Notifications = await CountAsync($"SELECT count(*) FROM notification n JOIN automation_run r ON n.dedupe_key = 'automation:' || r.id::text || ':0' WHERE r.{ruleList}"),
            WallSeconds = seconds,
            Refused = refused,
            Dropped = dropped,
            Duplicated = duplicated,
            EventToRunMs = await EventToRunAsync(times, ruleList),
            RunToNotificationMs = await RunToNotificationAsync($"r.{ruleList}"),
        };
        result.Detail["rules"] = typeRules.Count;
        result.Detail["firingRules"] = firing.Count;
        result.Detail["runsOfRulesThatMustNotFire"] = excludedRuns;
        result.Emit();

        Assert.Equal(0, dropped);
        Assert.Equal(0, duplicated);
        Assert.Equal(expected, succeeded);
        Assert.Equal(0, excludedRuns);
    }

    [Fact(Explicit = true)]
    public async Task S2e_events_in_one_minute_on_one_item_coalesce_per_rule()
    {
        // Documented behaviour to measure, not to assert away: one trigger per (rule, item, minute).
        var owner = (await SeedPeopleAsync(1))[0];
        var note = await CreateItemAsync(Actor, "Busy note", null, "note");
        var rule = await CreateRuleAsync(owner, "Comments", """{"type":"comment_added"}""", NotifyChanged);
        await ExecAsync("DELETE FROM scheduled_trigger");
        var comments = StressScale.Pick(10, 50);
        for (var n = 0; n < comments; n++)
        {
            await ExecAsync($"""
                INSERT INTO note_comment (id, tenant_id, item_id, thread_id, author_principal_id, imported_author, body, mention_ids, created_at)
                SELECT c.id, '{TestTenants.Alpha}', '{note}', c.id, '{Actor.PrincipalId.Value}', NULL, 'hello', ARRAY[]::uuid[], now()
                  FROM (SELECT gen_random_uuid() AS id) c;
                """);
        }

        await DrainAsync(1, null, Timeout);
        var runs = await CountAsync($"SELECT count(*) FROM automation_run WHERE rule_id = '{rule}' AND status = 'succeeded'");
        var result = new StressResult("S2e comment coalescing") { Events = comments, Expected = comments, Runs = runs, Refused = 0 };
        result.Detail["coalescedAway"] = comments - runs;
        result.Emit();
        Assert.InRange(runs, 1, 2); // 1, or 2 if the burst straddled a minute boundary
    }

    // ------------------------------------------------------------------ 3. scheduled and date triggers

    [Fact(Explicit = true)]
    public async Task S3_schedule_and_date_triggers_fire_once_with_racing_dispatchers()
    {
        var owners = await SeedPeopleAsync(StressScale.Pick(3, 10));
        var perOwner = StressScale.Pick(5, 30);
        var stamp = DateTime.UtcNow.AddMinutes(-1);
        var scheduleTrigger = $$"""{"type":"schedule","freq":"daily","interval":1,"time":"{{stamp:HH:mm}}","timeZone":"Etc/UTC","startDate":"{{stamp.AddDays(-2):yyyy-MM-dd}}"}""";
        var scheduleRules = new List<Guid>();
        foreach (var owner in owners)
        {
            for (var n = 0; n < perOwner; n++)
            {
                scheduleRules.Add(await CreateRuleAsync(owner, $"Daily {n}", scheduleTrigger, """[{"type":"notify","title":"Daily {date}"}]"""));
            }
        }

        // Date rules: every item is due on the same instant, ten minutes ago.
        var due = DateTime.UtcNow.AddMinutes(-10);
        var dateRuleCount = StressScale.Pick(3, 20);
        var dateItems = StressScale.Pick(10, 100);
        var dateRules = new List<Guid>();
        for (var n = 0; n < dateRuleCount; n++)
        {
            dateRules.Add(await CreateRuleAsync(owners[n % owners.Count], $"Due {n}",
                $$"""{"type":"date_arrives","key":"due_date","offsetMinutes":0,"time":"{{due:HH:mm}}"}""",
                """[{"type":"notify","title":"Due {item.title}"}]"""));
        }

        await ExecAsync($"""
            INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties, lifecycle_state, created_by, last_modified_by, created_at, last_modified_at)
            SELECT gen_random_uuid(), '{TestTenants.Alpha}', '{TestTenants.AlphaWorkspace}', 'task', NULL, 300000 + n,
                   jsonb_build_object('title', 'Due ' || n, 'due_date', '{due:yyyy-MM-dd}'), 'active',
                   '{TestTenants.AlphaPrincipal}', '{TestTenants.AlphaPrincipal}', now(), now()
              FROM generate_series(1, {dateItems}) n;
            """);
        await using (var scope = Fixture.Application.CreateUnscopedScope())
        {
            using var planner = new TriggerPlanner(scope.ServiceProvider.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System);
            await planner.PlanOnceAsync(Cancellation);
        }

        var due0 = await CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'pending' AND fire_at <= now() + interval '5 seconds'");
        var clock = Stopwatch.StartNew();
        var stats = await DrainAsync(StressScale.Pick(2, 3), null, Timeout);
        var seconds = clock.Elapsed.TotalSeconds;

        var scheduleRuns = (await RowsAsync($"SELECT rule_id, status, count(*) FROM automation_run WHERE {RuleIn(scheduleRules)} GROUP BY 1, 2"));
        var perRule = scheduleRuns.GroupBy(r => (Guid)r[0]!).ToDictionary(g => g.Key, g => g.Sum(r => (long)r[2]!));
        var scheduleDropped = scheduleRules.Count(rule => !perRule.ContainsKey(rule));
        var scheduleDup = perRule.Values.Sum(count => count - 1);
        var dateRows = await RowsAsync($"SELECT rule_id, item_id, count(*) FROM automation_run WHERE {RuleIn(dateRules)} GROUP BY 1, 2");
        var dateDup = dateRows.Sum(r => (long)r[2]! - 1);
        var dateDropped = (long)dateRuleCount * dateItems - dateRows.Count;
        var attempts = await RowsAsync("SELECT attempts, count(*) FROM scheduled_trigger WHERE status = 'fired' GROUP BY 1 ORDER BY 1");

        var result = new StressResult("S3 schedule + date, racing dispatchers")
        {
            Events = scheduleRules.Count + (long)dateRuleCount * dateItems,
            Expected = scheduleRules.Count + (long)dateRuleCount * dateItems,
            Runs = scheduleRuns.Where(r => (string)r[1]! == "succeeded").Sum(r => (long)r[2]!) + dateRows.Sum(r => (long)r[2]!),
            Notifications = await CountAsync("SELECT count(*) FROM notification WHERE kind = 'automation'"),
            WallSeconds = seconds,
            Dropped = scheduleDropped + dateDropped,
            Duplicated = scheduleDup + dateDup,
            RunToNotificationMs = await RunToNotificationAsync("true"),
        };
        result.Detail["dueAtStart"] = due0;
        result.Detail["dispatchers"] = StressScale.Pick(2, 3);
        result.Detail["dispatchErrors"] = stats.Errors;
        result.Detail["firedByAttempts"] = attempts.ToDictionary(r => $"attempts={r[0]}", r => (long)r[1]!);
        result.Emit();

        Assert.Equal(0, result.Dropped);
        Assert.Equal(0, result.Duplicated);
        Assert.Equal(result.Expected, result.Notifications);
    }

    [Fact(Explicit = true)]
    public async Task S3b_a_dispatcher_killed_mid_batch_leaves_no_drop_and_no_double_fire()
    {
        var owners = await SeedPeopleAsync(StressScale.Pick(3, 10));
        var perOwner = StressScale.Pick(25, 30);
        var stamp = DateTime.UtcNow.AddMinutes(-1);
        var trigger = $$"""{"type":"schedule","freq":"daily","interval":1,"time":"{{stamp:HH:mm}}","timeZone":"Etc/UTC","startDate":"{{stamp.AddDays(-2):yyyy-MM-dd}}"}""";
        var rules = new List<Guid>();
        foreach (var owner in owners)
        {
            for (var n = 0; n < perOwner; n++)
            {
                rules.Add(await CreateRuleAsync(owner, $"Restart {n}", trigger, """[{"type":"notify","title":"Daily {date}"}]"""));
            }
        }

        await PullForwardAsync();
        var clock = Stopwatch.StartNew();

        // Replica A starts a batch and dies partway: the token cancels while a fire is in flight.
        using (var kill = new CancellationTokenSource(TimeSpan.FromSeconds(10)))
        {
            // Dies as soon as a handful have fired, wherever the timing lands.
            var watcher = Task.Run(async () =>
            {
                while (!kill.IsCancellationRequested && await CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'fired'") < 5)
                {
                    await Task.Delay(5, CancellationToken.None);
                }

                await kill.CancelAsync();
            }, CancellationToken.None);
            await using var scope = Fixture.Application.CreateUnscopedScope();
            var p = scope.ServiceProvider;
            using var doomed = new Nix.Persistence.Scheduling.ScheduleDispatcher(
                p.GetRequiredService<IScheduledTriggerLeaseStore>(), p.GetRequiredService<IRetentionStore>(),
                p.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System);
            try
            {
                await doomed.DispatchOnceAsync(kill.Token);
            }
            catch (OperationCanceledException)
            {
            }

            await watcher;
        }

        var firedBefore = await CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'fired'");
        var heldByDead = await CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'leased'");

        // Live leases are respected: a surviving replica must not take rows whose lease has not expired.
        var survivors = await DrainOnceWithoutQuiescenceAsync();
        var stillHeld = await CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'leased'");

        await ExecAsync("UPDATE scheduled_trigger SET lease_until = now() - interval '1 second' WHERE status = 'leased'");
        var stats = await DrainAsync(2, null, Timeout);
        var seconds = clock.Elapsed.TotalSeconds;

        var perRule = (await RowsAsync($"SELECT rule_id, count(*) FROM automation_run WHERE {RuleIn(rules)} GROUP BY 1")).ToDictionary(r => (Guid)r[0]!, r => (long)r[1]!);
        var dropped = rules.Count(rule => !perRule.ContainsKey(rule));
        var duplicated = perRule.Values.Sum(count => count - 1);
        var notifications = await CountAsync("SELECT count(*) FROM notification WHERE kind = 'automation'");
        var skipped = await CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'skipped' AND rule_id IS NOT NULL");

        var result = new StressResult("S3b killed dispatcher mid-batch")
        {
            Events = rules.Count,
            Expected = rules.Count,
            Runs = perRule.Values.Sum(),
            Notifications = notifications,
            WallSeconds = seconds,
            Dropped = dropped,
            Duplicated = duplicated,
        };
        result.Detail["firedBeforeDeath"] = firedBefore;
        result.Detail["leasedByDeadReplica"] = heldByDead;
        result.Detail["takenByLiveReplicaBeforeExpiry"] = Math.Max(0, heldByDead - stillHeld);
        result.Detail["survivorProcessedWhileLeasesLive"] = survivors;
        result.Detail["triggersSkipped"] = skipped;
        result.Detail["dispatchErrors"] = stats.Errors;
        result.Emit();

        Assert.True(heldByDead > 0, "the kill landed between batches: nothing was left leased, so the restart path was not exercised");
        Assert.Equal(0, dropped);
        Assert.Equal(0, duplicated);
        Assert.Equal(rules.Count, notifications);
    }

    private async Task<int> DrainOnceWithoutQuiescenceAsync()
    {
        await using var scope = Fixture.Application.CreateUnscopedScope();
        var p = scope.ServiceProvider;
        using var survivor = new Nix.Persistence.Scheduling.ScheduleDispatcher(
            p.GetRequiredService<IScheduledTriggerLeaseStore>(), p.GetRequiredService<IRetentionStore>(),
            p.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System);
        var total = 0;
        int n;
        do
        {
            n = await survivor.DispatchOnceAsync(Cancellation);
            total += n;
        }
        while (n > 0);

        return total;
    }

    // ------------------------------------------------------------------ 4. chains

    [Fact(Explicit = true)]
    public async Task S4_rule_chains_stop_at_the_documented_depth()
    {
        var owner = (await SeedPeopleAsync(1))[0];
        var itemCount = StressScale.Pick(10, 80);
        var a = await CreateRuleAsync(owner, "A", """{"type":"property_changed","key":"k1"}""",
            """[{"type":"set_property","target":"triggering_item","key":"k2","value":"from-a"}]""");
        var b = await CreateRuleAsync(owner, "B", """{"type":"property_changed","key":"k2"}""",
            """[{"type":"set_property","target":"triggering_item","key":"k1","value":"from-b"}]""");
        var folder = await CreateItemAsync(Actor, "Inbox");
        var spawn = await CreateRuleAsync(owner, "Spawn", """{"type":"item_created"}""",
            """[{"type":"create_item","parent":"scope","itemType":"task","title":"Spawned"}]""", folder);
        var items = new List<Guid>();
        await ForEachAsync(Enumerable.Range(0, itemCount), async n =>
        {
            var id = await CreateItemAsync(Actor, $"Chain {n}");
            lock (items)
            {
                items.Add(id);
            }
        });
        await ExecAsync("DELETE FROM scheduled_trigger");

        var eventTimes = new ConcurrentDictionary<Guid, DateTimeOffset>();
        var (stats, seconds) = await RunAsync(1, async () =>
        {
            await ForEachAsync(items, async item =>
            {
                await SetAsync(Actor, item, """{"k1":"human"}""");
                eventTimes[item] = DateTimeOffset.UtcNow;
            });
            await ForEachAsync(Enumerable.Range(0, itemCount), n => CreateItemAsync(Actor, $"Seed {n}", folder));
        });

        async Task<Dictionary<string, long>> ByShape(Guid rule) =>
            (await RowsAsync($"SELECT status || '|' || depth, count(*) FROM automation_run WHERE rule_id = '{rule}' GROUP BY 1")).ToDictionary(r => (string)r[0]!, r => (long)r[1]!);

        var aShape = await ByShape(a);
        var bShape = await ByShape(b);
        var spawnShape = await ByShape(spawn);
        var deepest = long.Parse(await TextAsync("SELECT coalesce(max(depth), 0)::text FROM automation_run") ?? "0", CultureInfo.InvariantCulture);
        var spawned = await CountAsync("SELECT count(*) FROM item WHERE properties ->> 'title' = 'Spawned'");
        var bad = await CountAsync($"SELECT count(*) FROM item WHERE id = ANY (ARRAY[{string.Join(',', items.Select(i => $"'{i}'::uuid"))}]) AND NOT (properties ->> 'k2' = 'from-a' AND properties ->> 'k1' = 'from-b')");

        var result = new StressResult("S4 rule chains (ping-pong + self-spawn)")
        {
            Events = itemCount * 2,
            Expected = itemCount * 4,
            Runs = aShape.GetValueOrDefault("succeeded|0") + bShape.GetValueOrDefault("succeeded|1") + spawnShape.GetValueOrDefault("succeeded|0") + spawnShape.GetValueOrDefault("succeeded|1"),
            WallSeconds = seconds,
            Refused = aShape.GetValueOrDefault("suppressed|2") + spawnShape.GetValueOrDefault("suppressed|2"),
            EventToRunMs = await EventToRunAsync(eventTimes, $"rule_id = '{a}'"),
        };
        result.Detail["ruleA"] = aShape;
        result.Detail["ruleB"] = bShape;
        result.Detail["spawn"] = spawnShape;
        result.Detail["deepestDepthRecorded"] = deepest;
        result.Detail["spawnedItems"] = spawned;
        result.Detail["itemsWithUnexpectedFinalValues"] = bad;
        result.Detail["peakBacklog"] = stats.PeakBacklog;
        result.Emit();

        Assert.Equal(itemCount, aShape.GetValueOrDefault("succeeded|0"));
        Assert.Equal(itemCount, bShape.GetValueOrDefault("succeeded|1"));
        Assert.Equal(itemCount, aShape.GetValueOrDefault("suppressed|2"));
        Assert.Equal(2, deepest);
        Assert.Equal(itemCount * 2, spawned);
        Assert.Equal(0, bad);
        Assert.Equal(0, await OpenTriggersAsync());
    }

    // ------------------------------------------------------------------ 5. failure handling

    [Fact(Explicit = true)]
    public async Task S5_five_failures_disable_the_rule_and_notify_once()
    {
        var owners = await SeedPeopleAsync(StressScale.Pick(3, 20));
        var itemCount = 12;
        var rules = new Dictionary<Guid, Guid>();
        foreach (var owner in owners)
        {
            rules[await CreateRuleAsync(owner, "Flagger", """{"type":"property_changed","key":"f"}""",
                """[{"type":"set_property","target":"triggering_item","key":"flag","value":true}]""")] = owner.PrincipalId.Value;
        }

        var items = new List<Guid>();
        await ForEachAsync(Enumerable.Range(0, itemCount), async n =>
        {
            var id = await CreateItemAsync(Actor, $"F {n}");
            lock (items)
            {
                items.Add(id);
            }
        });
        await ExecAsync($"UPDATE workspace_member SET role = 'viewer' WHERE subject_id IN ({string.Join(',', rules.Values.Select(v => $"'{v}'"))})");
        await ExecAsync("DELETE FROM scheduled_trigger");

        var (stats, seconds) = await RunAsync(2, () => ForEachAsync(items, item => SetAsync(Actor, item, """{"f":1}""")));

        var failedPerRule = (await RowsAsync($"SELECT rule_id, count(*) FROM automation_run WHERE status = 'failed' GROUP BY 1")).ToDictionary(r => (Guid)r[0]!, r => (long)r[1]!);
        var states = await RowsAsync("SELECT id, enabled, consecutive_failures, disabled_reason FROM automation_rule");
        var notices = (await RowsAsync("SELECT principal_id, count(*) FROM notification WHERE title = 'Automation turned off' GROUP BY 1")).ToDictionary(r => (Guid)r[0]!, r => (long)r[1]!);
        var notAtFive = failedPerRule.Count(f => f.Value != 5) + rules.Keys.Count(r => !failedPerRule.ContainsKey(r));
        var notDisabled = states.Count(s => (bool)s[1]!);
        var wrongNotices = rules.Values.Count(owner => notices.GetValueOrDefault(owner) != 1);
        var flagged = await CountAsync("SELECT count(*) FROM item WHERE properties ? 'flag'");
        var byStatus = (await RowsAsync("SELECT status, count(*) FROM automation_run GROUP BY 1")).ToDictionary(r => (string)r[0]!, r => (long)r[1]!);

        var result = new StressResult("S5 failures disable the rule (2 dispatchers)")
        {
            Events = (long)itemCount * rules.Count,
            Expected = 5L * rules.Count,
            Runs = failedPerRule.Values.Sum(),
            Notifications = notices.Values.Sum(),
            WallSeconds = seconds,
            Refused = byStatus.GetValueOrDefault("skipped"),
            Duplicated = failedPerRule.Values.Where(v => v > 5).Sum(v => v - 5),
        };
        result.Detail["rulesNotAtExactlyFiveFailures"] = notAtFive;
        result.Detail["rulesStillEnabled"] = notDisabled;
        result.Detail["ownersWithWrongNoticeCount"] = wrongNotices;
        result.Detail["itemsWrittenByFailedRuns"] = flagged;
        result.Detail["runsByStatus"] = byStatus;
        result.Detail["dispatchErrors"] = stats.Errors;
        result.Emit();

        Assert.Equal(0, notAtFive);
        Assert.Equal(0, notDisabled);
        Assert.Equal(0, wrongNotices);
        Assert.Equal(0, flagged);
    }
}
