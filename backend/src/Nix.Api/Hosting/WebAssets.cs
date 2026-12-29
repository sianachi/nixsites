using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Nix.Persistence.ObjectStorage;

namespace Nix.Hosting;

internal sealed partial class WebAssets
{
    private static readonly string[] Navigation =
    [
        "/w", "/workspaces", "/launch", "/forms", "/links", "/sign-in", "/setup", "/account-link",
        "/join", "/oauth/authorize", "/demo", "/settings", "/calendar", "/bookmarks", "/graph",
        "/daily", "/pet", "/trash", "/attachments", "/habits", "/chats", "/my-day",
    ];

    [GeneratedRegex(@"^/assets/[^/]+-[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9.]+$", RegexOptions.CultureInvariant)]
    private static partial Regex FingerprintedAsset();

    private readonly string _policy;
    private readonly string _configJson;
    private readonly RequestDelegate _staticFiles;
    private readonly string _publicOrigin;
    private readonly FixedWindowRateLimiter? _demoMilestoneLimit;
    private readonly ILogger<WebAssets> _logger;

    internal WebAssets(WebApplication app)
    {
        var config = app.Configuration;
        var demoEnabled = config.GetValue("NIX_WEB_DEMO", false);
        _publicOrigin = WebListener.Origin(config["Nix:Bff:PublicOrigin"]).GetLeftPart(UriPartial.Authority);
        _logger = app.Services.GetRequiredService<ILogger<WebAssets>>();
        if (demoEnabled)
        {
            var limit = new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions
            {
                PermitLimit = 600,
                Window = TimeSpan.FromMinutes(1),
                AutoReplenishment = true,
            });
            app.Lifetime.ApplicationStopped.Register(limit.Dispose);
            _demoMilestoneLimit = limit;
        }
        var root = Path.GetFullPath(config["Nix:Web:Root"] ?? Path.Combine(app.Environment.ContentRootPath, "wwwroot"));
        if (!File.Exists(Path.Combine(root, "index.html")))
        {
            throw new InvalidOperationException("The compiled Nix web app is missing from the configured web root.");
        }
        var origin = app.Services.GetRequiredService<ObjectStorageOptions>();
        var storage = origin.Local is null ? origin.PublicOrigin ?? origin.Endpoint : null;
        var source = storage is null ? string.Empty : WebListener.Origin(storage.GetLeftPart(UriPartial.Authority)).GetLeftPart(UriPartial.Authority);
        using var policy = new StreamReader(typeof(WebAssets).Assembly.GetManifestResourceStream("Nix.WebCsp")!);
        _policy = policy.ReadToEnd().Trim().Replace("{storage}", source, StringComparison.Ordinal);
        _configJson = JsonSerializer.Serialize(new WebConfiguration(
            config.GetValue("NIX_WEB_LANDING", false), demoEnabled,
            new WebRelease(config["NIX_RELEASE_VERSION"] ?? string.Empty, config["NIX_RELEASE_COMMIT"] ?? string.Empty)),
            WebJsonContext.Default.WebConfiguration);
        var contentTypes = new FileExtensionContentTypeProvider();
        contentTypes.Mappings[".webmanifest"] = "application/manifest+json";
        contentTypes.Mappings[".bcmap"] = contentTypes.Mappings[".pfb"] = "application/octet-stream";
        var files = new PhysicalFileProvider(root);
        app.Lifetime.ApplicationStopped.Register(files.Dispose);
        _staticFiles = ((IApplicationBuilder)app).New()
            .UseResponseCompression()
            .UseStaticFiles(new StaticFileOptions
            {
                FileProvider = files,
                ContentTypeProvider = contentTypes,
                OnPrepareResponse = static response =>
                {
                    var path = response.Context.Request.Path;
                    response.Context.Response.Headers.CacheControl = path == "/service-worker.js" ? "no-store"
                        : FingerprintedAsset().IsMatch(path.Value ?? string.Empty) ? "public, max-age=31536000, immutable" : "no-cache";
                },
            })
            .Build();
    }

    internal void ApplyHeaders(HttpContext context, bool https)
    {
        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            headers.TryAdd("Content-Security-Policy", _policy);
            headers.TryAdd("X-Frame-Options", "DENY");
            headers.TryAdd("X-Content-Type-Options", "nosniff");
            headers.TryAdd("Referrer-Policy", "strict-origin-when-cross-origin");
            headers.TryAdd("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()");
            if (https)
            {
                headers.TryAdd("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
            }
            return Task.CompletedTask;
        });
    }

    internal Task ServeAsync(HttpContext context)
    {
        var request = context.Request;
        if (request.Path.StartsWithSegments("/demo/events", out var milestone))
        {
            RecordDemoMilestone(context, milestone);
            return Task.CompletedTask;
        }
        if (context.GetEndpoint() is not null || !(HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method)))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return Task.CompletedTask;
        }
        if (request.Path == "/web-config.json")
        {
            context.Response.Headers.CacheControl = "no-store";
            context.Response.ContentType = "application/json";
            return HttpMethods.IsHead(request.Method) ? Task.CompletedTask : context.Response.WriteAsync(_configJson, context.RequestAborted);
        }
        if (request.Path == "/" || Navigation.Any(prefix => request.Path.StartsWithSegments(prefix, StringComparison.OrdinalIgnoreCase)))
        {
            request.Path = "/index.html";
        }
        return _staticFiles(context);
    }

    private void RecordDemoMilestone(HttpContext context, PathString milestone)
    {
        var request = context.Request;
        var name = milestone.Value switch
        {
            "/start" => "start",
            "/first-task-change" => "first-task-change",
            _ => null,
        };
        context.Response.Headers.CacheControl = "no-store";
        if (_demoMilestoneLimit is null || name is null || !HttpMethods.IsPost(request.Method))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        if (!string.Equals(request.Headers.Origin.ToString(), _publicOrigin, StringComparison.Ordinal)
            || request.QueryString.HasValue
            || context.Features.Get<IHttpRequestBodyDetectionFeature>()?.CanHaveBody == true)
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            return;
        }
        using var lease = _demoMilestoneLimit.AttemptAcquire();
        if (!lease.IsAcquired)
        {
            context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            return;
        }
        LogDemoMilestone(_logger, name);
        context.Response.StatusCode = StatusCodes.Status204NoContent;
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Information, Message = "Demo milestone {Milestone}")]
    private static partial void LogDemoMilestone(ILogger logger, string milestone);
}

internal sealed record WebConfiguration(bool Landing, bool Demo, WebRelease Release);
internal sealed record WebRelease(string Version, string Commit);

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web)]
[JsonSerializable(typeof(WebConfiguration))]
internal sealed partial class WebJsonContext : JsonSerializerContext;
