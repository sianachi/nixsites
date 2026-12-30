using System.Globalization;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Calendar;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Messaging;
using NodaTime;
using NodaTime.Text;

namespace Nix.Features.Calendar;

/// <summary>Finds the earliest stretches of free working time in a workspace's calendar.</summary>
/// <param name="WorkspaceId">The workspace to read.</param>
/// <param name="From">The first day to search, as <c>yyyy-MM-dd</c> in the owner's zone.</param>
/// <param name="To">The last day to search, as <c>yyyy-MM-dd</c>.</param>
/// <param name="DurationMinutes">How long the slot must be.</param>
/// <param name="DayStart">The working day's start, as <c>HH:mm</c>.</param>
/// <param name="DayEnd">The working day's end, as <c>HH:mm</c>.</param>
/// <param name="Breaks">Daily breaks to keep free of slots, as comma-separated <c>HH:mm-HH:mm</c> windows (at most 5).</param>
/// <param name="IncludeSourceIds">Request the calendar contributors for a bounded disclosure check.</param>
public sealed record FindFreeSlots(
    WorkspaceId WorkspaceId,
    string From,
    string To,
    int DurationMinutes,
    string DayStart,
    string DayEnd,
    string? Breaks = null,
    bool IncludeSourceIds = false) : IQuery<Result<FreeSlotResults>>;

/// <summary>One free stretch, as RFC 9557 timestamps in the owner's zone (the form items store).</summary>
public sealed record FreeSlot(string Start, string End);

/// <summary>What a free-time search found.</summary>
/// <param name="TimeZone">The owner's zone the days and hours were read in.</param>
/// <param name="Slots">Up to <see cref="FreeSlotFinder.MaximumSlots"/> slots, earliest first.</param>
/// <param name="EntriesTruncated">
/// Whether the calendar read hit its entry ceiling, so some busy time may be missing.
/// </param>
/// <param name="SourceItemIds">All visible item and container IDs for this read, only on request
/// and when the complete set fits the disclosure limit. Missing means unverifiable.</param>
public sealed record FreeSlotResults(
    string TimeZone,
    int DurationMinutes,
    IReadOnlyList<FreeSlot> Slots,
    bool EntriesTruncated,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<Guid>? SourceItemIds = null);

/// <summary>
/// The free-slot rules, ported from the calendar view's <c>schedule-slot.ts</c> so both agree; a
/// shared fixture file (<c>packages/view-compute/fixtures/free-slots.json</c>) is replayed through both.
/// </summary>
public static class FreeSlotFinder
{
    /// <summary>The most slots one search returns.</summary>
    public const int MaximumSlots = 20;

    /// <summary>How long an entry with no end lasts, as in the view.</summary>
    public const int DefaultEntryMinutes = 60;

    /// <summary>Finds up to <see cref="MaximumSlots"/> slots, earliest first.</summary>
    /// <remarks>
    /// shortcut: only timed entries (RFC 9557 values) block; all-day dates do not, as in the view,
    /// because they are drawn above the hour grid. Add all-day blocking when the view does.
    /// Repeating series block only their stored occurrence, because generated occurrences are
    /// date-only; upgrade when the recurrence merge carries the anchor's time.
    /// Working days are Monday to Friday, as in the view.
    /// </remarks>
    public static IReadOnlyList<(Instant Start, Instant End)> Find(
        IEnumerable<CalendarEntry> entries,
        DateOnly from,
        DateOnly to,
        TimeSpan duration,
        TimeOnly dayStart,
        TimeOnly dayEnd,
        DateTimeZone zone,
        Instant now,
        IReadOnlyList<(TimeOnly Start, TimeOnly End)>? breaks = null)
    {
        ArgumentNullException.ThrowIfNull(entries);
        ArgumentNullException.ThrowIfNull(zone);

        var busy = entries
            .Select(Busy)
            .Where(span => span is not null)
            .Select(span => span!.Value)
            .Where(span => span.End > span.Start)
            .OrderBy(span => span.Start)
            .ToList();

        var windows = new List<(Instant Start, Instant End)>();
        for (var day = from; day <= to; day = day.AddDays(1))
        {
            if (day.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)
            {
                continue;
            }

            windows.Add((At(zone, day, dayStart), At(zone, day, dayEnd)));
            foreach (var pause in breaks ?? [])
            {
                busy.Add((At(zone, day, pause.Start), At(zone, day, pause.End)));
            }
        }

        busy.Sort((a, b) => a.Start.CompareTo(b.Start));

        var slots = new List<(Instant Start, Instant End)>();
        var notBefore = NextHalfHour(now, zone);
        var length = Duration.FromTimeSpan(duration);
        while (slots.Count < MaximumSlots && Next(windows, busy, length, notBefore) is { } slot)
        {
            slots.Add(slot);
            notBefore = slot.End;
        }

        return slots;
    }

