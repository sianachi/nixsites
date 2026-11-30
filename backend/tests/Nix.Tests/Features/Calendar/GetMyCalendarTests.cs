using Nix.Domain.Calendar;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Calendar;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Workspaces;

namespace Nix.Tests.Features.Calendar;

/// <summary>The cross-workspace calendar: membership, lock exclusion, ordering and the ceilings.</summary>
public sealed class GetMyCalendarTests
{
    private static readonly WorkspaceId Home = WorkspaceId.From(new Guid("11111111-1111-4111-8111-111111111111"));
    private static readonly WorkspaceId Work = WorkspaceId.From(new Guid("22222222-2222-4222-8222-222222222222"));
    private static readonly WorkspaceId Locked = WorkspaceId.From(new Guid("33333333-3333-4333-8333-333333333333"));

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Every_member_workspace_contributes_with_its_name_earliest_first()
    {
        var handler = Handler(
            [Snapshot(Home, "Home"), Snapshot(Work, "Work")],
            new Dictionary<WorkspaceId, IReadOnlyList<string>>
            {
                [Home] = ["2026-10-03", "2026-10-09"],
                [Work] = ["2026-10-01"],
            });

        var result = await handler.HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.Equal(
            [("Work", "2026-10-01"), ("Home", "2026-10-03"), ("Home", "2026-10-09")],
            result.Value.Entries.Select(row => (row.WorkspaceName, row.Row.Entry.Value)));
        Assert.Equal(Work, result.Value.Entries[0].WorkspaceId);
        Assert.False(result.Value.EntriesTruncated);
    }

    [Fact]
    public async Task A_closed_workspace_is_never_read()
    {
        var reads = new List<WorkspaceId>();
        var handler = Handler(
            [Snapshot(Home, "Home"), Snapshot(Locked, "Locked", closed: true)],
            new Dictionary<WorkspaceId, IReadOnlyList<string>>
            {
                [Home] = ["2026-10-03"],
                [Locked] = ["2026-10-02"],
            },
            reads);

        var result = await handler.HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.Equal([Home], reads);
        Assert.Equal(["Home"], result.Value.Entries.Select(row => row.WorkspaceName));
    }

    [Fact]
    public async Task A_workspace_the_calendar_read_refuses_contributes_nothing()
    {
        var handler = Handler(
            [Snapshot(Home, "Home"), Snapshot(Work, "Work")],
            new Dictionary<WorkspaceId, IReadOnlyList<string>> { [Home] = ["2026-10-03"] });

        var result = await handler.HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.True(result.IsSuccess);
        Assert.Equal(["Home"], result.Value.Entries.Select(row => row.WorkspaceName));
    }

    [Fact]
    public async Task The_overall_ceiling_keeps_the_start_and_says_so()
    {
        // Each workspace is under its own limit, so only the merge cut can set the flag.
        var late = Enumerable.Range(0, 1_500).Select(_ => "2026-10-20").ToList();
        var mixed = Enumerable.Range(0, 600).Select(i => i < 300 ? "2026-10-01" : "2026-10-28").ToList();
        var handler = Handler(
            [Snapshot(Home, "Home"), Snapshot(Work, "Work")],
            new Dictionary<WorkspaceId, IReadOnlyList<string>> { [Home] = late, [Work] = mixed });

        var result = await handler.HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.Equal(GetMyCalendarHandler.MaximumEntries, result.Value.Entries.Count);
        Assert.True(result.Value.EntriesTruncated);
        Assert.Equal(300, result.Value.Entries.Count(row => row.Row.Entry.Value == "2026-10-01"));
        Assert.Equal(200, result.Value.Entries.Count(row => row.Row.Entry.Value == "2026-10-28")); // the 100 latest are the ones cut
    }

    [Fact]
    public async Task A_pending_invitation_does_not_take_a_workspace_slot()
    {
        var members = Enumerable.Range(0, GetMyCalendarHandler.MaximumWorkspaces)
            .Select(i => Snapshot(WorkspaceId.From(Guid.NewGuid()), $"W{i}"))
            .ToList();
        var invited = Snapshot(WorkspaceId.From(Guid.NewGuid()), "Invited", pending: true);
        var reads = new List<WorkspaceId>();

        var result = await Handler([invited, .. members], [], reads)
            .HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.Equal(members.Select(member => member.Id), reads);
        Assert.False(result.Value.EntriesTruncated);
    }

