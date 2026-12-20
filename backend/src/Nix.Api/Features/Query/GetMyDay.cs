using System.Globalization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Domain.Views;
using Nix.Features.Calendar;
using Nix.Features.Items;
using Nix.Messaging;
using NodaTime;

namespace Nix.Features.Query;

internal sealed record GetMyDay(WorkspaceId Workspace, string? Date, string? TimeZone, string? Widgets)
    : IQuery<Result<MyDayResponse>>;

internal sealed record DaySectionFailure(string Widget, string Code);
internal sealed record MyDayResponse(
    Guid WorkspaceId, string Date, string TimeZone,
    WorkspaceQueryResponse? Tasks, WorkspaceQueryResponse? Habits, WorkspaceQueryResponse? Upcoming,
    WorkspaceCalendarResponse? Schedule, IReadOnlyList<DaySectionFailure> Unavailable);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetMyDayHandler(
    NixDispatcher dispatcher,
    IPermissionResolver permissions,
    IWorkspaceLocks locks,
    IWorkspaceReadValidation validation,
    IIsolatedUnitOfWork isolated,
    INixSessionContextAccessor session,
    CredentialSessionContext credential) : IQueryHandler<GetMyDay, Result<MyDayResponse>>
{
    private const int RowLimit = 500;
    private const string DayFormat = "yyyy-MM-dd";

    public async ValueTask<Result<MyDayResponse>> HandleAsync(GetMyDay query, CancellationToken cancellationToken)
    {
        if (query.Widgets is not { Length: > 0 and <= 64 } || query.TimeZone is not { Length: > 0 and <= 128 }
            || DateTimeZoneProviders.Tzdb.GetZoneOrNull(query.TimeZone) is null
            || !DateOnly.TryParseExact(query.Date, DayFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var today)
            || today > DateOnly.MaxValue.AddDays(-8))
        {
            return Invalid();
        }

        var widgets = query.Widgets.Split(',');
        if (widgets.Length > 4 || widgets.Distinct(StringComparer.Ordinal).Count() != widgets.Length
            || widgets.Any(static w => w is not ("tasks" or "habits" or "upcoming" or "schedule")))
        {
            return Invalid();
        }

        var id = query.Workspace;
        var gate = await locks.GetStateAsync(id, cancellationToken).ConfigureAwait(false);
        if (gate.Closed || !await permissions.CanReadWorkspaceAsync(id, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        List<DaySectionFailure> failed = [];
        WorkspaceQueryResponse? tasks = null;
        WorkspaceQueryResponse? habits = null;
        WorkspaceQueryResponse? upcoming = null;
        WorkspaceCalendarResponse? schedule = null;
        foreach (var widget in widgets)
        {
            if (widget == "schedule")
            {
                var calendar = await CalendarAsync(new(id, query.Date, query.Date), cancellationToken).ConfigureAwait(false);
                if (calendar.IsFailure)
                {
                    if (calendar.Error.Code == QueryEndpoints.WorkspaceNotFoundCode)
                    {
                        return Missing();
                    }

                    failed.Add(new(widget, QueryEndpoints.CouldNotRunCode));
                    continue;
                }

                schedule = GetWorkspaceCalendarEndpoint.Map(id.Value, query.Date, query.Date, calendar.Value);
                continue;
            }

            // The exact workspace query uses the existing scoped concurrency gate,
            // permission filter, time limit and database savepoint for each section.
            var rows = await dispatcher.QueryAsync<RunWorkspaceQuery, Result<WorkspaceQueryResults>>(
                new(Input(id, widget, today), RowLimit), cancellationToken).ConfigureAwait(false);
            if (rows.IsFailure)
            {
                if (rows.Error.Code is not (QueryEndpoints.TimedOutCode or QueryEndpoints.CouldNotRunCode
                    or QueryEndpoints.TooManyInFlightCode))
                {
                    return Result.Failure<MyDayResponse>(rows.Error);
                }

                failed.Add(new(widget, rows.Error.Code));
                continue;
            }

            var result = QueryMapping.ToResponse(id.Value, rows.Value);
            switch (widget)
            {
                case "tasks": tasks = result; break;
                case "habits": habits = result; break;
                case "upcoming": upcoming = result; break;
            }
        }

        if (gate != await locks.GetStateAsync(id, cancellationToken).ConfigureAwait(false)
            || !await validation.RecheckAsync(id, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        return Result.Success(new MyDayResponse(id.Value, query.Date, query.TimeZone,
            tasks, habits, upcoming, schedule, failed));
    }

    private static WorkspaceQueryInput Input(WorkspaceId id, string widget, DateOnly day)
    {
        FilterRule incomplete = new("$done", "equals", "false");
        return new(id, null, true, null, widget switch
        {
            "habits" => [new("$habit", "equals", "true")],
            "upcoming" => [
                incomplete,
                new("due_date", "on-or-after", day.AddDays(1).ToString(DayFormat, CultureInfo.InvariantCulture)),
                new("due_date", "before", day.AddDays(8).ToString(DayFormat, CultureInfo.InvariantCulture)),
            ],
            "tasks" => [
                incomplete,
                FilterRule.Group([new("due_date", "before", "today"), new("due_date", "on", "today")]),
            ],
            _ => throw new InvalidOperationException("Unknown dashboard section."),
        }, widget == "habits" ? null : "due_date", false, null, [], day.ToString(DayFormat, CultureInfo.InvariantCulture));
    }

    private async Task<Result<WorkspaceCalendarResults>> CalendarAsync(GetWorkspaceCalendar request, CancellationToken cancellationToken)
    {
        // The calendar can fail independently. Keep its read in a separate tenant
        // transaction with the same session-specific unlocks as the caller.
        var who = session.Current ?? throw new InvalidOperationException("A session is required.");
        try
        {
            return await isolated.RunAsync<Result<WorkspaceCalendarResults>>(who, async (services, stop) =>
            {
                if (credential.CredentialId is { } browser)
                {
                    services.GetRequiredService<CredentialSessionContext>().Set(browser);
                }

                var result = await services.GetRequiredService<NixDispatcher>()
                    .QueryAsync<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>>(request, stop).ConfigureAwait(false);
                if (!result.IsFailure && !await services.GetRequiredService<IWorkspaceReadValidation>()
                    .RecheckAsync(request.WorkspaceId, stop).ConfigureAwait(false))
                {
                    return new(Result.Failure<WorkspaceCalendarResults>(CalendarErrors.WorkspaceNotFound("Workspace is unavailable.")), false);
                }

                return new(result, false);
            }, cancellationToken).ConfigureAwait(false);
        }
        catch (System.Data.Common.DbException) when (!cancellationToken.IsCancellationRequested)
        {
            return Result.Failure<WorkspaceCalendarResults>(QueryErrors.CouldNotRun("Calendar unavailable."));
        }
    }

    private static Result<MyDayResponse> Invalid() => Result.Failure<MyDayResponse>(
        QueryErrors.InvalidRequest("Use a local date, a known time zone and distinct tasks, habits, upcoming or schedule widgets."));

    private static Result<MyDayResponse> Missing() => Result.Failure<MyDayResponse>(
        ItemErrors.WorkspaceNotFound("Workspace is unavailable."));
}

internal static class MyDayEndpoint
{
    internal static async Task<Results<Ok<MyDayResponse>, ProblemHttpResult>> Handle(
        Guid workspaceId, string? date, string? timeZone, string? widgets,
        HttpContext context, [FromServices] NixDispatcher dispatcher)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await dispatcher.QueryAsync<GetMyDay, Result<MyDayResponse>>(
            new(WorkspaceId.From(workspaceId), date, timeZone, widgets), context.RequestAborted).ConfigureAwait(false);
        return result.Match<Results<Ok<MyDayResponse>, ProblemHttpResult>>(
            static value => TypedResults.Ok(value),
            error => TypedResults.Problem(QueryEndpoints.Problem(context, error)));
    }
}
