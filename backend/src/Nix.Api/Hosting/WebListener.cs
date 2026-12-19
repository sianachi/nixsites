using System.Net;
using LettuceEncrypt;
using LettuceEncrypt.Acme;
using Microsoft.AspNetCore.HttpOverrides;
using Nix.Http;
using Yarp.ReverseProxy.Forwarder;

namespace Nix.Hosting;

/// <summary>Only the public socket serves the app. Host and forwarding headers never select the private API.</summary>
internal sealed class WebListener
{
    private readonly Uri _origin;
    private readonly string? _passkeyHost;
    private readonly int _privatePort;
    private readonly int _httpPort;
    private readonly int _httpsPort;
    private readonly bool _tls;
    private readonly bool _loopback;
    private readonly string? _collab;
    private readonly string? _mcp;
    private readonly VersityForwarder? _versity;

    internal bool BehindProxy { get; }

    private WebListener(IConfiguration config)
    {
        _origin = Origin(config["Nix:Bff:PublicOrigin"]);
        _passkeyHost = config["Nix:Auth:Passkeys:RpId"];
        _privatePort = config.GetValue("Nix:Web:PrivatePort", 8080);
        _loopback = config.GetValue("Nix:Web:PrivateLoopback", false);
        BehindProxy = config.GetValue("Nix:Web:BehindProxy", false);
        _tls = !BehindProxy && _origin.Scheme == Uri.UriSchemeHttps;
        _httpPort = config.GetValue("Nix:Web:HttpPort", BehindProxy ? 8090 : _tls ? 80 : _origin.Port);
        _httpsPort = config.GetValue("Nix:Web:HttpsPort", _origin.Port);
        if (_privatePort == _httpPort || (_tls && (_httpsPort == _privatePort || _httpsPort == _httpPort || _httpsPort is < 1 or > 65535))
            || _privatePort is < 1 or > 65535 || _httpPort is < 1 or > 65535)
        {
            throw new InvalidOperationException("The public and private listeners require distinct valid ports.");
        }
        _collab = Upstream(config["Nix:Collaboration:BaseUrl"]);
        _mcp = Upstream(config["Nix:Web:McpUpstream"]);
        _versity = VersityForwarder.Configure(config, Upstream(config["Nix:Web:VersityUpstream"]));
    }

