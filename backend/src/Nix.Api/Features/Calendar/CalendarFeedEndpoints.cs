using System.Globalization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Domain.Primitives;
using Nix.Domain.Tenancy;
using Nix.Errors;
using Nix.Http;
using Nix.Messaging;
using Nix.Persistence.Calendar;
using Nix.Persistence.Workspaces;

namespace Nix.Features.Calendar;

/// <summary>A person's calendar feed for one workspace.</summary>
/// <param name="Active">Whether a live feed exists.</param>
/// <param name="CreatedAt">When it was made, or null without one.</param>
/// <param name="Url">The feed address; present only in the answer to creating it, because only a hash is kept.</param>
internal sealed record CalendarFeedResponse(bool Active, DateTimeOffset? CreatedAt, string? Url);

/// <summary>
/// [SEC] A read-only iCalendar feed of one workspace's calendar, for the person's own calendar app.
/// The address holds a random secret; the feed reads as the person who made it and is re-checked on
/// every request (membership, workspace state, password closure, item locks), and every way it can
/// be dead answers the same bare 404.
/// </summary>
internal static class CalendarFeedEndpoints
{
    private const int DaysBack = 30;
    private const int DaysAhead = 90;

    internal static IEndpointRouteBuilder MapCalendarFeedEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var feed = endpoints.MapGroup("/api/v1/workspaces/{workspaceId:guid}/calendar-feed").WithTags("Calendar");
        feed.MapGet("", Get)
            .WithName("GetCalendarFeed")
            .WithSummary("Whether the caller has a live calendar feed for the workspace")
            .Produces<CalendarFeedResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound);
        feed.MapPost("", Create)
            .WithName("CreateCalendarFeed")
            .WithSummary("Make the caller's calendar feed for the workspace, replacing any earlier one")
            .WithDescription(
                "Returns the feed address once. It carries a secret, serves titles and times only "
                + "(the next 90 days and the past 30), and reads as the caller: losing access to the "
                + "workspace ends it.")
            .Produces<CalendarFeedResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);
        feed.MapDelete("", Revoke)
            .WithName("RevokeCalendarFeed")
            .WithSummary("Revoke the caller's calendar feed for the workspace")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireRateLimiting(RateLimitRefusal.WritesPolicyName);

        // Anonymous, outside /api/v1 and the unit of work, like public links; not part of the described API.
        endpoints.MapGet("/public/v1/calendar/{token}.ics", Read)
            .ExcludeFromDescription()
            .RequireRateLimiting(RateLimitRefusal.PublicLinksPolicyName);
        return endpoints;
    }

    private static async Task<Results<Ok<CalendarFeedResponse>, ProblemHttpResult>> Get(
        Guid workspaceId, HttpContext http, [FromServices] CalendarFeedStore store, [FromServices] INixSessionContextAccessor sessions,
        [FromServices] IPermissionResolver permissions, [FromServices] WorkspaceAdministrationStore workspaces)
    {
        if (await Visible(workspaceId, http, permissions, workspaces).ConfigureAwait(false) is not { } workspace)
        {
            return NotFound(http);
        }

        var who = sessions.Current!.Value;
        var createdAt = await store.CreatedAtAsync(who.TenantId, who.PrincipalId, workspace, http.RequestAborted).ConfigureAwait(false);
        return TypedResults.Ok(new CalendarFeedResponse(createdAt is not null, createdAt, null));
    }

    private static async Task<Results<Ok<CalendarFeedResponse>, ProblemHttpResult>> Create(
        Guid workspaceId, HttpContext http, [FromServices] CalendarFeedStore store, [FromServices] INixSessionContextAccessor sessions,
        [FromServices] IPermissionResolver permissions, [FromServices] WorkspaceAdministrationStore workspaces, [FromServices] TimeProvider clock)
    {
        if (await Visible(workspaceId, http, permissions, workspaces).ConfigureAwait(false) is not { } workspace)
        {
            return NotFound(http);
        }

        var who = sessions.Current!.Value;
        var secret = await store.CreateAsync(who.TenantId, who.PrincipalId, workspace, http.RequestAborted).ConfigureAwait(false);
        return secret is null
            ? TypedResults.Problem(ApiProblem.Create(http, 500, "calendar.feed_failed", "Calendar feed", "The feed could not be made."))
            : TypedResults.Ok(new CalendarFeedResponse(
                true, clock.GetUtcNow(), $"{http.Request.Scheme}://{http.Request.Host}/public/v1/calendar/{secret}.ics"));
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> Revoke(
        Guid workspaceId, HttpContext http, [FromServices] CalendarFeedStore store, [FromServices] INixSessionContextAccessor sessions)
    {
        // No visibility check: someone who lost the workspace must still be able to end their own feed.
        var who = sessions.Current!.Value;
        return await store.RevokeAsync(who.TenantId, who.PrincipalId, WorkspaceId.From(workspaceId), http.RequestAborted).ConfigureAwait(false)
            ? TypedResults.NoContent()
            : NotFound(http);
    }

    private static async Task<IResult> Read(
        string token,
        HttpContext http,
        [FromServices] CalendarFeedStore store,
        [FromServices] WorkspaceAdministrationStore workspaces,
        [FromServices] IPermissionResolver permissions,
        [FromServices] INixSessionContextAccessor sessions,
        [FromServices] IQueryHandler<GetWorkspaceCalendar, Result<WorkspaceCalendarResults>> calendar,
        [FromServices] TimeProvider clock)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        http.Response.Headers["X-Robots-Tag"] = "noindex";
        http.Response.Headers.XContentTypeOptions = "nosniff";

        var ct = http.RequestAborted;
        if (await store.ResolveAsync(token, ct).ConfigureAwait(false) is not { } workspace
            || !await StillReadable(workspace, store, permissions, sessions, ct).ConfigureAwait(false)
            || await workspaces.FindForResponseAsync(workspace, ct).ConfigureAwait(false) is not { Closed: false }
            || await calendar.HandleAsync(Window(workspace, clock.GetUtcNow()), ct).ConfigureAwait(false) is not { IsSuccess: true } read)
        {
            // An empty text body, so status-code pages add no problem document that would echo the secret path.
            return TypedResults.Text(string.Empty, "text/plain", System.Text.Encoding.UTF8, StatusCodes.Status404NotFound);
        }

        // Short, and private so no shared cache keeps a person's schedule.
        http.Response.Headers.CacheControl = "private, max-age=300";
        return TypedResults.Text(CalendarFeedIcs.Render(read.Value.Entries, clock.GetUtcNow()), "text/calendar; charset=utf-8");
    }

    // Losing read access ends the feed for good; a password-closed workspace (checked next) only pauses it.
    private static async Task<bool> StillReadable(
        WorkspaceId workspace, CalendarFeedStore store, IPermissionResolver permissions, INixSessionContextAccessor sessions, CancellationToken ct)
    {
        if ((await permissions.ReadableWorkspacesAsync(ct).ConfigureAwait(false)).Contains(workspace))
        {
            return true;
        }

        var who = sessions.Current!.Value;
        await store.RevokeAsync(who.TenantId, who.PrincipalId, workspace, ct).ConfigureAwait(false);
        return false;
    }

    private static GetWorkspaceCalendar Window(WorkspaceId workspace, DateTimeOffset now)
    {
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        return new GetWorkspaceCalendar(workspace, today.AddDays(-DaysBack).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), today.AddDays(DaysAhead).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
    }

    /// <summary>The workspace when the caller reads it and no password closes it.</summary>
    private static async Task<WorkspaceId?> Visible(
        Guid workspaceId, HttpContext http, IPermissionResolver permissions, WorkspaceAdministrationStore workspaces)
    {
        var id = WorkspaceId.From(workspaceId);
        return (await permissions.ReadableWorkspacesAsync(http.RequestAborted).ConfigureAwait(false)).Contains(id)
            && await workspaces.FindForResponseAsync(id, http.RequestAborted).ConfigureAwait(false) is { Closed: false }
            ? id
            : null;
    }

    private static ProblemHttpResult NotFound(HttpContext http) =>
        TypedResults.Problem(CalendarEndpoints.Problem(http, CalendarErrors.WorkspaceNotFound("No such workspace is visible.")));
}
