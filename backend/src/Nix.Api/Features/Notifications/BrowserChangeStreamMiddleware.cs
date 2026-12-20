using System.Diagnostics;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Errors;
using Nix.Messaging;

namespace Nix.Features.Notifications;

/// <summary>Only the marked interactive stream can wait outside its request transaction.</summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed class BrowserChangeStreamMiddleware(
    RequestDelegate next,
    IServiceScopeFactory scopes,
    IIsolatedUnitOfWork isolated,
    IChangeWakeups hints,
    NotificationWatchGate gate)
{
    internal static readonly TimeSpan RepairInterval = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan WriteTimeout = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan MaxLifetime = TimeSpan.FromMinutes(15);

    public async Task InvokeAsync(HttpContext context)
    {
        await AuthorizeRequestAsync(context).ConfigureAwait(false);
        if (context.Response.HasStarted || context.Response.StatusCode != StatusCodes.Status200OK
            || context.Features.Get<PendingChanges>() is not { } pending
            || NixUnitOfWorkMiddleware.ReadBearerToken(context.Request) is not { } bearer)
        {
            return;
        }

        var principal = pending.Who.PrincipalId.Value;
        if (!gate.TryEnter(principal))
        {
            context.Response.Headers.RetryAfter = "5";
            await TypedResults.Problem(ApiProblem.Create(context, StatusCodes.Status429TooManyRequests,
                "notifications.too_many_watches", "Too many active watches", "Close another tab and try again."))
                .ExecuteAsync(context).ConfigureAwait(false);
            return;
        }

        try
        {
            context.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
            context.Response.ContentType = "text/event-stream";
            context.Response.Headers["X-Accel-Buffering"] = "no";
            await StreamAsync(context, pending, bearer).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            context.Abort();
        }
        catch (IOException)
        {
            context.Abort();
        }
        finally
        {
            gate.Exit(principal);
        }
    }

    private async Task AuthorizeRequestAsync(HttpContext context)
    {
        var original = context.RequestServices;
        var scope = scopes.CreateAsyncScope();
        await using (scope.ConfigureAwait(false))
        {
            context.RequestServices = scope.ServiceProvider;
            try
            {
                // Normal bearer validation, tenant unit of work, binding, then commit.
                await next(context).ConfigureAwait(false);
            }
            finally
            {
                context.RequestServices = original;
            }
        }
    }

    private async Task StreamAsync(HttpContext context, PendingChanges pending, string bearer)
    {
        var stop = context.RequestAborted;
        var started = Stopwatch.GetTimestamp();
        long? lastWrite = null;
        while (Stopwatch.GetElapsedTime(started) < MaxLifetime)
        {
            stop.ThrowIfCancellationRequested();
            // Register before checking. A commit during the read makes this task ready.
            var nextChange = hints.NextSignal;
            var check = await CheckAsync(pending, bearer, stop).ConfigureAwait(false);
            var frame = check.Frame;
            var changed = frame.Inbox.HasValue || frame.Comments.Count != 0 || frame.Denied.Count != 0;
            if (frame.State != "ok" || changed || !lastWrite.HasValue || Stopwatch.GetElapsedTime(lastWrite.Value) >= RepairInterval)
            {
                await WriteAsync(context.Response, frame, stop).ConfigureAwait(false);
                lastWrite = Stopwatch.GetTimestamp();
            }

            if (frame.State != "ok" || (!check.Latest.Inbox.HasValue && check.Latest.Comments.Count == 0))
            {
                return;
            }

            pending = pending with { Request = check.Latest };
            var remaining = RepairInterval - Stopwatch.GetElapsedTime(lastWrite.Value);
            if (remaining <= TimeSpan.Zero)
            {
                continue;
            }

            try
            {
                await nextChange.WaitAsync(remaining, stop).ConfigureAwait(false);
                await Task.Delay(TimeSpan.FromMilliseconds(150), stop).ConfigureAwait(false);
            }
            catch (TimeoutException)
            {
                // Repair missed hints and recheck revocation even when the listener is down.
            }
        }
    }

    private async Task<ChangeRevisions> CheckAsync(PendingChanges pending, string bearer, CancellationToken stop)
    {
        // Mirror the exact pre-tenant browser resolvers used by the ordinary middleware.
        // The original identity is a constraint. The bearer and session must still stand.
        var scope = scopes.CreateAsyncScope();
        await using (scope.ConfigureAwait(false))
        {
            var services = scope.ServiceProvider;
            var validator = services.GetRequiredService<NixTokenValidator>();
            if (await validator.ValidateAsync(bearer, stop).ConfigureAwait(false) is not ValidatedBrowserSessionToken token)
            {
                return new(pending.Request, ChangeFrame.Renew);
            }

            if (token.TenantId != pending.Who.TenantId || token.PrincipalId != pending.Who.PrincipalId
                || token.BrowserSessionId.Value != pending.Credential)
            {
                return new(pending.Request, ChangeFrame.Ended);
            }

            var session = await services.GetRequiredService<IBrowserSessions>()
                .FindByIdAsync(token.BrowserSessionId, stop).ConfigureAwait(false);
            if (session is null || session.PrincipalId != token.PrincipalId || session.TenantId != token.TenantId
                || session.ExpiresAt <= services.GetRequiredService<TimeProvider>().GetUtcNow())
            {
                return new(pending.Request, ChangeFrame.Ended);
            }

            var principal = await services.GetRequiredService<IIdentityDirectory>()
                .FindPrincipalByIdAsync(token.TenantId, token.PrincipalId, stop).ConfigureAwait(false);
            if (principal is null || principal.Status != PrincipalStatus.Active
                || principal.Id != token.PrincipalId || principal.TenantId != token.TenantId)
            {
                return new(pending.Request, ChangeFrame.Ended);
            }
        }

        return await isolated.RunAsync<ChangeRevisions>(
            NixSessionContext.ForTenant(pending.Who.TenantId, pending.Who.PrincipalId),
            async (services, cancellationToken) =>
            {
                services.GetRequiredService<CredentialSessionContext>().Set(pending.Credential);
                var revisions = await services.GetRequiredService<NixDispatcher>()
                    .QueryAsync<ReadChangeRevisions, ChangeRevisions>(new(pending.Request), cancellationToken).ConfigureAwait(false);
                return new(revisions, Commit: false);
            }, stop).ConfigureAwait(false);
    }

    private static async Task WriteAsync(HttpResponse response, ChangeFrame frame, CancellationToken stop)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop);
        deadline.CancelAfter(WriteTimeout);
        var json = JsonSerializer.Serialize(frame, NotificationsJsonContext.Default.ChangeFrame);
        await response.WriteAsync($"data: {json}\n\n", deadline.Token).ConfigureAwait(false);
        await response.Body.FlushAsync(deadline.Token).ConfigureAwait(false);
    }
}
