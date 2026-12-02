#pragma warning disable CA1816, CA2100, CA1869, CA2002, CA1031, CA1062, CA1051, CA1002, CA1819, CA1822, CA1861, CA5394, CA1305, CA1307, CA1310, CA1812, CA1822, CA1852, CA2007, CA1848, CA1849, CA1859, CA2000, CA1508, CA1802, CA1805
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Abstractions.Scheduling;
using Nix.Domain.Items;
using Nix.Features.Automations;
using Nix.Features.Items;
using Nix.Features.Properties;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Persistence.Scheduling;
using Npgsql;

namespace Nix.Integration.Tests.Stress;

/// <summary>
/// Opt-in stress suite for automations and notifications. Every test is <c>Explicit</c> and carries
/// <c>Category=Stress</c>, so a normal run (including CI's filter queries) skips it. Run with
/// <c>--explicit only</c>; <c>NIX_STRESS_SCALE=large</c> selects the larger sizes and
/// <c>NIX_STRESS_OUT</c> the JSON-lines results file.
/// </summary>
internal static class StressScale
{
    public static bool Large => string.Equals(Environment.GetEnvironmentVariable("NIX_STRESS_SCALE"), "large", StringComparison.OrdinalIgnoreCase);

    public static string Name => Large ? "large" : "small";

    public static int Pick(int small, int large) => Large ? large : small;

    /// <summary>Parallel writers; capped so a shared machine keeps a reasonable load.</summary>
    public static int Parallelism => Math.Min(8, int.TryParse(Environment.GetEnvironmentVariable("NIX_STRESS_PARALLELISM"), out var p) ? p : 8);
}

/// <summary>One scenario's numbers, appended to the results file and printed.</summary>
internal sealed class StressResult(string scenario)
{
    public string Scenario { get; } = scenario;
    public string Scale { get; } = StressScale.Name;
    public int CpuCount { get; } = Environment.ProcessorCount;
    public long Events { get; set; }
    public long Expected { get; set; }
    public long Runs { get; set; }
    public long Notifications { get; set; }
    public double WallSeconds { get; set; }
    public double RunsPerSecond => WallSeconds > 0 ? Math.Round(Runs / WallSeconds, 1) : 0;
    public double NotificationsPerSecond => WallSeconds > 0 ? Math.Round(Notifications / WallSeconds, 1) : 0;
    public long Refused { get; set; }
    public long Dropped { get; set; }
    public long Duplicated { get; set; }
    public Dist EventToRunMs { get; set; } = Dist.None;
    public Dist RunToNotificationMs { get; set; } = Dist.None;
    public Dictionary<string, object?> Detail { get; } = [];

    public void Emit()
    {
        var json = JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = false });
        var path = Environment.GetEnvironmentVariable("NIX_STRESS_OUT")
            ?? Path.Combine(Path.GetTempPath(), "nix-stress-results.jsonl");
        lock (typeof(StressResult))
        {
            File.AppendAllText(path, json + Environment.NewLine);
        }

        TestContext.Current.TestOutputHelper?.WriteLine(json);
    }
}

/// <summary>p50 / p95 / max of a sample, in the unit the caller chose.</summary>
internal sealed record Dist(int Count, double P50, double P95, double Max)
{
    public static readonly Dist None = new(0, 0, 0, 0);

    public static Dist Of(IEnumerable<double> values)
    {
        var sorted = values.Order().ToArray();
        if (sorted.Length == 0)
        {
            return None;
        }

        double At(double q) => sorted[Math.Min(sorted.Length - 1, (int)Math.Ceiling(q * sorted.Length) - 1 < 0 ? 0 : (int)Math.Ceiling(q * sorted.Length) - 1)];
        return new Dist(sorted.Length, Math.Round(At(0.5), 1), Math.Round(At(0.95), 1), Math.Round(sorted[^1], 1));
    }
}

/// <summary>Counts what the dispatcher loops did while a scenario ran.</summary>
internal sealed class DispatchStats
{
    public long Processed;
    public long Errors;
    public long Passes;
    public long PeakBacklog;
}