    /// <summary>The RFC 9557 form items store a timestamp in.</summary>
    public static string Format(Instant at, DateTimeZone zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        return ZonedDateTimePattern.CreateWithInvariantCulture("uuuu'-'MM'-'dd'T'HH':'mm':'sso<+HH:mm>'['z']'", DateTimeZoneProviders.Tzdb)
            .Format(at.InZone(zone));
    }

    private static Instant At(DateTimeZone zone, DateOnly day, TimeOnly time) =>
        zone.AtLeniently(LocalDateTime.FromDateTime(day.ToDateTime(time))).ToInstant();

    /// <summary>The next half hour at or after <paramref name="now"/>, so a slot never starts at 10:07.</summary>
    private static Instant NextHalfHour(Instant now, DateTimeZone zone)
    {
        var local = now.InZone(zone).LocalDateTime;
        var floor = local.Date.At(new LocalTime(local.Hour, local.Minute));
        var rounded = local.Minute is 0 or 30
            ? floor
            : local.Date.At(new LocalTime(local.Hour, 0)).PlusMinutes(local.Minute < 30 ? 30 : 60);
        return zone.AtLeniently(rounded).ToInstant();
    }

    /// <summary>A timed entry's span, or null for an all-day or unreadable one.</summary>
    private static (Instant Start, Instant End)? Busy(CalendarEntry entry)
    {
        if (ReadStamp(entry.Value) is not { } start)
        {
            return null;
        }

        var end = entry.EndValue is null ? null : ReadStamp(entry.EndValue);
        var endAt = end ?? start.Plus(Duration.FromMinutes(DefaultEntryMinutes));
        return (start, endAt < start ? start : endAt);
    }

    /// <summary>Reads <c>moment[Zone]</c>; a value with no known zone is not a timestamp, as in the view.</summary>
    private static Instant? ReadStamp(string value)
    {
        var open = value.LastIndexOf('[');
        if (open <= 0 || !value.EndsWith(']')
            || DateTimeZoneProviders.Tzdb.GetZoneOrNull(value[(open + 1)..^1]) is null
            || !DateTimeOffset.TryParse(value[..open], CultureInfo.InvariantCulture, DateTimeStyles.None, out var moment))
        {
            return null;
        }

        return Instant.FromDateTimeOffset(moment);
    }

    /// <summary>The first slot of <paramref name="length"/> inside a window, clear of every busy span.</summary>
    private static (Instant Start, Instant End)? Next(
        List<(Instant Start, Instant End)> windows,
        List<(Instant Start, Instant End)> busy,
        Duration length,
        Instant notBefore)
    {
        foreach (var window in windows.OrderBy(w => w.Start))
        {
            var cursor = window.Start > notBefore ? window.Start : notBefore;
            foreach (var span in busy)
            {
                if (cursor + length <= window.End && span.Start >= cursor + length)
                {
                    break;
                }

                if (span.End > cursor && span.Start < cursor + length)
                {
                    cursor = span.End > cursor ? span.End : cursor;
                }
            }

            if (cursor + length <= window.End)
            {
                return (cursor, cursor + length);
            }
        }

        return null;
    }
}

