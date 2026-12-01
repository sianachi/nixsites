#pragma warning disable CA1816, CA2100, CA1869, CA2002, CA1031, CA1062, CA1051, CA1002, CA1819, CA1822, CA1861, CA5394, CA1305, CA1307, CA1310, CA1812, CA1852, CA2007, CA1848, CA1849, CA1859, CA2000, CA1508, CA1802, CA1805, CA1806, CA1303, CA1304, CA1311, CA1860, IDE0059, IDE0060, CA1506, CA1502
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Notifications;
using Nix.Features.Notifications;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Workers;
using Nix.Workers.Push;

namespace Nix.Integration.Tests.Stress;

/// <summary>Stress scenario 6: notifications, with and without automations. Opt-in; see <see cref="StressScale"/>.</summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
[Trait("Category", "Stress")]
public sealed class NotificationStressTests(NixPostgresFixture fixture) : StressBase(fixture)
{
    private static long _errors;

    private async Task<bool> CreateAsync(NixSessionContext who, string key)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                var work = await Fixture.Application.BeginUnitOfWorkAsync(who, Cancellation);
                await using (work.ConfigureAwait(false))
                {
                    var written = await work.Resolve<INotificationWriter>().CreateAsync(
                        who.PrincipalId, NotificationKind.Automation, $"Title {key}", "body", null,
                        who.WorkspaceId, key, Cancellation);
                    await work.CommitAsync(Cancellation);
                    return written.Created;
                }
            }
            catch (Exception exception) when (attempt < 3 && exception is not OperationCanceledException)
            {
                Interlocked.Increment(ref _errors);
            }
        }
    }

    private async Task<(int Unread, long Revision)> SummaryAsync(NixSessionContext who)
    {
        var work = await Fixture.Application.BeginUnitOfWorkAsync(who, Cancellation);
        await using (work.ConfigureAwait(false))
        {
            return await work.Resolve<INotificationStore>().SummaryAsync(who.TenantId, who.PrincipalId, Cancellation);
        }
    }

    private async Task<T> WithStoreAsync<T>(NixSessionContext who, Func<INotificationStore, Task<T>> body)
    {
        var work = await Fixture.Application.BeginUnitOfWorkAsync(who, Cancellation);
        await using (work.ConfigureAwait(false))
        {
            var result = await body(work.Resolve<INotificationStore>());
            await work.CommitAsync(Cancellation);
            return result;
        }
    }

    private static async Task<double> TimedAsync(Func<Task> body)
    {
        var clock = Stopwatch.StartNew();
        await body();
        return clock.Elapsed.TotalMilliseconds;
    }

    // ------------------------------------------------------------------ 6a

    [Fact(Explicit = true)]
    public async Task S6a_a_burst_to_one_person_dedupes_and_counts_match_rows()
    {
        var person = (await SeedPeopleAsync(1))[0];
        var unique = StressScale.Pick(200, 2000);
        var attempts = Enumerable.Range(0, unique).SelectMany(n => Enumerable.Repeat($"burst:{n}", 3)).OrderBy(_ => Random.Shared.Next()).ToList();
        var created = 0L;
        var latencies = new ConcurrentBag<double>();
        var clock = Stopwatch.StartNew();
        await ForEachAsync(attempts, async key =>
        {
            var ms = await TimedAsync(async () =>
            {
                if (await CreateAsync(person, key))
                {
                    Interlocked.Increment(ref created);
                }
            });
            latencies.Add(ms);
        });
        var seconds = clock.Elapsed.TotalSeconds;

        var rows = await CountAsync($"SELECT count(*) FROM notification WHERE principal_id = '{person.PrincipalId.Value}'");
        var (unread, revision) = await SummaryAsync(person);
        var result = new StressResult("S6a burst to one person (3x duplicate keys)")
        {
            Events = attempts.Count,
            Expected = unique,
            Notifications = rows,
            WallSeconds = seconds,
            Refused = attempts.Count - created,
            Dropped = Math.Max(0, unique - rows),
            Duplicated = Math.Max(0, rows - unique),
        };
        result.Detail["createLatencyMs"] = Dist.Of(latencies);
        result.Detail["createdFlags"] = created;
        result.Detail["unread"] = unread;
        result.Detail["inboxRevision"] = revision;
        result.Detail["retriedErrors"] = Interlocked.Read(ref _errors);
        result.Emit();

        Assert.Equal(unique, rows);
        Assert.Equal(unique, created);
        Assert.Equal(unique, unread);
        Assert.Equal(unique, revision);
    }

    // ------------------------------------------------------------------ 6b

    [Fact(Explicit = true)]
    public async Task S6b_notifications_to_many_people_at_once_stay_separate()
    {
        var people = await SeedPeopleAsync(StressScale.Pick(20, 200));
        var perPerson = StressScale.Pick(5, 20);
        var work = people.SelectMany(p => Enumerable.Range(0, perPerson).Select(n => (p, n))).OrderBy(_ => Random.Shared.Next()).ToList();
        var latencies = new ConcurrentBag<double>();
        var clock = Stopwatch.StartNew();
        await ForEachAsync(work, async item => latencies.Add(await TimedAsync(() => CreateAsync(item.p, $"many:{item.n}"))));
        var seconds = clock.Elapsed.TotalSeconds;

        var perRow = (await RowsAsync("SELECT principal_id, count(*) FROM notification GROUP BY 1")).ToDictionary(r => (Guid)r[0]!, r => (long)r[1]!);
        var wrong = people.Count(p => perRow.GetValueOrDefault(p.PrincipalId.Value) != perPerson);
        var sampleMismatch = 0;
        foreach (var person in people.Take(10))
        {
            if ((await SummaryAsync(person)).Unread != perPerson)
            {
                sampleMismatch++;
            }
        }

        var result = new StressResult("S6b many recipients")
        {
            Events = work.Count,
            Expected = work.Count,
            Notifications = perRow.Values.Sum(),
            WallSeconds = seconds,
            Dropped = Math.Max(0, work.Count - perRow.Values.Sum()),
            Duplicated = Math.Max(0, perRow.Values.Sum() - work.Count),
        };
        result.Detail["people"] = people.Count;
        result.Detail["createLatencyMs"] = Dist.Of(latencies);
        result.Detail["peopleWithWrongRowCount"] = wrong;
        result.Detail["sampleUnreadMismatch"] = sampleMismatch;
        result.Emit();

        Assert.Equal(0, wrong);
        Assert.Equal(0, sampleMismatch);
    }

    // ------------------------------------------------------------------ 6c

    [Fact(Explicit = true)]
    public async Task S6c_mark_read_mark_all_and_snooze_race_with_inserts_without_losing_updates()
    {
        var victim = (await SeedPeopleAsync(1))[0];
        var total = StressScale.Pick(300, 3000);
        var ids = new ConcurrentBag<Guid>();
        var inserted = 0;
        var opErrors = 0L;
        var decreases = 0L;
        var ops = new ConcurrentDictionary<string, long>();
        var done = false;
        var clock = Stopwatch.StartNew();

        async Task Op(string name, Func<INotificationStore, Task> body)
        {
            try
            {
                await WithStoreAsync(victim, async store =>
                {
                    await body(store);
                    return 0;
                });
                ops.AddOrUpdate(name, 1, (_, n) => n + 1);
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                Interlocked.Increment(ref opErrors);
                ops.AddOrUpdate("error:" + exception.GetType().Name, 1, (_, n) => n + 1);
            }
        }

        var inserters = Task.Run(() => ForEachAsync(Enumerable.Range(0, total), async n =>
        {
            var work = await Fixture.Application.BeginUnitOfWorkAsync(victim, Cancellation);
            await using (work.ConfigureAwait(false))
            {
                var written = await work.Resolve<INotificationWriter>().CreateAsync(
                    victim.PrincipalId, NotificationKind.Automation, $"T{n}", "b", null, victim.WorkspaceId, $"race:{n}", Cancellation);
                await work.CommitAsync(Cancellation);
                ids.Add(written.Notification.Id);
                Interlocked.Increment(ref inserted);
            }
        }, 4), Cancellation);

        Task Loop(Func<Task> body) => Task.Run(async () =>
        {
            while (!Volatile.Read(ref done))
            {
                await body();
                await Task.Delay(Random.Shared.Next(5, 40), CancellationToken.None);
            }
        }, CancellationToken.None);

        Guid? Pick() => ids.IsEmpty ? null : ids.ElementAt(Random.Shared.Next(ids.Count));
        var loops = new[]
        {
            Loop(() => Op("mark_read", store => Pick() is { } id ? store.MarkReadAsync(victim.TenantId, victim.PrincipalId, id, Cancellation) : Task.CompletedTask)),
            Loop(() => Op("mark_read", store => Pick() is { } id ? store.MarkReadAsync(victim.TenantId, victim.PrincipalId, id, Cancellation) : Task.CompletedTask)),
            Loop(() => Op("mark_all", store => store.MarkAllReadAsync(victim.TenantId, victim.PrincipalId, Cancellation))),
            Loop(() => Op("snooze", store => Pick() is { } id
                ? store.SnoozeAsync(victim.TenantId, victim.PrincipalId, id, Random.Shared.Next(3) == 0 ? null : DateTimeOffset.UtcNow.AddHours(1), Cancellation)
                : Task.CompletedTask)),
        };
        var lastRevision = 0L;
        var watcher = Loop(async () =>
        {
            var (_, revision) = await SummaryAsync(victim);
            if (revision < lastRevision)
            {
                Interlocked.Increment(ref decreases);
            }

            lastRevision = revision;
        });

        await inserters;
        Volatile.Write(ref done, true);
        await Task.WhenAll(loops.Append(watcher));
        var seconds = clock.Elapsed.TotalSeconds;

        // Quiescent now: the store's count must equal the table's own count of visible unread rows.
        var (unreadBefore, revision) = await SummaryAsync(victim);
        var rawUnreadBefore = await CountAsync($"""
            SELECT count(*) FROM notification WHERE principal_id = '{victim.PrincipalId.Value}' AND read_at IS NULL
               AND (snoozed_until IS NULL OR snoozed_until <= now())
            """);
        await WithStoreAsync(victim, async store =>
        {
            await store.MarkAllReadAsync(victim.TenantId, victim.PrincipalId, Cancellation);
            return 0;
        });
        var (unreadAfter, _) = await SummaryAsync(victim);
        var rows = await CountAsync($"SELECT count(*) FROM notification WHERE principal_id = '{victim.PrincipalId.Value}'");
        var hidden = await CountAsync($"SELECT count(*) FROM notification WHERE principal_id = '{victim.PrincipalId.Value}' AND snoozed_until > now()");

        var result = new StressResult("S6c mark-read / mark-all / snooze vs inserts")
        {
            Events = total,
            Expected = total,
            Notifications = rows,
            WallSeconds = seconds,
            Dropped = Math.Max(0, total - rows),
            Duplicated = Math.Max(0, rows - total),
        };
        result.Detail["operations"] = ops.OrderBy(o => o.Key).ToDictionary(o => o.Key, o => o.Value);
        result.Detail["operationErrors"] = opErrors;
        result.Detail["unreadStore"] = unreadBefore;
        result.Detail["unreadTable"] = rawUnreadBefore;
        result.Detail["unreadAfterFinalMarkAll"] = unreadAfter;
        result.Detail["hiddenSnoozed"] = hidden;
        result.Detail["revision"] = revision;
        result.Detail["revisionDecreases"] = decreases;
        result.Emit();

        Assert.Equal(total, rows);
        Assert.Equal(rawUnreadBefore, unreadBefore);
        Assert.Equal(0, unreadAfter);
        Assert.Equal(0, decreases);
        Assert.Equal(0, opErrors);
        Assert.True(revision >= total, $"revision {revision} below insert count {total}: a bump was lost");
    }

    // ------------------------------------------------------------------ 6d

    [Fact(Explicit = true)]
    public async Task S6d_paging_is_ordered_complete_and_duplicate_free_while_rows_arrive()
    {
        var person = (await SeedPeopleAsync(1))[0];
        var initial = StressScale.Pick(300, 2000);
        var initialIds = new ConcurrentBag<Guid>();
        await ForEachAsync(Enumerable.Range(0, initial), async n =>
        {
            var work = await Fixture.Application.BeginUnitOfWorkAsync(person, Cancellation);
            await using (work.ConfigureAwait(false))
            {
                var written = await work.Resolve<INotificationWriter>().CreateAsync(
                    person.PrincipalId, NotificationKind.Automation, $"I{n}", "b", null, person.WorkspaceId, $"page:{n}", Cancellation);
                await work.CommitAsync(Cancellation);
                initialIds.Add(written.Notification.Id);
            }
        });

        var arriving = StressScale.Pick(150, 1000);
        var inserters = Task.Run(() => ForEachAsync(Enumerable.Range(0, arriving), n => CreateAsync(person, $"late:{n}")), Cancellation);
        var seen = new List<(Guid Id, long Seq)>();
        var pageLatencies = new List<double>();
        long? cursor = null;
        while (true)
        {
            var started = Stopwatch.StartNew();
            var page = await WithStoreAsync(person, store => store.ListAsync(person.TenantId, person.PrincipalId, cursor, false, 50, Cancellation));
            pageLatencies.Add(started.Elapsed.TotalMilliseconds);
            seen.AddRange(page.Items.Select(n => (n.Id, n.Seq)));
            if (page.NextCursor is null)
            {
                break;
            }

            cursor = long.Parse(page.NextCursor, CultureInfo.InvariantCulture);
        }

        await inserters;
        var duplicateIds = seen.Count - seen.Select(s => s.Id).Distinct().Count();
        var outOfOrder = seen.Zip(seen.Skip(1)).Count(pair => pair.Second.Seq >= pair.First.Seq);
        var seenSet = seen.Select(s => s.Id).ToHashSet();
        var missingInitial = initialIds.Count(id => !seenSet.Contains(id));

        // Commit order vs. seq order: how often a row with a lower seq became visible after a higher one.
        var result = new StressResult("S6d paging under concurrent inserts")
        {
            Events = initial + arriving,
            Expected = initial,
            Notifications = seen.Count,
            Dropped = missingInitial,
            Duplicated = duplicateIds,
        };
        result.Detail["pages"] = pageLatencies.Count;
        result.Detail["pageLatencyMs"] = Dist.Of(pageLatencies);
        result.Detail["outOfOrderPairs"] = outOfOrder;
        result.Detail["lateRowsSeenByWalk"] = seen.Count - initial;
        result.Emit();

        Assert.Equal(0, duplicateIds);
        Assert.Equal(0, outOfOrder);
        Assert.Equal(0, missingInitial);
    }

    // ------------------------------------------------------------------ 6e push fan-out

    [Fact(Explicit = true)]
    public async Task S6e_push_fan_out_delivers_each_device_once_and_a_failing_endpoint_blocks_nobody()
    {
        const string secret = "stress-internal-secret";
        var people = await SeedPeopleAsync(StressScale.Pick(5, 40));
        var perPerson = StressScale.Pick(4, 8);
        var push = new CountingPushService();
        using var configured = new ConfiguredApplicationFactory(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Nix"] = Fixture.ApplicationConnectionString,
            [InternalBoundaryMiddleware.SecretConfigurationKey] = secret,
            ["Nix:Push:VapidPublicKey"] = "test-vapid-public-key",
            ["Nix:Push:VapidPrivateKey"] = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
            ["Nix:Push:VapidSubject"] = "mailto:ops@example.com",
            ["Nix:Workers:LoopbackUrl"] = "http://localhost",
            ["Nix:Workers:SweepSeconds"] = "1",
        });
        WebApplicationFactory<Program>? factory = null;
        factory = configured.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.AddHttpClient(WorkerLoopbackClient.HttpClientName)
                .ConfigurePrimaryHttpMessageHandler(() => factory!.Server.CreateHandler());
            services.AddSingleton(new PushTransport(new HttpClient(push)));
        }));
        using var host = factory;
        _ = host.Server;

        Task<NixUnitOfWork> Begin(NixSessionContext who) =>
            NixUnitOfWork.StartAsync(factory.Services.CreateAsyncScope(), who, System.Data.IsolationLevel.ReadCommitted, Cancellation);

        var kinds = new[] { "ok", "fail", "gone" };
        foreach (var person in people)
        {
            foreach (var kind in kinds)
            {
                await using var work = await Begin(person);
                var saved = await work.Resolve<NixDispatcher>().SendAsync<AddPushSubscription, PushSubscriptionDto>(
                    new($"https://fcm.googleapis.com/fcm/send/{person.PrincipalId.Value:N}-{kind}",
                        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg", "stress"), Cancellation);
                Assert.True(saved.IsSuccess);
                await work.CommitAsync(Cancellation);
            }
        }

        var clock = Stopwatch.StartNew();
        await ForEachAsync(people.SelectMany(p => Enumerable.Range(0, perPerson).Select(n => (p, n))).ToList(), async item =>
        {
            await using var work = await Begin(item.p);
            await work.Resolve<INotificationWriter>().CreateAsync(
                item.p.PrincipalId, NotificationKind.Reminder, $"Push {item.n}", "b", null, item.p.WorkspaceId, $"push:{item.n}", Cancellation);
            await work.CommitAsync(Cancellation);
        });

        var expectedJobs = (long)people.Count * perPerson;
        var deadline = DateTimeOffset.UtcNow.AddMinutes(10);
        long finished = 0;
        while (DateTimeOffset.UtcNow < deadline)
        {
            finished = await CountAsync("SELECT count(*) FROM worker_job WHERE kind = 'notify.push' AND status IN ('completed', 'failed')");
            if (finished >= expectedJobs)
            {
                break;
            }

            await Task.Delay(250, Cancellation);
        }

        var seconds = clock.Elapsed.TotalSeconds;
        var failedJobs = await CountAsync("SELECT count(*) FROM worker_job WHERE kind = 'notify.push' AND status = 'failed'");
        var jobMs = (await RowsAsync("SELECT extract(epoch FROM (completed_at - created_at)) * 1000 FROM worker_job WHERE kind = 'notify.push' AND completed_at IS NOT NULL"))
            .Select(r => Convert.ToDouble(r[0], CultureInfo.InvariantCulture));

        long okWrong = 0, okDelivered = 0;
        var failHits = new List<long>();
        var goneHits = new List<long>();
        foreach (var person in people)
        {
            long Hits(string kind) => push.Hits.GetValueOrDefault($"https://fcm.googleapis.com/fcm/send/{person.PrincipalId.Value:N}-{kind}");
            okDelivered += Hits("ok");
            if (Hits("ok") != perPerson)
            {
                okWrong++;
            }

            failHits.Add(Hits("fail"));
            goneHits.Add(Hits("gone"));
        }

        var remaining = (await RowsAsync("SELECT split_part(endpoint, '-', 2), count(*) FROM push_subscription GROUP BY 1")).ToDictionary(r => (string)r[0]!, r => (long)r[1]!);
        var result = new StressResult("S6e push fan-out (ok / 500 / 410 device per person)")
        {
            Events = expectedJobs,
            Expected = (long)people.Count * perPerson,
            Notifications = expectedJobs,
            Runs = finished,
            WallSeconds = seconds,
            Dropped = people.Count * perPerson - okDelivered,
            Duplicated = Math.Max(0, okDelivered - (long)people.Count * perPerson),
            EventToRunMs = Dist.Of(jobMs),
        };
        result.Detail["peopleWhoseOkDeviceDidNotGetExactlyK"] = okWrong;
        result.Detail["jobsFailed"] = failedJobs;
        result.Detail["failingEndpointAttempts"] = Dist.Of(failHits.Select(h => (double)h));
        result.Detail["goneEndpointAttempts"] = Dist.Of(goneHits.Select(h => (double)h));
        result.Detail["subscriptionsRemainingByKind"] = remaining;
        result.Detail["note"] = "EventToRunMs here is worker_job created to completed (push job latency)";
        result.Emit();

        Assert.Equal(expectedJobs, finished);
        Assert.Equal(0, failedJobs);
        Assert.Equal(0, okWrong);
    }

    private sealed class CountingPushService : HttpMessageHandler
    {
        public ConcurrentDictionary<string, long> Hits { get; } = new();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var url = request.RequestUri!.ToString();
            Hits.AddOrUpdate(url, 1, (_, n) => n + 1);
            var status = url.EndsWith("-fail", StringComparison.Ordinal) ? HttpStatusCode.InternalServerError
                : url.EndsWith("-gone", StringComparison.Ordinal) ? HttpStatusCode.Gone
                : HttpStatusCode.Created;
            return Task.FromResult(new HttpResponseMessage(status));
        }
    }
}
