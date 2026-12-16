using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Errors;
using Nix.Http;

namespace Nix.Features.BrowserAuth;

/// <summary>Same-origin browser authentication backed by an opaque Core session cookie.</summary>
internal static class BrowserAuthEndpoints
{
    /// <summary>Per-address limiter on starting and completing an interactive sign-in.</summary>
    internal const string LoginPolicy = "browser-login";

    private const string LoginCookiePath = "/";

    /// <summary>Registers the interactive login, session, token and logout routes.</summary>
    internal static IEndpointRouteBuilder MapBrowserAuthEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var auth = endpoints.MapGroup("/auth").WithTags("BrowserAuth");
        auth.MapGet("/login", BeginLogin).RequireRateLimiting(LoginPolicy);
        auth.MapGet("/callback", CompleteLogin).RequireRateLimiting(LoginPolicy).RequireAuthMode(AuthMode.Oidc);
        auth.MapGet("/session", GetSession);
        auth.MapPost("/token", RefreshToken);
        auth.MapPost("/logout", Logout);
        return endpoints;
    }

    private static async Task<Results<RedirectHttpResult, ProblemHttpResult>> BeginLogin(
        string? returnTo,
        HttpContext httpContext,
        [FromServices] BrowserAuthCoordinator coordinator,
        [FromServices] AuthSettings settings)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(coordinator);
        ArgumentNullException.ThrowIfNull(settings);
        SetNoStore(httpContext);

        if (settings.IsLocal)
        {
            // The CLI flow opens /auth/login; the web sign-in page takes the same query.
            return TypedResults.Redirect("/sign-in" + httpContext.Request.QueryString.Value);
        }

        try
        {
            var start = await coordinator.BeginAsync(returnTo, httpContext.RequestAborted).ConfigureAwait(false);
            httpContext.Response.Cookies.Append(
                coordinator.LoginCookieName,
                start.ProtectedState,
                Cookie(coordinator, LoginCookiePath, start.ExpiresAt));
            return TypedResults.Redirect(start.RedirectUri.AbsoluteUri);
        }
        catch (BrowserAuthException exception)
        {
            return Problem(httpContext, exception.Failure);
        }
        catch (InvalidOperationException)
        {
            return Problem(httpContext, BrowserAuthFailure.InvalidProviderResponse);
        }
        catch (HttpRequestException)
        {
            return Problem(httpContext, BrowserAuthFailure.InvalidProviderResponse);
        }
    }

    private static async Task<Results<RedirectHttpResult, ProblemHttpResult>> CompleteLogin(
        string? code,
        string? state,
        string? error,
        HttpContext httpContext,
        [FromServices] BrowserAuthCoordinator coordinator)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(coordinator);
        SetNoStore(httpContext);

        var protectedState = httpContext.Request.Cookies[coordinator.LoginCookieName];
        httpContext.Response.Cookies.Delete(
            coordinator.LoginCookieName,
            Cookie(coordinator, LoginCookiePath, expiresAt: null));
        if (!string.IsNullOrEmpty(error)
            || string.IsNullOrWhiteSpace(code)
            || string.IsNullOrWhiteSpace(state)
            || string.IsNullOrWhiteSpace(protectedState))
        {
            return Problem(httpContext, BrowserAuthFailure.InvalidState);
        }

        try
        {
            var completed = await coordinator.CompleteAsync(
                code,
                state,
                protectedState,
                httpContext.RequestAborted).ConfigureAwait(false);
            return TypedResults.Redirect(FinishSignIn(httpContext, coordinator, completed));
        }
        catch (BrowserAuthException exception)
        {
            return Problem(httpContext, exception.Failure);
        }
        catch (UserInfoUnavailableException)
        {
            return Problem(httpContext, BrowserAuthFailure.InvalidProviderResponse);
        }
        catch (HttpRequestException)
        {
            return Problem(httpContext, BrowserAuthFailure.TokenExchangeFailed);
        }
        catch (InvalidOperationException)
        {
            return Problem(httpContext, BrowserAuthFailure.ProvisioningFailed);
        }
    }

    /// <summary>Finishes a sign-in the same way for every mode: sets the session cookie and returns where to go next.</summary>
    internal static string FinishSignIn(
        HttpContext httpContext,
        BrowserAuthCoordinator coordinator,
        BrowserLoginCompletion completed)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(coordinator);
        ArgumentNullException.ThrowIfNull(completed);
        httpContext.Response.Cookies.Append(
            coordinator.SessionCookieName,
            completed.CookieToken,
            Cookie(coordinator, "/", completed.ExpiresAt));
        return completed.ReturnTo;
    }

    private static async Task<Ok<BrowserSessionResponse>> GetSession(
        HttpContext httpContext,
        [FromServices] BrowserAuthCoordinator coordinator,
        [FromServices] SelfIssuedTokenService tokens,
        [FromServices] AuthSettings settings)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(coordinator);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(settings);
        SetNoStore(httpContext);

        var mode = settings.IsLocal ? "local" : "oidc";
        var session = await ResolveAsync(httpContext, coordinator).ConfigureAwait(false);
        if (session is null)
        {
            // Resolved lazily: only a local install with persistence has the store.
            var setupRequired = settings.IsLocal
                && httpContext.RequestServices.GetService<ILocalAccounts>() is { } accounts
                && !await accounts.AnyAsync(httpContext.RequestAborted).ConfigureAwait(false);
            return TypedResults.Ok(BrowserSessionResponse.Anonymous(coordinator.IsConfigured, mode, setupRequired));
        }

        return TypedResults.Ok(BrowserSessionResponse.SignedIn(
            new BrowserProfileResponse(
                session.PrincipalId.Value.ToString("D", CultureInfo.InvariantCulture),
                session.DisplayName),
            coordinator.MintAccessToken(session),
            tokens.Clock.GetUtcNow() + tokens.Lifetime,
            coordinator.AccountPage?.AbsoluteUri,
            mode));
    }

    private static async Task<Results<Ok<BrowserTokenResponse>, ProblemHttpResult>> RefreshToken(
        HttpContext httpContext,
        [FromServices] BrowserAuthCoordinator coordinator,
        [FromServices] SelfIssuedTokenService tokens)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(coordinator);
        ArgumentNullException.ThrowIfNull(tokens);
        SetNoStore(httpContext);

        if (!HasSameOrigin(httpContext, coordinator))
        {
            return CsrfProblem(httpContext);
        }

        var session = await ResolveAsync(httpContext, coordinator).ConfigureAwait(false);
        if (session is null)
        {
            return AuthenticationProblem(httpContext);
        }

        var expiresAt = tokens.Clock.GetUtcNow() + tokens.Lifetime;
        return TypedResults.Ok(new BrowserTokenResponse(coordinator.MintAccessToken(session), expiresAt));
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> Logout(
        HttpContext httpContext,
        [FromServices] BrowserAuthCoordinator coordinator)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(coordinator);
        SetNoStore(httpContext);

        if (!HasSameOrigin(httpContext, coordinator))
        {
            return CsrfProblem(httpContext);
        }

        var session = await ResolveAsync(httpContext, coordinator).ConfigureAwait(false);
        if (session is not null)
        {
            await coordinator.RevokeAsync(session, httpContext.RequestAborted).ConfigureAwait(false);
        }

        httpContext.Response.Cookies.Delete(
            coordinator.SessionCookieName,
            Cookie(coordinator, "/", expiresAt: null));
        return TypedResults.NoContent();
    }

    internal static ValueTask<AuthenticatedBrowserSession?> ResolveAsync(
        HttpContext context,
        BrowserAuthCoordinator coordinator) => coordinator.ResolveAsync(
            context.Request.Cookies[coordinator.SessionCookieName],
            context.RequestAborted);

    internal static CookieOptions Cookie(
        BrowserAuthCoordinator coordinator,
        string path,
        DateTimeOffset? expiresAt) => new()
        {
            HttpOnly = true,
            Secure = coordinator.SecureCookies,
            SameSite = SameSiteMode.Lax,
            Path = path,
            Expires = expiresAt,
            IsEssential = true,
        };

    internal static bool HasSameOrigin(HttpContext context, BrowserAuthCoordinator coordinator)
    {
        var expected = coordinator.PublicOrigin;
        var supplied = context.Request.Headers.Origin.ToString();
        return expected is not null
            && Uri.TryCreate(supplied, UriKind.Absolute, out var origin)
            && string.IsNullOrEmpty(origin.UserInfo)
            && string.IsNullOrEmpty(origin.Query)
            && string.IsNullOrEmpty(origin.Fragment)
            && origin.AbsolutePath == "/"
            && string.Equals(origin.Scheme, expected.Scheme, StringComparison.OrdinalIgnoreCase)
            && string.Equals(origin.IdnHost, expected.IdnHost, StringComparison.OrdinalIgnoreCase)
            && origin.Port == expected.Port;
    }

    internal static void SetNoStore(HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.Pragma = "no-cache";
    }

    internal static ProblemHttpResult CsrfProblem(HttpContext context) => TypedResults.Problem(ApiProblem.Create(
        context,
        StatusCodes.Status403Forbidden,
        "auth.cross_origin_refused",
        "Cross-origin request refused",
        "This browser-session operation must originate from the configured Nix origin."));

    internal static ProblemHttpResult AuthenticationProblem(HttpContext context) => TypedResults.Problem(
        ApiProblem.Create(
            context,
            StatusCodes.Status401Unauthorized,
            AuthenticationRefusalCodes.Unauthenticated,
            "Not authenticated",
            "No active browser session was presented."));

    internal static ProblemHttpResult Problem(HttpContext context, BrowserAuthFailure failure)
    {
        var (status, code, title, detail) = failure switch
        {
            BrowserAuthFailure.NotConfigured => (
                StatusCodes.Status503ServiceUnavailable,
                "auth.browser_not_configured",
                "Browser sign-in is not configured",
                "This deployment cannot start an interactive sign-in."),
            BrowserAuthFailure.JitDisabled => (
                StatusCodes.Status403Forbidden,
                "auth.jit_disabled",
                "First sign-in is disabled",
                "This identity provider does not allow first-sign-in provisioning."),
            BrowserAuthFailure.PrincipalInactive => (
                StatusCodes.Status403Forbidden,
                AuthenticationRefusalCodes.PrincipalInactive,
                "Account is not active",
                "This account has been suspended or deprovisioned."),
            BrowserAuthFailure.ProviderNotRegistered => (
                StatusCodes.Status403Forbidden,
                "auth.provider_not_registered",
                "Identity provider not registered",
                "This interactive client is not registered for Nix."),
            BrowserAuthFailure.UserInfoNotConfigured => (
                StatusCodes.Status503ServiceUnavailable,
                "auth.userinfo_not_configured",
                "User profile lookup is not configured",
                "The registered identity provider has no UserInfo endpoint."),
            BrowserAuthFailure.ProvisioningFailed => (
                StatusCodes.Status503ServiceUnavailable,
                "auth.provisioning_unavailable",
                "Sign-in could not be completed",
                "The local account and workspace could not be prepared. Try again."),
            BrowserAuthFailure.SignInBusy => (
                StatusCodes.Status429TooManyRequests,
                "auth.sign_in_busy",
                "Too many sign-ins are waiting",
                "Finish or close an earlier sign-in, or wait a minute, then try again."),
            BrowserAuthFailure.TokenExchangeFailed or BrowserAuthFailure.InvalidProviderResponse => (
                StatusCodes.Status502BadGateway,
                "auth.provider_unavailable",
                "Identity provider response was refused",
                "The identity provider did not complete a valid sign-in. Try again."),
            _ => (
                StatusCodes.Status400BadRequest,
                "auth.invalid_callback",
                "Sign-in could not be completed",
                "The sign-in transaction is missing, expired or invalid."),
        };

        return TypedResults.Problem(ApiProblem.Create(context, status, code, title, detail));
    }
}

/// <summary>The browser's non-secret authenticated profile.</summary>
public sealed record BrowserProfileResponse(string Subject, string Name);

/// <summary>The result of restoring the HttpOnly browser session.</summary>
internal sealed record BrowserSessionResponse(
    bool Authenticated,
    bool Configured,
    BrowserProfileResponse? Profile,
    string? AccessToken,
    DateTimeOffset? ExpiresAt,
    string? AccountUrl,
    string Mode,
    bool SetupRequired)
{
    internal static BrowserSessionResponse Anonymous(bool configured, string mode, bool setupRequired) =>
        new(false, configured, null, null, null, null, mode, setupRequired);

    internal static BrowserSessionResponse SignedIn(
        BrowserProfileResponse profile,
        string accessToken,
        DateTimeOffset expiresAt,
        string? accountUrl,
        string mode) => new(true, true, profile, accessToken, expiresAt, accountUrl, mode, false);
}

/// <summary>A renewed short-lived Core bearer token.</summary>
internal sealed record BrowserTokenResponse(string AccessToken, DateTimeOffset ExpiresAt);