    [Fact]
    public async Task Daily_notes_are_dropped_where_the_workspace_switched_them_off()
    {
        var handler = Handler(
            [Snapshot(Home, "Home", dailyNotes: false), Snapshot(Work, "Work")],
            new Dictionary<WorkspaceId, IReadOnlyList<string>> { [Home] = ["2026-10-03"], [Work] = ["2026-10-04"] },
            dateProperty: "$daily");

        var result = await handler.HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.Equal(["Work"], result.Value.Entries.Select(row => row.WorkspaceName));
    }

    [Fact]
    public async Task More_workspaces_than_the_bound_are_cut_and_reported()
    {
        var many = Enumerable.Range(0, GetMyCalendarHandler.MaximumWorkspaces + 1)
            .Select(i => Snapshot(WorkspaceId.From(Guid.NewGuid()), $"W{i}"))
            .ToList();
        var reads = new List<WorkspaceId>();

        var result = await Handler(many, [], reads).HandleAsync(new GetMyCalendar("2026-10-01", "2026-10-31"), Cancellation);

        Assert.Equal(GetMyCalendarHandler.MaximumWorkspaces, reads.Count);
        Assert.True(result.Value.EntriesTruncated);
    }

    [Theory]
    [InlineData("2026-10-09", "2026-10-01")]
    [InlineData("soon", "2026-10-01")]
    public async Task A_bad_window_is_refused_even_with_no_workspaces(string from, string to)
    {
        var result = await Handler([], []).HandleAsync(new GetMyCalendar(from, to), Cancellation);

        Assert.Equal("calendar.invalid_window", result.Error.Code);
    }

    private static GetMyCalendarHandler Handler(
        IReadOnlyList<WorkspaceSnapshot> workspaces,
        Dictionary<WorkspaceId, IReadOnlyList<string>> days,
        List<WorkspaceId>? reads = null,
        string dateProperty = "due_date") =>
        new(new StubWorkspaces(workspaces), new StubCalendar(days, reads ?? [], dateProperty));

    private static WorkspaceSnapshot Snapshot(
        WorkspaceId id, string name, bool closed = false, bool pending = false, bool dailyNotes = true) =>
        new(id, name, 30, 0, DateTimeOffset.UnixEpoch, null, false, false, false, dailyNotes,
            pending ? Guid.NewGuid() : null, "active", null,
            false, false, false, false, 0, PasswordProtected: closed, UnlockedUntil: null);

    private sealed class StubWorkspaces(IReadOnlyList<WorkspaceSnapshot> rows)
        : IQueryHandler<ListWorkspaces, IReadOnlyList<WorkspaceSnapshot>>
    {
        public ValueTask<IReadOnlyList<WorkspaceSnapshot>> HandleAsync(ListWorkspaces query, CancellationToken cancellationToken) =>
            ValueTask.FromResult<IReadOnlyList<WorkspaceSnapshot>>(
                [.. rows.SkipWhile(row => query.AfterId is not null && row.Id != query.AfterId).Skip(query.AfterId is null ? 0 : 1).Take(query.Limit)]);
    }

    private sealed class StubCalendar(Dictionary<WorkspaceId, IReadOnlyList<string>> days, List<WorkspaceId> reads, string dateProperty)
        : IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>>
    {
        public ValueTask<Result<WorkspaceCalendarResults>> HandleAsync(GetWorkspaceCalendar query, CancellationToken cancellationToken)
        {
            reads.Add(query.WorkspaceId);
            if (!days.TryGetValue(query.WorkspaceId, out var values))
            {
                return ValueTask.FromResult(Result.Failure<WorkspaceCalendarResults>(CalendarErrors.WorkspaceNotFound("no")));
            }

            var rows = values
                .Select(value => new CalendarRow(
                    new CalendarEntry(ItemId.From(Guid.NewGuid()), "x", ItemId.From(Guid.NewGuid()), "c", dateProperty, value),
                    Generated: false,
                    Completed: null))
                .ToList();
            return ValueTask.FromResult(Result.Success(new WorkspaceCalendarResults(rows, [], [], 2_000, SeriesTruncated: false)));
        }
    }
}
