using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Habits;
using Nix.Domain.Items;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Features.Items;
using Nix.Features.Workspaces;
using Nix.Messaging;
using Nix.Persistence.Items;

namespace Nix.Features.Habits;

internal sealed record GetHabitTrackers(WorkspaceId WorkspaceId, string? Ids, DateOnly? From, DateOnly? To)
    : IQuery<Result<HabitTrackersResponse>>;

internal sealed record HabitTrackerEntry(Guid HabitId, HabitTrackerResponse? Tracker, string? Error);
internal sealed record HabitTrackersResponse(IReadOnlyList<HabitTrackerEntry> Entries);

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by scoped dependency injection.")]
internal sealed class GetHabitTrackersHandler(
    IPermissionResolver permissions, IWorkspaceReadValidation validation, HabitReadStore store, TimeProvider clock)
    : IQueryHandler<GetHabitTrackers, Result<HabitTrackersResponse>>
{
    private const int MaximumTrackerDays = 3660;

    public async ValueTask<Result<HabitTrackersResponse>> HandleAsync(
        GetHabitTrackers query, CancellationToken cancellationToken)
    {
        var workspace = query.WorkspaceId;
        var ids = NavigationIds.Parse(query.Ids);
        if (ids is null || query.From is not { } start || query.To is not { } end
            || end < start || end.DayNumber - start.DayNumber >= 366
            || ids.Length * (end.DayNumber - start.DayNumber + 1) > MaximumTrackerDays)
        {
            return Result.Failure<HabitTrackersResponse>(new NixError(
                "habits.invalid_range", "Supply 1 to 50 habit ids, up to 366 days and at most 3,660 total tracker days."));
        }

        if (!await permissions.CanReadWorkspaceAsync(workspace, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        var unique = ids.Distinct().ToArray();
        var parents = await store.VisibleAsync(workspace, unique, cancellationToken).ConfigureAwait(false);
        var configured = parents.Values.Where(row => HabitSettings.Read(row.Properties) is not null).Select(row => row.Id);
        var children = await store.ChildrenAsync(
            workspace, configured, HabitTrackerHandler.MaximumChildren + 1, cancellationToken).ConfigureAwait(false);
        var now = clock.GetUtcNow();
        var results = new Dictionary<ItemId, HabitTrackerEntry>();
        foreach (var id in unique)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!parents.TryGetValue(id, out var parent))
            {
                results[id] = Unavailable(id);
                continue;
            }

            var settings = HabitSettings.Read(parent.Properties);
            if (settings is null)
            {
                results[id] = new HabitTrackerEntry(id.Value, null, HabitTrackerHandler.HasProperty(parent, "$habit_frequency")
                    ? "habits.invalid_settings" : "habits.not_configured");
                continue;
            }

            var rows = children[id];
            if (rows.Count() > HabitTrackerHandler.MaximumChildren)
            {
                results[id] = new HabitTrackerEntry(id.Value, null, "habits.history_limit");
                continue;
            }

            var value = HabitTrackerHandler.Project(parent, settings, start, end, settings.Today(now),
                rows.Where(row => row.Properties is not null).Select(row => (row.Id, row.Properties)));
            results[id] = value.IsFailure
                ? new HabitTrackerEntry(id.Value, null, value.Error.Code)
                : new HabitTrackerEntry(id.Value, value.Value, null);
        }

        var current = await store.VisibleAsync(workspace, unique, cancellationToken).ConfigureAwait(false);
        if (!await validation.RecheckAsync(workspace, cancellationToken).ConfigureAwait(false))
        {
            return Missing();
        }

        return Result.Success(new HabitTrackersResponse(
            [.. ids.Select(id => current.TryGetValue(id, out var latest) && parents.TryGetValue(id, out var previous)
                && latest.ParentId == previous.ParentId && latest.Properties == previous.Properties
                ? results[id] : Unavailable(id))]));
    }

    private static HabitTrackerEntry Unavailable(ItemId id) => new(id.Value, null, "unavailable");

    private static Result<HabitTrackersResponse> Missing() =>
        Result.Failure<HabitTrackersResponse>(WorkspaceErrors.NotFound());
}

internal static class GetHabitTrackersEndpoint
{
    internal static async Task<Results<Ok<HabitTrackersResponse>, ProblemHttpResult>> Handle(
        Guid workspaceId, HttpContext context, [FromServices] NixDispatcher dispatcher,
        string? ids = null, DateOnly? from = null, DateOnly? to = null)
    {
        var result = await dispatcher.QueryAsync<GetHabitTrackers, Result<HabitTrackersResponse>>(
            new GetHabitTrackers(WorkspaceId.From(workspaceId), ids, from, to), context.RequestAborted).ConfigureAwait(false);
        context.Response.Headers.CacheControl = "private, no-store";
        return result.Match<Results<Ok<HabitTrackersResponse>, ProblemHttpResult>>(
            response => TypedResults.Ok(response), error => HabitTrackerEndpoints.Problem(context, error));
    }
}
