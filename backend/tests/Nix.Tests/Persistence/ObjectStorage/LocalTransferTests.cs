using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Nix.Persistence.ObjectStorage;
using Nix.Tests.Harness;
using Nix.Tests.Support;

namespace Nix.Tests.Persistence.ObjectStorage;

public sealed class LocalTransferTests : IAsyncLifetime
{
    private const string Key = "files/versions/123/456";
    private const string Origin = "https://nix.example.org";
    private const string Body = "local object";
    private static string Checksum => Convert.ToHexStringLower(SHA256.HashData("local object"u8));
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private readonly DirectoryInfo _root = Directory.CreateTempSubdirectory("nix-local-");
    private readonly Guid _id = Guid.NewGuid();
    private readonly TransferClock _clock = new();
    private readonly ContractHostFactory _parent = new();
    private WebApplicationFactory<Program> _app = null!;
    private HttpClient _client = null!;
    private ObjectCapabilitySigner Signer => _app.Services.GetRequiredService<ObjectCapabilitySigner>();
    private string Private => Path.Join(_root.FullName, "private");
    private string Published => Path.Join(_root.FullName, "published");
    private string ObjectFile => Path.Join(Private, "objects", Key);

    public async ValueTask InitializeAsync()
    {
        foreach (var kind in new[] { "private", "published" })
        {
            var volume = _root.CreateSubdirectory(kind);
            await File.WriteAllTextAsync(Path.Join(volume.FullName, ".nix-store"), $"{_id:N}:{kind}", Cancellation);
        }
        await File.WriteAllTextAsync(Path.Join(_root.CreateSubdirectory("web").FullName, "index.html"), "shell", Cancellation);
        Start();
    }

