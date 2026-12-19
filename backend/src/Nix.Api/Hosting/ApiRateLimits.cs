using System.Net;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Nix.Authentication;
using Nix.Features.BrowserAuth;
using Nix.Features.PetPeers;
using Nix.Features.Views;
using Nix.Http;

namespace Nix.Hosting;

internal static class ApiRateLimits
{
    internal static void AddApiRateLimits(this WebApplicationBuilder builder)
    {
        var writesPerMinute = builder.Configuration.GetValue("Nix:RateLimits:WritesPerMinute", 120);
        var publicFormSubmissionsPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:PublicFormSubmissionsPerMinute",
            20);
        var tokenExchangesPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:TokenExchangesPerMinute",
            30);
        var browserLoginsPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:BrowserLoginsPerMinute",
            30);
        var lockPasswordAttemptsPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:LockPasswordAttemptsPerMinute",
            20);
        var suggestionsPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:SuggestionsPerMinute",
            60);
        var queriesPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:QueriesPerMinute",
            120);
        var bulkWritesPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:BulkWritesPerMinute",
            10);
        var publicLinkReadsPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:PublicLinkReadsPerMinute",
            120);
        var publicLinkFilesPerMinute = builder.Configuration.GetValue(
            "Nix:RateLimits:PublicLinkFilesPerMinute",
            600);

        // Every policy and the Retry-After fallback use the same window.
        var writesWindow = TimeSpan.FromMinutes(1);
        builder.Services.AddRateLimiter(options =>
        {
            // The client address is available before bearer validation and its database lookup.
            // Program processes trusted forwarding headers upstream of this limiter.
            options.AddPolicy<IPAddress>(RateLimitRefusal.WritesPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = writesPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            options.AddPolicy<string>(RateLimitRefusal.PublicFormsPolicyName, httpContext =>
            {
                var token = httpContext.Request.RouteValues["token"]?.ToString() ?? "invalid";
                var tokens = httpContext.RequestServices.GetRequiredService<PublicFormTokenService>();
                var linkKey = tokens.TryRead(token, out var payload)
                    ? payload.LinkId.ToString("D")
                    : "invalid";
                return RateLimitPartition.GetFixedWindowLimiter(
                    $"{ClientKey.For(httpContext)}:{linkKey}",
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = publicFormSubmissionsPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    });
            });

            // The exchange signs a JWT on success. Limit those signatures independently of the
            // failed-authentication throttle.
            options.AddPolicy<IPAddress>(RateLimitRefusal.TokenExchangePolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = tokenExchangesPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            // The hosted MCP service forwards every pet call, including each idle runner poll.
            options.AddPolicy<string>(PetPeerEndpoints.RateLimitPolicy, httpContext =>
            {
                var credentials = httpContext.RequestServices.GetRequiredService<PetPeerCredential>();
                var ticket = PetPeerEndpoints.ReadTicket(httpContext, credentials);
                return RateLimitPartition.GetFixedWindowLimiter(
                    ticket is null ? $"invalid:{ClientKey.For(httpContext)}" : ticket.PeerId.ToString("D"),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = ticket is null ? tokenExchangesPerMinute : 160,
                        Window = writesWindow,
                        QueueLimit = 0,
                    });
            });

            // Both /auth/login and /auth/callback count toward the same per-address budget.
            options.AddPolicy<IPAddress>(BrowserAuthEndpoints.LoginPolicy, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(ClientKey.For(httpContext), _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = browserLoginsPerMinute,
                    Window = writesWindow,
                    QueueLimit = 0,
                }));

            options.AddPolicy<IPAddress>(CliLoginEndpoints.StartPolicy, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(ClientKey.For(httpContext), _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = 6,
                    Window = writesWindow,
                    QueueLimit = 0,
                }));
            options.AddPolicy<IPAddress>(CliLoginEndpoints.PollPolicy, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(ClientKey.For(httpContext), _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = 120,
                    Window = writesWindow,
                    QueueLimit = 0,
                }));

            // Each lock password check runs an expensive key derivation. Share the client
            // budget across items so changing targets cannot multiply that cost.
            options.AddPolicy<IPAddress>(RateLimitRefusal.LockPasswordPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = lockPasswordAttemptsPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            // Mention matching sends frequent read-only POSTs while typing. Give these reads
            // a separate budget so saves remain available.
            options.AddPolicy<IPAddress>(RateLimitRefusal.SuggestionsPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = suggestionsPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            // Each query or aggregate can scan a workspace. Keep dashboard traffic bounded
            // independently of writes.
            options.AddPolicy<IPAddress>(RateLimitRefusal.QueriesPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = queriesPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            // The batch-records write takes up to 100 rows a call. Per address, like the writes policy.
            options.AddPolicy<IPAddress>(RateLimitRefusal.BulkWritesPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = bulkWritesPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            // Anonymous public links use the client address.
            options.AddPolicy<IPAddress>(RateLimitRefusal.PublicLinksPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = publicLinkReadsPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            // A note page fetches each of its images through here, so the budget is far above page reads.
            options.AddPolicy<IPAddress>(RateLimitRefusal.PublicLinkFilesPolicyName, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientKey.For(httpContext),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = publicLinkFilesPerMinute,
                        Window = writesWindow,
                        QueueLimit = 0,
                    }));

            options.OnRejected = (context, cancellationToken) =>
            {
                var retryAfter = context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var value)
                    ? value
                    : writesWindow;

                // Report the policy declared on the matched endpoint.
                var limiter = context.HttpContext.GetEndpoint()
                    ?.Metadata.GetMetadata<EnableRateLimitingAttribute>()
                    ?.PolicyName ?? RateLimitRefusal.WritesPolicyName;

                // Routine bursts should leave warnings easy to find.
                var logger = context.HttpContext.RequestServices
                    .GetRequiredService<ILoggerFactory>()
                    .CreateLogger(limiter);

                return new ValueTask(RateLimitRefusal.WriteAsync(
                    context.HttpContext,
                    logger,
                    limiter,
                    retryAfter,
                    LogLevel.Information,
                    cancellationToken));
            };
        });
        builder.Services.AddSingleton(_ => new InternalWriteRateLimiter(writesPerMinute, writesWindow));

        // Only the tenant middleware consumes this throttle. It needs no database connection.
        builder.Services.AddSingleton(static provider =>
        {
            var configuration = provider.GetRequiredService<IConfiguration>();
            return new FailedAuthenticationThrottle(
                provider.GetRequiredService<TimeProvider>(),
                configuration.GetValue(
                    FailedAuthenticationThrottle.LimitConfigurationKey,
                    FailedAuthenticationThrottle.DefaultLimit),
                TimeSpan.FromSeconds(configuration.GetValue(
                    FailedAuthenticationThrottle.WindowSecondsConfigurationKey,
                    (int)FailedAuthenticationThrottle.DefaultWindow.TotalSeconds)));
        });
    }
}
