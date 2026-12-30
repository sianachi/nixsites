using System.Globalization;
using System.Text.Json.Nodes;
using Nix.Abstractions;
using Nix.Domain.Calendar;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Notifications;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Calendar;
using Nix.Messaging;
using Nix.Tests.Support;
using NodaTime;
using NodaTime.Text;

namespace Nix.Tests.Features.Calendar;

/// <summary>The free-slot rules, against the fixtures the calendar view's own test replays too.</summary>
public sealed class FindFreeSlotsTests
{
    private static readonly WorkspaceId Workspace = WorkspaceId.From(new Guid("11111111-1111-4111-8111-111111111111"));
    private static readonly TenantId Tenant = TenantId.From(new Guid("99999999-9999-4999-8999-999999999999"));
    private static readonly PrincipalId Owner = PrincipalId.From(new Guid("55555555-5555-4555-8555-555555555555"));
    private static readonly LocalDateTimePattern Local = LocalDateTimePattern.CreateWithInvariantCulture("uuuu-MM-dd'T'HH:mm");

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public static TheoryData<string> CaseNames()
    {
        var data = new TheoryData<string>();
        foreach (var node in Cases())
        {
            data.Add(node["name"]!.GetValue<string>());
        }

        return data;
    }

    [Theory]
    [MemberData(nameof(CaseNames))]
    public async Task The_handler_agrees_with_the_shared_fixture(string name)
    {
        var node = Cases().Single(candidate => candidate["name"]!.GetValue<string>() == name);
        var zone = DateTimeZoneProviders.Tzdb[node["zone"]!.GetValue<string>()];
        var entries = Entries(node, zone);
        var handler = Handler(entries, zone.Id, At(zone, node["now"]!.GetValue<string>()));

        var result = await handler.HandleAsync(
            new FindFreeSlots(
                Workspace,
                node["from"]!.GetValue<string>(),
                node["to"]!.GetValue<string>(),
                node["durationMinutes"]!.GetValue<int>(),
                "09:00",
                "17:00"),
            Cancellation);

        var expected = node["expected"]!.AsArray()
            .Select(slot => (slot!["start"]!.GetValue<string>(), slot["end"]!.GetValue<string>()))
            .ToList();
        var actual = result.Value.Slots
            .Select(slot => (Wall(slot.Start, zone), Wall(slot.End, zone)))
            .Take(expected.Count)
            .ToList();
        Assert.Equal(expected, actual);
        Assert.Equal(zone.Id, result.Value.TimeZone);
    }

    [Fact]
    public async Task At_most_twenty_slots_come_back_and_a_slot_carries_the_stored_form()
    {
        var handler = Handler([], "Europe/London", Instant.FromUtc(2026, 10, 1, 7, 0));

        var result = await handler.HandleAsync(
            new FindFreeSlots(Workspace, "2026-10-01", "2026-10-30", 30, "09:00", "17:00"),
            Cancellation);

        Assert.Equal(20, result.Value.Slots.Count);
        Assert.Equal("2026-10-01T09:00:00+01:00[Europe/London]", result.Value.Slots[0].Start);
    }

    [Fact]
    public async Task Source_ids_are_opt_in_unique_and_complete_or_omitted()
    {
        var row = Entry("2026-10-01T09:00:00+00:00[UTC]");
        var query = new FindFreeSlots(Workspace, "2026-10-01", "2026-10-01", 30, "09:00", "17:00");
        var now = Instant.FromUtc(2026, 10, 1, 7, 0);
        var handler = Handler([row, row], "UTC", now);
        Assert.Null((await handler.HandleAsync(query, Cancellation)).Value.SourceItemIds);
        var requested = query with { IncludeSourceIds = true };
        var read = await handler.HandleAsync(requested, Cancellation);
        Assert.Equal([row.ItemId.Value, row.ContainerId.Value], read.Value.SourceItemIds);
        Assert.Empty((await Handler([], "UTC", now).HandleAsync(requested, Cancellation)).Value.SourceItemIds!);
        var many = Handler([.. Enumerable.Range(0, 13).Select(_ => Entry(row.Value))], "UTC", now);
        Assert.Null((await many.HandleAsync(requested, Cancellation)).Value.SourceItemIds);
    }