/// <summary>Shared setup for the stress classes: principals, rules, items, dispatch loops and SQL helpers.</summary>
public abstract class StressBase(NixPostgresFixture fixture) : IAsyncLifetime
{
    internal static readonly Guid FolderMarker = Guid.Empty;

    protected NixPostgresFixture Fixture { get; } = fixture;

    internal static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    internal static NixSessionContext Actor => TestTenants.AlphaContext;

    public virtual async ValueTask InitializeAsync()
    {
        await Fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(Fixture);
        await ExecAsync("""
            DELETE FROM scheduled_trigger;
            DELETE FROM notification;
            DELETE FROM automation_rule;
            DELETE FROM principal_preferences;
            """);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    // ---- principals ----

    private static int _principalSeed;

    /// <summary>Adds <paramref name="count"/> active people to the Alpha workspace with the given role.</summary>
    internal async Task<List<NixSessionContext>> SeedPeopleAsync(int count, string role = "editor")
    {
        var contexts = new List<NixSessionContext>();
        var sql = new System.Text.StringBuilder();
        for (var index = 0; index < count; index++)
        {
            var id = Guid.CreateVersion7();
            var seed = Interlocked.Increment(ref _principalSeed);
            sql.Append(CultureInfo.InvariantCulture, $"""
                INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status, deprovisioned_at)
                VALUES ('{id}', '{TestTenants.Alpha}', 'stress-{seed}-{id:N}', 'user', 'Stress {seed}', 'stress-{seed}-{id:N}@example.test', 'active', NULL);
                INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
                VALUES ('{TestTenants.AlphaWorkspace}', 'principal', '{id}', '{TestTenants.Alpha}', '{role}', '{TestTenants.AlphaPrincipal}', now());

                """);
            contexts.Add(TestTenants.ContextFor(TestTenants.Alpha, TestTenants.AlphaWorkspace, id));
        }

        if (count > 0)
        {
            await ExecAsync(sql.ToString());
        }

        return contexts;
    }

    // ---- application-path writes ----

    internal static AutomationRuleInput Input(string name, string trigger, string actions, Guid? scope = null) =>
        new(name, true, scope, JsonNode.Parse(trigger)!.AsObject(), null, JsonNode.Parse(actions)!.AsArray());

    internal async Task<Guid> CreateRuleAsync(NixSessionContext context, string name, string trigger, string actions, Guid? scope = null)
    {
        var created = await TryCreateRuleAsync(context, name, trigger, actions, scope);
        Assert.True(created.Ok, $"create rule failed: {created.Error}");
        return created.Id;
    }

    internal async Task<(bool Ok, Guid Id, string? Error)> TryCreateRuleAsync(NixSessionContext context, string name, string trigger, string actions, Guid? scope = null)
    {
        var work = await Fixture.Application.BeginUnitOfWorkAsync(context, Cancellation);
        await using (work.ConfigureAwait(false))
        {
            var result = await work.Resolve<NixDispatcher>().SendAsync<CreateAutomation, AutomationRuleResponse>(
                new(context.WorkspaceId!.Value, Input(name, trigger, actions, scope)), Cancellation);
            if (!result.IsSuccess)
            {
                return (false, Guid.Empty, result.Error.Code);
            }

            await work.CommitAsync(Cancellation);
            return (true, result.Value.Id, null);
        }
    }

    internal async Task<Guid> CreateItemAsync(NixSessionContext context, string title, Guid? parent = null, string type = "task", JsonObject? properties = null)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                var work = await Fixture.Application.BeginUnitOfWorkAsync(context, Cancellation);
                await using (work.ConfigureAwait(false))
                {
                    var created = await work.Resolve<NixDispatcher>().SendAsync<CreateItem, Item>(
                        new CreateItem(context.WorkspaceId!.Value, type, title, parent is { } id ? ItemId.From(id) : null, properties), Cancellation);
                    Assert.True(created.IsSuccess, created.IsSuccess ? "" : created.Error.Message);
                    await work.CommitAsync(Cancellation);
                    return created.Value.Id.Value;
                }
            }
            catch (Exception exception) when (attempt < 3 && exception is not OperationCanceledException && exception is not Xunit.Sdk.XunitException)
            {
                Interlocked.Increment(ref WriteRetries);
            }
        }
    }

    internal static long WriteRetries;

    internal async Task SetAsync(NixSessionContext context, Guid itemId, string changes)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                var work = await Fixture.Application.BeginUnitOfWorkAsync(context, Cancellation);
                await using (work.ConfigureAwait(false))
                {
                    var written = await work.Resolve<NixDispatcher>().SendAsync<SetItemProperties, Item>(
                        new SetItemProperties(ItemId.From(itemId), changes), Cancellation);
                    Assert.True(written.IsSuccess, written.IsSuccess ? "" : written.Error.Message);
                    await work.CommitAsync(Cancellation);
                    return;
                }
            }
            catch (Exception exception) when (attempt < 3 && exception is not OperationCanceledException && exception is not Xunit.Sdk.XunitException)
            {
                Interlocked.Increment(ref WriteRetries);
            }
        }
    }

    /// <summary>Runs <paramref name="body"/> for every input, <paramref name="degree"/> at a time.</summary>
    internal static Task ForEachAsync<T>(IEnumerable<T> inputs, Func<T, Task> body, int? degree = null) =>
        Parallel.ForEachAsync(inputs, new ParallelOptions { MaxDegreeOfParallelism = degree ?? StressScale.Parallelism, CancellationToken = Cancellation },
            async (input, _) => await body(input));

    // ---- SQL ----

    internal async Task ExecAsync(string sql)
    {
        var connection = await Fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, sql, commandTimeoutSeconds: 300);
        }
    }

    internal async Task<long> CountAsync(string sql)
    {
        var connection = await Fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            return await RawSql.CountAsync(connection, transaction: null, sql);
        }
    }

    internal async Task<string?> TextAsync(string sql)
    {
        var connection = await Fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            return await RawSql.TextAsync(connection, transaction: null, sql);
        }
    }

    /// <summary>Reads rows as object arrays.</summary>
    internal async Task<List<object?[]>> RowsAsync(string sql)
    {
        var connection = await Fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            var command = new NpgsqlCommand(sql, connection) { CommandTimeout = 300 };
            await using (command.ConfigureAwait(false))
            {
                var reader = await command.ExecuteReaderAsync(Cancellation);
                await using (reader.ConfigureAwait(false))
                {
                    var rows = new List<object?[]>();
                    while (await reader.ReadAsync(Cancellation))
                    {
                        var values = new object[reader.FieldCount];
                        reader.GetValues(values);
                        var row = new object?[values.Length];
                        Array.Copy(values, row, values.Length);
                        for (var column = 0; column < row.Length; column++)
                        {
                            row[column] = row[column] is DBNull ? null : row[column];
                        }

                        rows.Add(row);
                    }

                    return rows;
                }
            }
        }
    }

    internal Task PullForwardAsync() => ExecAsync("""
        UPDATE scheduled_trigger SET fire_at = now() - interval '1 second'
         WHERE status = 'pending'
           AND (fire_at <= now() + interval '5 seconds'
                OR (source = 'automation.property' AND fire_at <= now() + interval '61 seconds'))
        """);

    internal Task<long> OpenTriggersAsync() => CountAsync("SELECT count(*) FROM scheduled_trigger WHERE status = 'leased' OR (status = 'pending' AND fire_at <= now() + interval '2 minutes')");

    // ---- dispatch ----

    /// <summary>
    /// Runs <paramref name="dispatchers"/> dispatcher loops (each its own lease owner, like replicas) plus a
    /// puller that stands in for the minute boundary a property trigger would otherwise wait for, until
    /// <paramref name="writer"/> is done and no trigger is pending or leased.
    /// </summary>
    internal async Task<DispatchStats> DrainAsync(int dispatchers, Task? writer, TimeSpan timeout, bool pull = true)
    {
        var stats = new DispatchStats();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        stop.CancelAfter(timeout);
        var token = stop.Token;
        var finished = false;

        async Task<bool> QuiescentAsync() => (writer is null || writer.IsCompleted) && await OpenTriggersAsync() == 0;

        var puller = Task.Run(async () =>
        {
            while (!finished && !token.IsCancellationRequested)
            {
                if (pull)
                {
                    await PullForwardAsync();
                }

                Interlocked.Exchange(ref stats.PeakBacklog, Math.Max(Interlocked.Read(ref stats.PeakBacklog), await OpenTriggersAsync()));
                await Task.Delay(150, CancellationToken.None);
            }
        }, CancellationToken.None);

        var loops = Enumerable.Range(0, dispatchers).Select(_ => Task.Run(async () =>
        {
            await using var scope = Fixture.Application.CreateUnscopedScope();
            var provider = scope.ServiceProvider;
            using var dispatcher = new ScheduleDispatcher(
                provider.GetRequiredService<IScheduledTriggerLeaseStore>(),
                provider.GetRequiredService<IRetentionStore>(),
                provider.GetRequiredService<IServiceScopeFactory>(),
                TimeProvider.System);
            while (!token.IsCancellationRequested)
            {
                int n;
                try
                {
                    n = await dispatcher.DispatchOnceAsync(token);
                    Interlocked.Increment(ref stats.Passes);
                    Interlocked.Add(ref stats.Processed, n);
                }
                catch (OperationCanceledException) when (token.IsCancellationRequested)
                {
                    return;
                }
#pragma warning disable CA1031 // Justification: production loops swallow and retry; the stress run counts it.
                catch (Exception)
#pragma warning restore CA1031
                {
                    Interlocked.Increment(ref stats.Errors);
                    await Task.Delay(100, CancellationToken.None);
                    continue;
                }

                if (n == 0)
                {
                    if (await QuiescentAsync())
                    {
                        return;
                    }

                    await Task.Delay(50, CancellationToken.None);
                }
            }
        }, CancellationToken.None)).ToArray();

        await Task.WhenAll(loops);
        finished = true;
        await puller;
        Assert.False(token.IsCancellationRequested && !Cancellation.IsCancellationRequested, "the drain timed out with triggers still open");
        return stats;
    }

    /// <summary>Runs the writer and the dispatchers together; returns the elapsed seconds from the writer's start.</summary>
    internal async Task<(DispatchStats Stats, double Seconds)> RunAsync(int dispatchers, Func<Task> writer, TimeSpan? timeout = null)
    {
        var clock = Stopwatch.StartNew();
        var writing = Task.Run(writer, CancellationToken.None);
        var stats = await DrainAsync(dispatchers, writing, timeout ?? TimeSpan.FromMinutes(25));
        await writing;
        return (stats, clock.Elapsed.TotalSeconds);
    }

    // ---- delays ----

    /// <summary>
    /// Event commit to run recorded, in ms, for runs of <paramref name="ruleIds"/> whose item has a recorded event time.
    /// </summary>
    internal async Task<Dist> EventToRunAsync(ConcurrentDictionary<Guid, DateTimeOffset> eventTimes, string ruleFilterSql, string? statusFilter = "status = 'succeeded'")
    {
        var rows = await RowsAsync($"""
            SELECT item_id, created_at FROM automation_run
             WHERE item_id IS NOT NULL AND depth = 0 AND {ruleFilterSql} {(statusFilter is null ? "" : "AND " + statusFilter)}
            """);
        var delays = new List<double>(rows.Count);
        foreach (var row in rows)
        {
            if (eventTimes.TryGetValue((Guid)row[0]!, out var at))
            {
                delays.Add((ToOffset(row[1]!) - at).TotalMilliseconds);
            }
        }

        return Dist.Of(delays);
    }

    internal async Task<Dist> RunToNotificationAsync(string ruleFilterSql)
    {
        var rows = await RowsAsync($"""
            SELECT extract(epoch FROM (n.created_at - r.created_at)) * 1000
              FROM automation_run r
              JOIN notification n ON n.dedupe_key = 'automation:' || r.id::text || ':0'
             WHERE {ruleFilterSql}
            """);
        return Dist.Of(rows.Select(row => Convert.ToDouble(row[0], CultureInfo.InvariantCulture)));
    }

    internal static DateTimeOffset ToOffset(object value) => value is DateTimeOffset o ? o : new DateTimeOffset(DateTime.SpecifyKind((DateTime)value, DateTimeKind.Utc));

    internal static string RuleIn(IEnumerable<Guid> ids) => $"rule_id IN ({string.Join(',', ids.Select(id => $"'{id}'"))})";
}
