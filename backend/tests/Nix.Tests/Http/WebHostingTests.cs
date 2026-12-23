using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Server.Kestrel.Https;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nix.Hosting;
using Nix.Tests.Harness;

namespace Nix.Tests.Http;

public sealed class WebHostingTests : IAsyncLifetime
{
    private readonly DirectoryInfo _directory = Directory.CreateTempSubdirectory("nix-web-");
    private readonly ContractHostFactory _factory = new();
    private HttpClient _client = null!;
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Operator_supplied_intermediate_certificates_are_available_to_clean_clients()
    {
        var now = DateTimeOffset.UtcNow;
        using var issuerKey = ECDsa.Create();
        var issuerRequest = new CertificateRequest("CN=Fixture issuer", issuerKey, HashAlgorithmName.SHA256);
        issuerRequest.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, false, 0, true));
        using var issuer = issuerRequest.CreateSelfSigned(now.AddDays(-1), now.AddDays(2));
        using var publicIssuer = X509CertificateLoader.LoadCertificate(issuer.RawData);
        using var key = ECDsa.Create();
        var request = new CertificateRequest("CN=nix.example.org", key, HashAlgorithmName.SHA256);
        using var signed = request.Create(issuer, now, now.AddDays(1), [1]);
        using var leaf = signed.CopyWithPrivateKey(key);
        X509Certificate2Collection certificates = [leaf, publicIssuer];
        var path = Path.Join(_directory.FullName, "fixture.pfx");
        await File.WriteAllBytesAsync(path, certificates.Export(X509ContentType.Pkcs12, "fixture")!, Cancellation);

        var tls = new HttpsConnectionAdapterOptions();
        using var certificate = new WebCertificate(path, "fixture");
        certificate.Configure(tls);
        Assert.NotNull(tls.ServerCertificate);
        Assert.Equal(leaf, tls.ServerCertificate);
        Assert.True(tls.ServerCertificate.HasPrivateKey);
        Assert.Equal(publicIssuer, Assert.Single(tls.ServerCertificateChain!));
    }

    [Fact]
    public async Task Bundled_s3_keeps_the_signed_target_and_does_not_send_session_credentials()
    {
        using var gateway = new RecordingGateway();
        using var factory = _factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Nix:Web:Enabled", "true");
            builder.UseSetting("Nix:Bff:PublicOrigin", "https://nix.example.org:8443");
            builder.UseSetting("Nix:Web:Root", _directory.FullName);
            builder.UseSetting("Nix:Web:BehindProxy", "true");
            builder.UseSetting("Nix:Web:VersityUpstream", "http://nix-versitygw:7070");
            builder.UseSetting("Nix:ObjectStorage:Bucket", "private-objects");
            builder.UseSetting("Nix:ObjectStorage:Endpoint", "https://nix.example.org:8443");
            builder.UseSetting("Nix:ObjectStorage:Region", "us-east-1");
            builder.UseSetting("Nix:ObjectStorage:AccessKey", "fixture-key");
            builder.UseSetting("Nix:ObjectStorage:SecretKey", "fixture-secret");
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<HttpMessageInvoker>();
                services.AddSingleton(_ => new HttpMessageInvoker(gateway, disposeHandler: false));
            });
        });
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://nix.example.org:8443"),
        });

        const string target = "/private-objects/items/a%2Fb%20c?second=x%2By&first=x%20y";
        var content = "object data"u8.ToArray();
        using var body = new MemoryStream(content);
        var response = await factory.Server.SendAsync(context =>
        {
            context.Features.Get<IHttpRequestFeature>()!.RawTarget = target;
            context.Request.Method = HttpMethods.Put;
            context.Request.Scheme = "https";
            context.Request.Host = new HostString("nix.example.org", 8443);
            context.Request.Path = "/private-objects/items/a%2Fb c";
            context.Request.QueryString = new QueryString("?second=x%2By&first=x%20y");
            context.Request.ContentLength = content.Length;
            context.Request.Body = body;
            context.Request.Headers.Cookie = "session=fixture";
            context.Request.Headers["X-Nix-Internal-Secret"] = "fixture";
            context.Request.Headers.Authorization = "Bearer fixture";
            context.Request.Headers.IfNoneMatch = "*";
        }, Cancellation);
        Assert.Equal(StatusCodes.Status201Created, response.Response.StatusCode);
        Assert.Equal("http://nix-versitygw:7070" + target, gateway.Target);
        Assert.Equal("nix.example.org:8443", gateway.Host);
        Assert.Equal("object data", gateway.Body);
        Assert.Equal("*", gateway.IfNoneMatch);
        Assert.False(gateway.HasSessionCredentials);

        using var other = await client.GetAsync(new Uri("/private-objects-other/file", UriKind.Relative), Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, other.StatusCode);
        using var wrongHost = await client.GetAsync(new Uri("https://other.example.org" + target), Cancellation);
        Assert.Equal(HttpStatusCode.MisdirectedRequest, wrongHost.StatusCode);
        Assert.Equal(1, gateway.RequestCount);
    }

    private sealed class RecordingGateway : HttpMessageHandler
    {
        internal string? Target { get; private set; }
        internal string? Host { get; private set; }
        internal string? Body { get; private set; }
        internal string? IfNoneMatch { get; private set; }
        internal bool HasSessionCredentials { get; private set; }
        internal int RequestCount { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            Target = request.RequestUri?.OriginalString;
            Host = request.Headers.Host;
            IfNoneMatch = request.Headers.IfNoneMatch.SingleOrDefault()?.Tag;
            HasSessionCredentials = request.Headers.Contains("Cookie") || request.Headers.Contains("X-Nix-Internal-Secret")
                || request.Headers.Authorization is not null;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(HttpStatusCode.Created);
        }
    }

    public async ValueTask InitializeAsync()
    {
        var assets = _directory.CreateSubdirectory("assets");
        await File.WriteAllTextAsync(Path.Join(_directory.FullName, "index.html"), "web shell", Cancellation);
        await File.WriteAllTextAsync(Path.Join(_directory.FullName, "service-worker.js"), "worker", Cancellation);
        await File.WriteAllTextAsync(Path.Join(assets.FullName, "index-12345678.js"), "bundle", Cancellation);
        _client = _factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Nix:Web:Enabled", "true");
            builder.UseSetting("Nix:Web:Root", _directory.FullName);
            builder.UseSetting("Nix:Bff:PublicOrigin", "https://nix.example.org");
            builder.UseSetting("Nix:Web:BehindProxy", "true");
            builder.UseSetting("NIX_WEB_DEMO", "true");
            builder.UseSetting("NIX_RELEASE_COMMIT", "test-commit");
        }).CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://nix.example.org") });
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/w/123/settings")]
    [InlineData("/launch/new")]
    [InlineData("/links/token")]
    [InlineData("/setup")]
    public async Task A_navigation_receives_the_revalidating_shell_and_site_headers(string path)
    {
        using var result = await _client.GetAsync(new Uri(path, UriKind.Relative), Cancellation);
        Assert.Equal("web shell", await result.Content.ReadAsStringAsync(Cancellation));
        Assert.True(result.Headers.CacheControl?.NoCache);
        Assert.Equal("nosniff", Assert.Single(result.Headers.GetValues("X-Content-Type-Options")));
        Assert.Contains("frame-ancestors 'none'", Assert.Single(result.Headers.GetValues("Content-Security-Policy")), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("/healthz")]
    [InlineData("/internal/authz/items/123")]
    [InlineData("/collab/internal/imports/123")]
    [InlineData("/collab/metrics")]
    [InlineData("/assets/lost.js")]
    [InlineData("/public/v1/auth/jwks")]
    [InlineData("/mcp")]
    [InlineData("/api/v1/unknown")]
    public async Task Service_routes_and_missing_files_do_not_fall_back_to_the_shell(string path)
    {
        using var result = await _client.GetAsync(new Uri(path, UriKind.Relative), Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, result.StatusCode);
        Assert.NotEqual("web shell", await result.Content.ReadAsStringAsync(Cancellation));
    }

    [Fact]
    public async Task The_socket_decides_privacy_and_an_unrelated_host_cannot_serve_the_app()
    {
        using var result = await _client.GetAsync(new Uri("https://other.example.org/"), Cancellation);
        Assert.Equal(HttpStatusCode.MisdirectedRequest, result.StatusCode);
        using var health = await _client.GetAsync(new Uri("/api/v1/health/status", UriKind.Relative), Cancellation);
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);
    }

    [Theory]
    [InlineData("/demo/events/start", "https://nix.example.org", HttpStatusCode.NoContent)]
    [InlineData("/demo/events/first-task-change", "https://nix.example.org", HttpStatusCode.NoContent)]
    [InlineData("/demo/events/start?task=sample", "https://nix.example.org", HttpStatusCode.BadRequest)]
    [InlineData("/demo/events/start", "https://other.example.org", HttpStatusCode.BadRequest)]
    [InlineData("/demo/events/unknown", "https://nix.example.org", HttpStatusCode.NotFound)]
    public async Task Only_fixed_same_origin_demo_milestones_are_accepted(string path, string origin, HttpStatusCode status)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(path, UriKind.Relative));
        request.Headers.TryAddWithoutValidation("Origin", origin);
        using var result = await _client.SendAsync(request, Cancellation);
        Assert.Equal(status, result.StatusCode);
        Assert.True(result.Headers.CacheControl?.NoStore);
    }

    [Fact]
    public async Task Only_fingerprinted_assets_are_immutable()
    {
        using var bundle = await _client.GetAsync(new Uri("/assets/index-12345678.js", UriKind.Relative), Cancellation);
        Assert.Contains("immutable", bundle.Headers.CacheControl?.ToString(), StringComparison.Ordinal);
        using var worker = await _client.GetAsync(new Uri("/service-worker.js", UriKind.Relative), Cancellation);
        Assert.True(worker.Headers.CacheControl?.NoStore);
        using var config = await _client.GetAsync(new Uri("/web-config.json", UriKind.Relative), Cancellation);
        Assert.True(config.Headers.CacheControl?.NoStore);
        using var document = JsonDocument.Parse(await config.Content.ReadAsStringAsync(Cancellation));
        Assert.True(document.RootElement.GetProperty("demo").GetBoolean());
        Assert.Equal("test-commit", document.RootElement.GetProperty("release").GetProperty("commit").GetString());
        Assert.Collection(document.RootElement.EnumerateObject().Select(field => field.Name).Order(StringComparer.Ordinal),
            field => Assert.Equal("demo", field),
            field => Assert.Equal("landing", field),
            field => Assert.Equal("release", field));
    }

    public async ValueTask DisposeAsync()
    {
        _client?.Dispose();
        await _factory.DisposeAsync();
        _directory.Delete(recursive: true);
    }
}