    [Fact]
    public async Task A_daily_break_is_left_free()
    {
        var handler = Handler([], "UTC", Instant.FromUtc(2026, 10, 1, 7, 0));

        var result = await handler.HandleAsync(
            new FindFreeSlots(Workspace, "2026-10-01", "2026-10-01", 60, "09:00", "17:00", "12:00-13:00"),
            Cancellation);

        Assert.DoesNotContain(result.Value.Slots, slot => slot.Start.StartsWith("2026-10-01T12:00", StringComparison.Ordinal));
        Assert.Contains(result.Value.Slots, slot => slot.Start.StartsWith("2026-10-01T13:00", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("2026-10-09", "2026-10-01", 60, "09:00", "17:00")]
    [InlineData("2026-10-01", "2026-12-31", 60, "09:00", "17:00")]
    [InlineData("2026-10-01", "2026-10-02", 4, "09:00", "17:00")]
    [InlineData("2026-10-01", "2026-10-02", 60, "17:00", "09:00")]
    [InlineData("2026-10-01", "2026-10-02", 60, "9am", "17:00")]
    public async Task A_bad_request_is_refused_before_the_calendar_is_read(string from, string to, int minutes, string start, string end)
    {
        var result = await Handler([], "UTC", Instant.FromUtc(2026, 10, 1, 7, 0))
            .HandleAsync(new FindFreeSlots(Workspace, from, to, minutes, start, end), Cancellation);

        Assert.True(result.IsFailure);
        Assert.Equal("calendar.invalid_window", result.Error.Code);
    }

    private static List<JsonNode> Cases()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !Directory.Exists(Path.Combine(directory.FullName, "packages", "view-compute", "fixtures")))
        {
            directory = directory.Parent;
        }

        var path = Path.Combine(
            directory?.FullName ?? throw new DirectoryNotFoundException("packages/view-compute/fixtures was not found."),
            "packages", "view-compute", "fixtures", "free-slots", "cases.json");
        return [.. JsonNode.Parse(File.ReadAllText(path))!["cases"]!.AsArray().Select(node => node!)];
    }

    private static Instant At(DateTimeZone zone, string wall) =>
        zone.AtLeniently(Local.Parse(wall).Value).ToInstant();

    private static string Wall(string stored, DateTimeZone zone)
    {
        var moment = DateTimeOffset.Parse(stored[..stored.LastIndexOf('[')], CultureInfo.InvariantCulture);
        return Local.Format(Instant.FromDateTimeOffset(moment).InZone(zone).LocalDateTime);
    }

    private static List<CalendarEntry> Entries(JsonNode node, DateTimeZone ownerZone)
    {
        var entries = new List<CalendarEntry>();
        foreach (var busy in node["busy"]!.AsArray())
        {
            var zone = busy!["zone"] is { } named ? DateTimeZoneProviders.Tzdb[named.GetValue<string>()] : ownerZone;
            var start = FreeSlotFinder.Format(At(zone, busy["start"]!.GetValue<string>()), zone);
            var end = busy["end"] is { } stop ? FreeSlotFinder.Format(At(zone, stop.GetValue<string>()), zone) : null;
            entries.Add(Entry(start) with { EndProperty = end is null ? null : "end", EndValue = end });
        }

        entries.AddRange(node["allDay"]!.AsArray().Select(day => Entry(day!.GetValue<string>())));
        return entries;
    }

    private static CalendarEntry Entry(string value) =>
        new(ItemId.From(Guid.NewGuid()), "x", ItemId.From(Guid.NewGuid()), "c", "start", value);

    private static FindFreeSlotsHandler Handler(IReadOnlyList<CalendarEntry> entries, string zone, Instant now) =>
        new(
            new StubCalendar(entries),
            new FixedTimeProvider(now.ToDateTimeOffset()),
            new StubPreferences(zone),
            new StubSession(NixSessionContext.ForTenant(Tenant, Owner)));

    [Fact]
    public async Task A_refused_calendar_read_is_passed_through()
    {
        var refusal = CalendarErrors.WorkspaceNotFound("nope");
        var handler = new FindFreeSlotsHandler(
            new StubCalendar([], refusal),
            new FixedTimeProvider(Instant.FromUtc(2026, 10, 1, 8, 0).ToDateTimeOffset()),
            new StubPreferences("UTC"),
            new StubSession(NixSessionContext.ForTenant(Tenant, Owner)));

        var result = await handler.HandleAsync(
            new FindFreeSlots(Workspace, "2026-10-01", "2026-10-02", 30, "09:00", "17:00"),
            Cancellation);

        Assert.True(result.IsFailure);
        Assert.Equal(refusal.Code, result.Error.Code);
    }

    private sealed class StubCalendar(IReadOnlyList<CalendarEntry> entries, NixError? failure = null)
        : IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>>
    {
        public ValueTask<Result<WorkspaceCalendarResults>> HandleAsync(GetWorkspaceCalendar query, CancellationToken cancellationToken) =>
            failure is { } error
            ? ValueTask.FromResult(Result.Failure<WorkspaceCalendarResults>(error))
            : ValueTask.FromResult(Result.Success(new WorkspaceCalendarResults(
                [.. entries.Select(entry => new CalendarRow(entry, Generated: false, Completed: null))], [], [], 2_000, SeriesTruncated: false)));
    }

    private sealed class StubPreferences(string zone) : IPrincipalPreferencesStore
    {
        public ValueTask<PrincipalPreferences?> FindAsync(TenantId tenantId, PrincipalId principalId, CancellationToken cancellationToken) =>
            ValueTask.FromResult<PrincipalPreferences?>(new PrincipalPreferences
            {
                TenantId = tenantId,
                PrincipalId = principalId,
                TimeZone = zone,
                DueReminderTime = new TimeOnly(9, 0),
                DueReminders = false,
                HabitReminders = false,
                MutedContainerIds = [],
                Revision = 1,
            });

        public Task<bool> SaveAsync(PrincipalPreferences preferences, long expectedRevision, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }

    private sealed class StubSession(NixSessionContext? current) : INixSessionContextAccessor
    {
        public NixSessionContext? Current { get; } = current;
    }
}