/// <summary>Reads the calendar through its own handler, so permissions, locks and ceilings are the calendar's.</summary>
public sealed class FindFreeSlotsHandler(
    IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>> calendar,
    TimeProvider clock,
    IPrincipalPreferencesStore preferences,
    INixSessionContextAccessor session)
    : IQueryHandler<FindFreeSlots, Result<FreeSlotResults>>
{
    /// <summary>The widest search window, in days; it keeps the busy read well inside the entry ceiling.</summary>
    public const int MaximumWindowDays = 60;

    /// <summary>The longest slot that can be asked for, in minutes.</summary>
    public const int MaximumDurationMinutes = 480;

    /// <summary>Finds the slots.</summary>
    public async ValueTask<Result<FreeSlotResults>> HandleAsync(FindFreeSlots query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);

        if (!DateOnly.TryParseExact(query.From, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from)
            || !DateOnly.TryParseExact(query.To, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to)
            || to < from
            || to.DayNumber - from.DayNumber + 1 > MaximumWindowDays)
        {
            return Refuse($"'from' and 'to' must be yyyy-MM-dd, in order, at most {MaximumWindowDays} days apart.");
        }

        if (query.DurationMinutes is < 5 or > MaximumDurationMinutes)
        {
            return Refuse($"'durationMinutes' must be between 5 and {MaximumDurationMinutes}.");
        }

        if (!TimeOnly.TryParseExact(query.DayStart, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dayStart)
            || !TimeOnly.TryParseExact(query.DayEnd, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dayEnd)
            || dayEnd <= dayStart)
        {
            return Refuse("'dayStart' and 'dayEnd' must be HH:mm, with dayStart earlier.");
        }

        if (ParseBreaks(query.Breaks) is not { } breaks)
        {
            return Refuse($"'breaks' must be at most {MaximumBreaks} comma-separated HH:mm-HH:mm windows, each start earlier than its end.");
        }

        // shortcut: entries starting more than a day before 'from' are not read, so a long timed
        // entry that began earlier is missed; upgrade by matching on the end value in the calendar read.
        // One day either side: the calendar windows by the date written in the stored zone, the
        // owner reads in theirs, so a moment near midnight can fall on a neighbouring day.
        var read = await calendar
            .HandleAsync(
                new GetWorkspaceCalendar(
                    query.WorkspaceId,
                    from.AddDays(-1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    to.AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)),
                cancellationToken)
            .ConfigureAwait(false);
        if (read.IsFailure)
        {
            return Result.Failure<FreeSlotResults>(read.Error);
        }

        var zone = DateTimeZone.Utc;
        if (session.Current is { } context
            && await preferences.FindAsync(context.TenantId, context.PrincipalId, cancellationToken).ConfigureAwait(false) is { } stored
            && DateTimeZoneProviders.Tzdb.GetZoneOrNull(stored.TimeZone) is { } preferred)
        {
            zone = preferred;
        }

        var slots = FreeSlotFinder.Find(
            read.Value.Entries.Select(row => row.Entry),
            from,
            to,
            TimeSpan.FromMinutes(query.DurationMinutes),
            dayStart,
            dayEnd,
            zone,
            Instant.FromDateTimeOffset(clock.GetUtcNow()),
            breaks);

        // Use the same permission-filtered rows as the computation. A later calendar read
        // could omit an entry that changed, moved or became protected in between.
        Guid[]? sources = null;
        if (query.IncludeSourceIds && !read.Value.EntriesTruncated && !read.Value.SeriesTruncated)
        {
            const int maximumSources = 25;
            var distinct = read.Value.Entries
                .SelectMany(row => new[] { row.Entry.ItemId.Value, row.Entry.ContainerId.Value })
                .Distinct()
                .Take(maximumSources + 1)
                .ToArray();
            if (distinct.Length <= maximumSources)
            {
                sources = distinct;
            }
        }

        return Result.Success(new FreeSlotResults(
            zone.Id,
            query.DurationMinutes,
            [.. slots.Select(slot => new FreeSlot(FreeSlotFinder.Format(slot.Start, zone), FreeSlotFinder.Format(slot.End, zone)))],
            read.Value.EntriesTruncated,
            sources));
    }

    /// <summary>The most daily breaks one search takes.</summary>
    public const int MaximumBreaks = 5;

    /// <summary>Reads <c>12:30-13:15,15:00-15:15</c>; null when malformed.</summary>
    private static List<(TimeOnly Start, TimeOnly End)>? ParseBreaks(string? text)
    {
        var breaks = new List<(TimeOnly, TimeOnly)>();
        if (string.IsNullOrWhiteSpace(text))
        {
            return breaks;
        }

        var parts = text.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length > MaximumBreaks)
        {
            return null;
        }

        foreach (var part in parts)
        {
            var bounds = part.Split('-', StringSplitOptions.TrimEntries);
            if (bounds.Length != 2
                || !TimeOnly.TryParseExact(bounds[0], "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)
                || !TimeOnly.TryParseExact(bounds[1], "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var end)
                || end <= start)
            {
                return null;
            }

            breaks.Add((start, end));
        }

        return breaks;
    }

    private static Result<FreeSlotResults> Refuse(string detail) =>
        Result.Failure<FreeSlotResults>(CalendarErrors.InvalidWindow(detail));
}

/// <summary>Route handler for the free-slot search.</summary>
internal static class FindFreeSlotsEndpoint
{
    internal static async Task<Results<Ok<FreeSlotResults>, ProblemHttpResult>> Handle(
        Guid workspaceId,
        string? from,
        string? to,
        int? durationMinutes,
        string? dayStart,
        string? dayEnd,
        string? breaks,
        bool? includeSourceIds,
        HttpContext httpContext,
        [FromServices] NixDispatcher dispatcher)
    {
        if (string.IsNullOrEmpty(from) || string.IsNullOrEmpty(to))
        {
            return TypedResults.Problem(CalendarEndpoints.Problem(
                httpContext,
                CalendarErrors.InvalidWindow("Both 'from' and 'to' are required, as yyyy-MM-dd.")));
        }

        var result = await dispatcher
            .QueryAsync<FindFreeSlots, Result<FreeSlotResults>>(
                new FindFreeSlots(
                    WorkspaceId.From(workspaceId),
                    from,
                    to,
                    durationMinutes ?? 60,
                    dayStart ?? "09:00",
                    dayEnd ?? "17:00",
                    breaks,
                    includeSourceIds == true),
                httpContext.RequestAborted)
            .ConfigureAwait(false);

        return result.IsFailure
            ? TypedResults.Problem(CalendarEndpoints.Problem(httpContext, result.Error))
            : TypedResults.Ok(result.Value);
    }
}