    internal static Uri Origin(string? value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri)
            || uri.UserInfo.Length != 0 || uri.PathAndQuery != "/" || uri.Fragment.Length != 0
            || !(uri.Scheme == Uri.UriSchemeHttps || (uri.Scheme == Uri.UriSchemeHttp && uri.IsLocal())))
        {
            throw new InvalidOperationException("A secure public origin (or local HTTP origin) is required.");
        }
        return uri;
    }

    private static string? Upstream(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")
            || uri.UserInfo.Length != 0 || uri.PathAndQuery != "/" || uri.Fragment.Length != 0)
        {
            throw new InvalidOperationException("The configured service address must be an HTTP(S) origin.");
        }
        return uri.GetLeftPart(UriPartial.Authority);
    }

    internal static WebListener? Configure(WebApplicationBuilder builder)
    {
        var config = builder.Configuration;
        if (!config.GetValue("Nix:Web:Enabled", false))
        {
            return null;
        }
        var web = new WebListener(config);
        builder.Services.AddHttpForwarder();
        // Request diagnostics and forwarding logs can include the signed query.
        if (web._versity is not null)
        {
            builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Warning);
            builder.Logging.AddFilter("Yarp.ReverseProxy.Forwarder.HttpForwarder", LogLevel.Warning);
        }
        builder.Services.AddSingleton(static _ => new HttpMessageInvoker(new SocketsHttpHandler
        {
            UseCookies = false,
            AllowAutoRedirect = false,
            UseProxy = false,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        }));
        builder.Services.AddResponseCompression(options => options.EnableForHttps = true);
        if (web.BehindProxy && config.GetValue("Nix:Web:Cloudflare", false))
        {
            builder.Services.PostConfigure<ForwardedHeadersOptions>(options => options.ForwardedForHeaderName = "CF-Connecting-IP");
        }
        web.ConfigurePorts(builder);
        return web;
    }

    private void ConfigurePorts(WebApplicationBuilder builder)
    {
        var config = builder.Configuration;
        var certificate = config["Nix:Web:CertificatePath"];
        if (_tls && string.IsNullOrWhiteSpace(certificate))
        {
            var directory = config["Nix:Web:CertificateDirectory"] ?? throw new InvalidOperationException("Set a persistent certificate directory.");
            var password = config["Nix:Web:CertificatePassword"];
            if (string.IsNullOrWhiteSpace(password))
            {
                throw new InvalidOperationException("Set the certificate store password.");
            }
            builder.Services.AddLettuceEncrypt(options =>
            {
                options.AcceptTermsOfService = true;
                options.EmailAddress = config["Nix:Web:CertificateEmail"] is { Length: > 0 } email ? email : $"admin@{_origin.IdnHost}";
                options.DomainNames = string.IsNullOrEmpty(_passkeyHost) || _passkeyHost == _origin.IdnHost
                    ? [_origin.IdnHost] : [_origin.IdnHost, _passkeyHost];
                options.AllowedChallengeTypes = ChallengeType.Http01;
                options.UseStagingServer = config.GetValue("Nix:Web:StagingCertificates", false);
            }).PersistDataToDirectory(new DirectoryInfo(directory), password);
        }
        else if (_tls)
        {
            var path = Path.Combine(builder.Environment.ContentRootPath, certificate!);
            builder.Services.AddSingleton(_ => new WebCertificate(path, config["Nix:Web:CertificatePassword"]));
        }
        builder.WebHost.ConfigureKestrel(server =>
        {
            if (_loopback)
            {
                server.Listen(IPAddress.Loopback, _privatePort);
            }
            else
            {
                server.ListenAnyIP(_privatePort);
            }
            var local = config.GetValue("Nix:Web:PublicLoopback", false);
            var address = local ? IPAddress.Loopback : System.Net.Sockets.Socket.OSSupportsIPv6 ? IPAddress.IPv6Any : IPAddress.Any;
            server.Listen(address, _httpPort);
            if (_tls)
            {
                server.Listen(address, _httpsPort, listen =>
                {
                    if (!string.IsNullOrWhiteSpace(certificate))
                    {
                        listen.UseHttps(listen.ApplicationServices.GetRequiredService<WebCertificate>().Configure);
                    }
                    else
                    {
                        listen.UseHttps(tls => tls.UseLettuceEncrypt(listen.ApplicationServices));
                    }
                });
            }
        });
    }

    internal void UsePublicListener(WebApplication app)
    {
        var assets = new WebAssets(app);
        var upstream = app.Services.GetRequiredService<IHttpForwarder>();
        var client = app.Services.GetRequiredService<HttpMessageInvoker>();
        var forwarder = new PublicForwarder(upstream, client, _collab, _mcp);
        app.UseWhen(context => context.Connection.LocalPort != _privatePort, branch =>
        {
            branch.Use(async (context, next) =>
            {
                var request = context.Request;
                var host = request.Host.Host;
                var appHost = string.Equals(host, _origin.IdnHost, StringComparison.OrdinalIgnoreCase);
                var legacy = !string.IsNullOrEmpty(_passkeyHost) && string.Equals(host, _passkeyHost, StringComparison.OrdinalIgnoreCase);
                if (!appHost && !(legacy && request.Path == "/.well-known/webauthn"))
                {
                    context.Response.StatusCode = StatusCodes.Status421MisdirectedRequest;
                    return;
                }
                if (_tls && !request.IsHttps)
                {
                    var authority = appHost ? _origin.Authority : new HostString(host, _origin.Port).Value;
                    context.Response.Redirect($"https://{authority}{request.Path.ToUriComponent()}{request.QueryString.ToUriComponent()}",
                        permanent: true, preserveMethod: true);
                    return;
                }
                if (appHost && _versity is not null
                    && await _versity.TryForwardAsync(context, upstream, client).ConfigureAwait(false))
                {
                    return;
                }

                assets.ApplyHeaders(context, _origin.Scheme == Uri.UriSchemeHttps);
                if (PublicApi(request.Path) || request.Path == Persistence.ObjectStorage.LocalObjectStore.Route)
                {
                    await next(context).ConfigureAwait(false);
                    return;
                }
                if (await forwarder.TryForwardAsync(context).ConfigureAwait(false))
                {
                    return;
                }
                await assets.ServeAsync(context).ConfigureAwait(false);
            });
        });
    }

    private static bool PublicApi(PathString path) =>
        path.StartsWithSegments("/api/v1", StringComparison.OrdinalIgnoreCase) || path.StartsWithSegments("/auth", StringComparison.OrdinalIgnoreCase)
        || path == "/public/v1/auth/token" || path.StartsWithSegments("/public/v1/forms", StringComparison.OrdinalIgnoreCase)
        || path.StartsWithSegments("/public/v1/links", StringComparison.OrdinalIgnoreCase) || path.StartsWithSegments("/public/v1/calendar", StringComparison.OrdinalIgnoreCase)
        || path == "/.well-known/webauthn" || path == "/.well-known/oauth-authorization-server"
        || path == "/.well-known/oauth-protected-resource" || path == "/.well-known/oauth-protected-resource/mcp";
}
