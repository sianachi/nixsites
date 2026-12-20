using System.Net;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Nix.Domain.Primitives;
using Nix.Features.Calendar;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    [Theory]
    [InlineData("2026-03-08", "America/New_York")]
    [InlineData("2026-10-25", "Europe/Berlin")]
    [InlineData("2027-01-01", "Pacific/Kiritimati")]
    public async Task MyDayUsesThePublishedQueriesAndLocalCalendarWindow(string day, string zone)
    {
        var url = $"{Workspace}/my-day?date={day}&timeZone={zone}&widgets=tasks,schedule,habits,upcoming";
        await AssertInteractiveOnlyAsync(url);
        var task = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Morning task", properties = new { due_date = day, completion = false } });
        var tomorrow = DateOnly.ParseExact(day, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture).AddDays(1);
        var later = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new { type = "note", title = "Later", properties = new { due_date = tomorrow, completion = false } });
        var rows = await ReadAsync(url);
        Assert.Empty(rows["unavailable"]!.AsArray());
        Assert.Equal(day, rows["date"]!.GetValue<string>());
        Assert.Equal(zone, rows["timeZone"]!.GetValue<string>());
        Assert.True(JsonNode.DeepEquals(rows["schedule"], await ReadAsync($"{Workspace}/calendar?from={day}&to={day}")));
        var tasks = await WriteAsync(HttpMethod.Post, $"{Workspace}/query", new
        {
            today = day,
            limit = 500,
            sort = new { property = "due_date" },
            filters = new object[]
            {
                new { property = "$done", @operator = "equals", value = "false" },
                new { any = new[]
                {
                    new { property = "due_date", @operator = "before", value = "today" },
                    new { property = "due_date", @operator = "on", value = "today" },
                } },
            },
        });
        Assert.True(JsonNode.DeepEquals(tasks, rows["tasks"]));
        Assert.True(JsonNode.DeepEquals(task["id"], rows["tasks"]!["results"]![0]!["id"]));
        Assert.True(JsonNode.DeepEquals(later["id"], rows["upcoming"]!["results"]![0]!["id"]));
        var habits = await WriteAsync(HttpMethod.Post, $"{Workspace}/query", new
        {
            today = day,
            limit = 500,
            filters = new[] { new { property = "$habit", @operator = "equals", value = "true" } },
        });
        Assert.True(JsonNode.DeepEquals(habits, rows["habits"]));
        var single = await ReadAsync($"{Workspace}/my-day?date={day}&timeZone={zone}&widgets=tasks");
        Assert.Null(single["habits"]);
        Assert.Null(single["upcoming"]);
        Assert.Null(single["schedule"]);
        Assert.True(JsonNode.DeepEquals(single["tasks"], tasks));
    }

    [Fact]
    public async Task MyDayRejectsUnknownWidgetsAndForeignWorkspaces()
    {
        const string request = "/my-day?date=2026-12-20&timeZone=UTC&widgets=";
        foreach (var suffix in new[] { request, request + "tasks,tasks", request + "tasks,filters",
                     request + "daily-note", "/my-day?date=2026-01-01&timeZone=wrong&widgets=tasks",
                     "/my-day?date=2026-02-31&timeZone=UTC&widgets=tasks" })
        {
            using var refused = await _host.SendAsync(HttpMethod.Get, Workspace + suffix, _session);
            Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        }
        using var foreign = await _host.SendAsync(HttpMethod.Get,
            $"/api/v1/workspaces/{TestTenants.BetaWorkspace:D}{request}schedule,tasks", _session);
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
        var note = await WriteAsync(HttpMethod.Post, $"{Workspace}/items",
            new
            {
                type = "note",
                title = "Locked task",
                parentId = M0SchemaSeed.Alpha.ItemId,
                properties = new { due_date = "2026-12-20", completion = false }
            });
        var other = await _host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var locked = await _host.SendAsync(HttpMethod.Put, $"{Item}/lock", _session, new { password = "local-lock-test" });
        locked.EnsureSuccessStatusCode();
        var answer = await ReadAsync(Workspace + request + "tasks,habits,schedule", other);
        Assert.DoesNotContain(note["id"]!.GetValue<string>(), answer.ToJsonString(), StringComparison.Ordinal);
        Assert.DoesNotContain("Locked task", answer.ToJsonString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task CalendarFailureDoesNotDiscardAvailableTasks()
    {
        await using var host = SiteHttpHost.Create(fixture, services: services =>
            services.AddScoped<IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>>>(_ => new FailingCalendar()));
        var session = await host.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var response = await host.SendAsync(HttpMethod.Get,
            $"{Workspace}/my-day?date=2026-12-20&timeZone=UTC&widgets=tasks,schedule", session);
        response.EnsureSuccessStatusCode();
        var page = JsonNode.Parse(await response.Content.ReadAsStringAsync(Cancellation))!;
        Assert.NotNull(page["tasks"]);
        Assert.Null(page["schedule"]);
        Assert.Equal("schedule", Assert.Single(page["unavailable"]!.AsArray())!["widget"]!.GetValue<string>());
    }

    private sealed class FailingCalendar : IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>>
    {
        public ValueTask<Result<WorkspaceCalendarResults>> HandleAsync(GetWorkspaceCalendar query, CancellationToken cancellationToken)
            => throw new Npgsql.NpgsqlException("Injected calendar failure.");
    }
}
