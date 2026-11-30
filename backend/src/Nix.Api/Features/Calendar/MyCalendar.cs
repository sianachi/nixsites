using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Workspaces;

namespace Nix.Features.Calendar;

/// <summary>Reads the calendars of every workspace the caller belongs to as one set of dated entries.</summary>
/// <param name="From">The first day to include, as <c>yyyy-MM-dd</c>.</param>
/// <param name="To">The last day to include, as <c>yyyy-MM-dd</c>.</param>
public sealed record GetMyCalendar(string From, string To) : IQuery<Result<MyCalendarResults>>;

/// <summary>A calendar row and the workspace it came from.</summary>
public sealed record MyCalendarRow(WorkspaceId WorkspaceId, string WorkspaceName, CalendarRow Row);

/// <summary>What the merged read found.</summary>
/// <param name="Entries">At most <see cref="GetMyCalendarHandler.MaximumEntries"/> rows, earliest first.</param>
/// <param name="EntriesTruncated">Whether any ceiling cut the answer short.</param>
/// <param name="SeriesTruncated">Whether any workspace had more repeating series than it expanded.</param>
public sealed record MyCalendarResults(IReadOnlyList<MyCalendarRow> Entries, bool EntriesTruncated, bool SeriesTruncated);

/// <summary>
/// Merges the per-workspace calendar read across the caller's workspaces. Each workspace goes
/// through <see cref="GetWorkspaceCalendarHandler"/> itself, so permission, lock and sharing rules
/// are that read's rather than a copy of them; a workspace that read refuses contributes nothing.
/// </summary>
public sealed class GetMyCalendarHandler(
    IQueryHandler<ListWorkspaces, IReadOnlyList<WorkspaceSnapshot>> workspaces,
    IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>> calendar)
    : IQueryHandler<GetMyCalendar, Result<MyCalendarResults>>
{
    /// <summary>The overall entry ceiling, the workspace read's own.</summary>
    public const int MaximumEntries = GetWorkspaceCalendarHandler.MaximumEntries;

    /// <summary>The most workspaces one read visits.</summary>
    /// <remarks>
    /// shortcut: the newest 25 member workspaces are read, one after another; more are reported
    /// through the truncated flag. Upgrade with a per-workspace pick or a parallel read when
    /// someone belongs to more.
    /// </remarks>
    public const int MaximumWorkspaces = 25;

    /// <summary>Reads the merged calendar.</summary>
    public async ValueTask<Result<MyCalendarResults>> HandleAsync(GetMyCalendar query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);

        if (!GetWorkspaceCalendarHandler.TryReadWindow(query.From, query.To, out _, out _, out var problem))
        {
            return Result.Failure<MyCalendarResults>(CalendarErrors.InvalidWindow(problem));
        }

        // The list also carries workspaces with only a pending invitation, which the calendar read
        // refuses; page past them so they do not take one of the slots.
        var listed = new List<WorkspaceSnapshot>();
        DateTimeOffset? afterCreatedAt = null;
        WorkspaceId? afterId = null;
        while (listed.Count <= MaximumWorkspaces)
        {
            var page = await workspaces
                .HandleAsync(new ListWorkspaces(afterCreatedAt, afterId, MaximumWorkspaces + 1), cancellationToken)
                .ConfigureAwait(false);
            listed.AddRange(page.Where(workspace => workspace.PendingInvitationId is null));
            if (page.Count < MaximumWorkspaces + 1)
            {
                break;
            }

            afterCreatedAt = page[^1].CreatedAt;
            afterId = page[^1].Id;
        }

        var truncated = listed.Count > MaximumWorkspaces;
        var seriesTruncated = false;
        var rows = new List<MyCalendarRow>();

        // A closed (password-locked, not unlocked) workspace arrives stripped; skip it before any read.
        foreach (var workspace in listed.Take(MaximumWorkspaces).Where(workspace => !workspace.Closed))
        {
            var read = await calendar
                .HandleAsync(new GetWorkspaceCalendar(workspace.Id, query.From, query.To), cancellationToken)
                .ConfigureAwait(false);
            if (read.IsFailure)
            {
                continue;
            }

            truncated |= read.Value.EntriesTruncated;
            seriesTruncated |= read.Value.SeriesTruncated;
            // A workspace with daily notes switched off hides them on its own Calendar; do the same here.
            rows.AddRange(read.Value.Entries
                .Where(row => workspace.CanUseDailyNotes || row.Entry.DateProperty != "$daily")
                .Select(row => new MyCalendarRow(workspace.Id, workspace.Name, row)));
        }

        // Stable, so equal days keep workspace order.
        var merged = rows.OrderBy(row => row.Row.Entry.Value, StringComparer.Ordinal).ToList();
        if (merged.Count > MaximumEntries)
        {
            merged.RemoveRange(MaximumEntries, merged.Count - MaximumEntries);
            truncated = true;
        }

        return Result.Success(new MyCalendarResults(merged, truncated, seriesTruncated));
    }
}

/// <summary>One merged entry: the workspace read's entry plus where it came from.</summary>
internal sealed record MyCalendarEntryResponse(Guid WorkspaceId, string WorkspaceName, CalendarEntryResponse Entry);

/// <summary>The caller's calendars across workspaces, as one window.</summary>
internal sealed record MyCalendarResponse(
    string From,
    string To,
    IReadOnlyList<MyCalendarEntryResponse> Entries,
    int EntryLimit,
    bool EntriesTruncated,
    bool SeriesTruncated);

/// <summary>Route handler for the cross-workspace calendar.</summary>
internal static class GetMyCalendarEndpoint
{
    internal static async Task<Results<Ok<MyCalendarResponse>, ProblemHttpResult>> Handle(
        string? from,
        string? to,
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
            .QueryAsync<GetMyCalendar, Result<MyCalendarResults>>(new GetMyCalendar(from, to), httpContext.RequestAborted)
            .ConfigureAwait(false);
        if (result.IsFailure)
        {
            return TypedResults.Problem(CalendarEndpoints.Problem(httpContext, result.Error));
        }

        var found = result.Value;
        var entries = found.Entries
            .Select(item => new MyCalendarEntryResponse(
                item.WorkspaceId.Value,
                item.WorkspaceName,
                CalendarMapping.ToEntryResponses([item.Row])[0]))
            .ToList();
        return TypedResults.Ok(new MyCalendarResponse(
            from, to, entries, GetMyCalendarHandler.MaximumEntries, found.EntriesTruncated, found.SeriesTruncated));
    }
}