    private void Start()
    {
        _app = _parent.WithWebHostBuilder(builder =>
        {
            builder.ConfigureServices(services => services.AddSingleton<TimeProvider>(_clock));
            builder.UseSetting("Nix:Web:Enabled", "true");
            builder.UseSetting("Nix:Web:BehindProxy", "true");
            builder.UseSetting("Nix:Web:Root", Path.Join(_root.FullName, "web"));
            builder.UseSetting("Nix:Bff:PublicOrigin", Origin);
            builder.UseSetting("Nix:Bff:DataProtectionKeysPath", Path.Join(_root.FullName, "keys"));
            builder.UseSetting("Nix:ObjectStorage:Provider", "local");
            builder.UseSetting("Nix:ObjectStorage:Path", Private);
            builder.UseSetting("Nix:ObjectStorage:PublicationPath", Published);
            builder.UseSetting("Nix:ObjectStorage:StoreId", _id.ToString("N"));
        });
        _client = _app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri(Origin) });
    }

    [Fact]
    public async Task Bound_upload_range_read_and_delete_survive_an_application_restart()
    {
        var upload = Signer.PutSized(Key, Body.Length);
        var download = Signer.GetForBrowser(Key, "report.txt", "text/plain", inline: true);
        Assert.DoesNotContain(Key, upload.Url.ToString(), StringComparison.Ordinal);
        using var written = await PutAsync(upload, Body);
        Assert.Equal(HttpStatusCode.OK, written.StatusCode);
        Assert.Equal(Body, await File.ReadAllTextAsync(ObjectFile, Cancellation));
        _client.Dispose();
        await _app.DisposeAsync();
        Start();
        using var read = new HttpRequestMessage(HttpMethod.Get, download.Url);
        read.Headers.Range = new RangeHeaderValue(1, 4);
        using var result = await _client.SendAsync(read, Cancellation);
        Assert.Equal(HttpStatusCode.PartialContent, result.StatusCode);
        Assert.Equal("ocal", await result.Content.ReadAsStringAsync(Cancellation));
        Assert.Equal("text/plain", result.Content.Headers.ContentType?.MediaType);
        Assert.Equal("inline", result.Content.Headers.ContentDisposition?.DispositionType);
        Assert.True(result.Headers.CacheControl?.Private);
        using var deleted = await _client.DeleteAsync(Signer.Delete(Key).Url, Cancellation);
        using var again = await _client.DeleteAsync(Signer.Delete(Key).Url, Cancellation);
        using var missing = await _client.GetAsync(download.Url, Cancellation);
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, again.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }

    [Fact]
    public async Task Only_a_valid_capability_reaches_a_private_object()
    {
        var get = Signer.Get(Key).Url;
        var stale = new ObjectCapabilitySigner(_app.Services.GetRequiredService<ObjectStorageOptions>(),
            new FixedTimeProvider(DateTimeOffset.UnixEpoch));
        _client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "not-a-grant");
        _client.DefaultRequestHeaders.Add("Cookie", "nix=fake");
        foreach (var url in new[] { new Uri(get, "/storage/transfer"), new Uri(get + "x"), Signer.Delete(Key).Url,
            Signer.Put(Key).Url, stale.Get(Key).Url, new Uri(get + "&cap=again") })
        {
            using var denied = await _client.GetAsync(url, Cancellation);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        }
        using var unsigned = await _client.GetAsync(new Uri(get, "/objects/" + Key), Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, unsigned.StatusCode);
        Assert.Throws<ArgumentException>(() => Signer.Get("../tenant"));
        Assert.Throws<ArgumentException>(() => Signer.Get("files/%2e%2e/foreign"));
    }

    [Fact]
    public async Task Failed_uploads_never_replace_a_good_object_or_publish_partial_bytes()
    {
        var upload = Signer.PutSized(Key, Body.Length);
        using var shortWrite = await PutAsync(upload, "short");
        Assert.Equal(HttpStatusCode.Forbidden, shortWrite.StatusCode);
        Assert.False(File.Exists(ObjectFile));
        using var written = await PutAsync(upload, Body);
        Assert.Equal(HttpStatusCode.OK, written.StatusCode);
        using var badChecksum = await PutAsync(Signer.PutVerified(Key, Body.Length, Checksum), "other object", Checksum);
        Assert.Equal(HttpStatusCode.BadRequest, badChecksum.StatusCode);
        Assert.Equal(Body, await File.ReadAllTextAsync(ObjectFile, Cancellation));
        Assert.Empty(Directory.EnumerateFiles(Path.Join(Private, ".staging")));
    }

    [Fact]
    public async Task Create_only_writes_are_atomic_and_publication_is_separate()
    {
        var sites = SiteCapabilitySigner.For(_app.Services.GetRequiredService<ObjectStorageOptions>(), "nix-sites", _clock);
        var upload = sites.PutImmutableVerified(Key, Body.Length, Checksum);
        using var incomplete = await PutAsync(upload, Body, Checksum);
        Assert.Equal(HttpStatusCode.Forbidden, incomplete.StatusCode);
        var results = await Task.WhenAll(PutAsync(upload, Body, Checksum, true), PutAsync(upload, Body, Checksum, true));
        using var first = results[0];
        using var second = results[1];
        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.PreconditionFailed], results.Select(r => r.StatusCode).Order().ToArray());
        using var missing = await _client.GetAsync(Signer.Get(Key).Url, Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        Assert.Equal(Body, await File.ReadAllTextAsync(Path.Join(Published, "objects", Key), Cancellation));
    }

    [Fact]
    public async Task A_parent_link_cannot_put_storage_inside_the_web_root()
    {
        var alias = Path.Join(_root.FullName, "alias");
        Directory.CreateSymbolicLink(alias, Path.Join(_root.FullName, "web"));
        var nested = Directory.CreateDirectory(Path.Join(alias, "files"));
        await File.WriteAllTextAsync(Path.Join(nested.FullName, ".nix-store"), $"{_id:N}:private", Cancellation);
        await using var invalid = _app.WithWebHostBuilder(builder => builder.UseSetting("Nix:ObjectStorage:Path", nested.FullName));
        var failure = Assert.Throws<InvalidOperationException>(() => invalid.CreateClient());
        Assert.Contains("must be separate", failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Symlinked_paths_and_replaced_volumes_fail_closed()
    {
        Directory.CreateSymbolicLink(Path.Join(Private, "objects", "files"), Published);
        using var escape = await PutAsync(Signer.PutSized(Key, Body.Length), Body);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, escape.StatusCode);
        Assert.False(Directory.Exists(Path.Join(Published, "versions")));
        await File.WriteAllTextAsync(Path.Join(Private, ".nix-store"), "wrong", Cancellation);
        using var missing = await PutAsync(Signer.PutSized("new", Body.Length), Body);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, missing.StatusCode);
    }

    [Fact]
    public async Task A_short_body_is_not_published_and_the_same_grant_can_be_retried()
    {
        var upload = Signer.PutSized(Key, Body.Length);
        using var incomplete = new StringContent("local", Encoding.UTF8);
        incomplete.Headers.ContentLength = Body.Length;
        incomplete.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        using var result = await _client.PutAsync(upload.Url, incomplete, Cancellation);
        Assert.Equal(HttpStatusCode.BadRequest, result.StatusCode);
        Assert.False(File.Exists(ObjectFile));
        Assert.Empty(Directory.EnumerateFiles(Path.Join(Private, ".staging")));
        using var retry = await PutAsync(upload, Body);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
    }

    [Fact]
    public void Private_cleanup_waits_for_a_transfer_started_just_before_expiry()
    {
        var upload = Signer.PutSized(Key, Body.Length);
        Assert.True(Signer.GetCleanupNotBefore() > upload.ExpiresAt.AddMinutes(30));
    }

    [Fact]
    public async Task An_expired_host_manifest_cannot_reappear_after_withdrawal()
    {
        var sites = SiteCapabilitySigner.For(_app.Services.GetRequiredService<ObjectStorageOptions>(), "nix-sites", _clock);
        const string manifest = "sites/hosts/example.org.json";
        var upload = sites.PutHostManifest(manifest, Body.Length, Checksum);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var body = new PausedUpload(release.Task);
        var withdrawal = WithdrawWhilePausedAsync(body.Started.Task);
        HttpContext completed;
        try
        {
            completed = await StartUpload(upload.Url, body, Checksum);
        }
        finally
        {
            await withdrawal;
        }
        Assert.Equal(StatusCodes.Status403Forbidden, completed.Response.StatusCode);
        Assert.False(File.Exists(Path.Join(Published, "objects", manifest)));
        Assert.Empty(Directory.EnumerateFiles(Path.Join(Published, ".staging")));

        async Task WithdrawWhilePausedAsync(Task started)
        {
            try
            {
                await started.WaitAsync(TimeSpan.FromSeconds(10), Cancellation);
                _clock.Now = upload.ExpiresAt;
                using var withdrawn = await _client.DeleteAsync(sites.DeleteHostManifest(manifest).Url, Cancellation);
                Assert.Equal(HttpStatusCode.NoContent, withdrawn.StatusCode);
            }
            finally
            {
                release.SetResult();
            }
        }
    }

    private sealed class TransferClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public async Task Busy_transfers_refuse_excess_work_without_blocking_the_app_and_release_their_slots()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var bodies = Enumerable.Range(0, 32).Select(_ => new PausedUpload(release.Task)).ToArray();
        var pending = bodies.Select((body, index) =>
            StartUpload(Signer.PutSized($"pending/{index}", Body.Length).Url, body)).ToArray();
        var extra = Signer.PutSized(Key, Body.Length);
        HttpContext[] completed;
        try
        {
            await Task.WhenAll(bodies.Select(body => body.Started.Task)).WaitAsync(TimeSpan.FromSeconds(10), Cancellation);
            using var busy = await PutAsync(extra, Body);
            Assert.Equal(HttpStatusCode.TooManyRequests, busy.StatusCode);
            Assert.NotNull(busy.Headers.RetryAfter);
            Assert.False(File.Exists(ObjectFile));
            using var shell = await _client.GetAsync(new Uri("/", UriKind.Relative), Cancellation);
            Assert.Equal(HttpStatusCode.OK, shell.StatusCode);
        }
        finally
        {
            release.SetResult();
            completed = await Task.WhenAll(pending);
            foreach (var body in bodies)
            {
                await body.DisposeAsync();
            }
        }
        Assert.All(completed, context => Assert.Equal(StatusCodes.Status200OK, context.Response.StatusCode));
        using var retry = await PutAsync(extra, Body);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
    }

    private Task<HttpContext> StartUpload(Uri url, Stream body, string? checksum = null) =>
        _app.Server.SendAsync(context =>
        {
            context.Request.Method = HttpMethods.Put;
            context.Request.Host = HostString.FromUriComponent(url);
            context.Request.Scheme = url.Scheme;
            context.Request.Path = url.AbsolutePath;
            context.Request.QueryString = QueryString.FromUriComponent(url);
            context.Request.ContentLength = Body.Length;
            context.Request.ContentType = "application/octet-stream";
            if (checksum is not null)
            {
                context.Request.Headers["x-amz-checksum-sha256"] = Convert.ToBase64String(Convert.FromHexString(checksum));
            }
            context.Request.Body = body;
        }, Cancellation);

    private sealed class PausedUpload(Task release) : MemoryStream(Encoding.UTF8.GetBytes(Body))
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            Started.TrySetResult();
            await release.WaitAsync(cancellationToken);
            return await base.ReadAsync(buffer, cancellationToken);
        }
    }

    [Fact]
    public async Task An_upload_larger_than_free_space_is_refused_before_staging()
    {
        var upload = Signer.PutSized(Key, long.MaxValue);
        using var content = new StringContent(Body, Encoding.UTF8);
        content.Headers.ContentLength = long.MaxValue;
        content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        using var result = await _client.PutAsync(upload.Url, content, Cancellation);
        Assert.Equal(HttpStatusCode.InsufficientStorage, result.StatusCode);
        Assert.False(File.Exists(ObjectFile));
        Assert.Empty(Directory.EnumerateFiles(Path.Join(Private, ".staging")));
    }

    [Fact]
    public async Task Missing_storage_does_not_count_as_a_successful_cleanup()
    {
        using var missingKey = await _client.DeleteAsync(Signer.Delete(Key).Url, Cancellation);
        Assert.Equal(HttpStatusCode.NoContent, missingKey.StatusCode);
        Directory.Move(Path.Join(Private, "objects"), Path.Join(Private, "offline"));
        using var missingVolume = await _client.DeleteAsync(Signer.Delete(Key).Url, Cancellation);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, missingVolume.StatusCode);
        using var read = await _client.GetAsync(Signer.Get(Key).Url, Cancellation);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, read.StatusCode);
    }

    [Fact]
    public async Task Restart_scavenges_only_abandoned_staging_objects()
    {
        _client.Dispose();
        await _app.DisposeAsync();
        var staging = Path.Join(Private, ".staging");
        var old = Path.Join(staging, Guid.NewGuid().ToString("N") + ".part");
        var active = Path.Join(staging, Guid.NewGuid().ToString("N") + ".part");
        var unknown = Path.Join(staging, "other.part");
        foreach (var path in new[] { old, active, unknown })
        {
            await File.WriteAllTextAsync(path, Body, Cancellation);
        }
        File.SetLastWriteTimeUtc(old, DateTime.UtcNow.AddHours(-3));
        File.SetLastWriteTimeUtc(unknown, DateTime.UtcNow.AddHours(-3));
        Start();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while (File.Exists(old))
        {
            await Task.Delay(10, deadline.Token);
        }
        Assert.True(File.Exists(active));
        Assert.True(File.Exists(unknown));
    }

    private async Task<HttpResponseMessage> PutAsync(ObjectCapability upload, string body, string? checksum = null, bool createOnly = false)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, upload.Url)
        {
            Content = new StringContent(body, Encoding.UTF8),
        };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        if (checksum is not null)
        {
            request.Headers.Add("X-Amz-Checksum-Sha256", Convert.ToBase64String(Convert.FromHexString(checksum)));
        }
        if (createOnly)
        {
            request.Headers.IfNoneMatch.Add(EntityTagHeaderValue.Any);
        }
        return await _client.SendAsync(request, Cancellation);
    }

    public async ValueTask DisposeAsync()
    {
        _client?.Dispose();
        await _app.DisposeAsync();
        await _parent.DisposeAsync();
        _root.Delete(recursive: true);
    }
}
