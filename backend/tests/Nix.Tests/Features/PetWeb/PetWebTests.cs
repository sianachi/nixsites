#pragma warning disable CA2000, CA1054 // Stub handlers are owned by the reader; test data are plain strings.
using System.Net;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Nix.Features.PetWeb;

namespace Nix.Tests.Features.PetWeb;

/// <summary>[SEC] The pet web reader: where it may go, what it hands back, and how a test host is mapped.</summary>
public sealed class PetWebTests
{
    private static readonly IReadOnlyDictionary<string, (IPAddress Address, int Port)> NoTestHosts = new Dictionary<string, (IPAddress, int)>();
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("8.8.8.8", true)]
    [InlineData("2606:4700:4700::1111", true)]
    [InlineData("10.1.2.3", false)]
    [InlineData("127.0.0.1", false)]
    [InlineData("169.254.169.254", false)]
    [InlineData("172.20.0.1", false)]
    [InlineData("192.168.1.1", false)]
    [InlineData("100.64.0.1", false)]
    [InlineData("0.0.0.0", false)]
    [InlineData("::1", false)]
    [InlineData("fe80::1", false)]
    [InlineData("fd00::1", false)]
    [InlineData("::ffff:10.0.0.1", false)]
    [InlineData("2002:0a00:0001::1", false)]
    [InlineData("2001:db8::1", false)]
    public void Only_public_addresses_pass(string address, bool expected) =>
        Assert.Equal(expected, PetWebEgress.IsPublic(IPAddress.Parse(address)));

    [Theory]
    [InlineData("https://example.com/page", true)]
    [InlineData("http://example.com/page?q=1", true)]
    [InlineData("https://example.com:8443/page", false)]
    [InlineData("https://user:pass@example.com/", false)]
    [InlineData("ftp://example.com/file", false)]
    [InlineData("http://localhost/", false)]
    [InlineData("http://intranet/", false)]
    [InlineData("http://printer.local/", false)]
    [InlineData("http://127.0.0.1/", false)]
    [InlineData("http://169.254.169.254/latest/meta-data", false)]
    [InlineData("http://[::1]/", false)]
    [InlineData("https://example.com/?token=ghp_abcdefghijklmnopqrstuvwxyz0123", false)]
    public void Urls_are_checked_before_any_request(string url, bool expected) =>
        Assert.Equal(expected, PetWebEgress.AllowedUrl(new Uri(url), NoTestHosts));

    [Fact]
    public void A_mapped_test_host_is_allowed_only_when_listed()
    {
        var mapped = new Dictionary<string, (IPAddress, int)> { ["fixture.nix.test"] = (IPAddress.Loopback, 8777) };

        Assert.True(PetWebEgress.AllowedUrl(new Uri("https://fixture.nix.test/jobs"), mapped));
        Assert.True(PetWebEgress.AllowedUrl(new Uri("https://fixture.nix.test/jobs"), NoTestHosts)); // an ordinary public name; DNS decides
        Assert.False(PetWebEgress.AllowedUrl(new Uri("http://127.0.0.1/jobs"), mapped));
    }

    [Fact]
    public async Task A_redirect_to_a_private_address_is_refused()
    {
        using var reader = Reader(new Stub(_ => Redirect("http://169.254.169.254/latest")));

        var refusal = await Assert.ThrowsAsync<PetWebException>(() => reader.ReadAsync("https://example.com/", Cancellation));

        Assert.Equal("blocked", refusal.Code);
    }

    [Fact]
    public async Task A_redirect_to_a_host_off_the_allowed_list_is_refused_when_a_list_applies()
    {
        using var reader = Reader(new Stub(request => request.RequestUri!.Host == "example.com" ? Redirect("https://other.example/x") : Html("<p>hi</p>")));

        var refusal = await Assert.ThrowsAsync<PetWebException>(() =>
            reader.ReadAsync("https://example.com/", host => host == "example.com", Cancellation));
        var open = await reader.ReadAsync("https://example.com/", Cancellation);

        Assert.Equal("blocked", refusal.Code);
        Assert.Equal("hi", open.Text.Trim());
    }

    [Fact]
    public async Task A_page_comes_back_as_capped_marked_text_with_links()
    {
        var long_ = new string('x', 9000);
        var html = "<html><head><title>Jobs</title><style>p{}</style></head><body><!-- hidden --><h1>Open roles</h1>"
            + "<a href=\"/jobs/a.html\">Role A</a> <script>alert(1)</script><p>" + long_ + "</p></body></html>";
        using var reader = Reader(new Stub(_ => Html(html)));

        var page = await reader.ReadAsync("https://example.com/jobs", Cancellation);

        Assert.Equal(PetWebReader.Notice, page.Notice);
        Assert.Equal("Jobs", page.Title);
        Assert.True(page.Truncated);
        Assert.Equal(PetWebReader.MaxTextChars, page.Text.Length);
        Assert.StartsWith("Open roles", page.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("alert", page.Text, StringComparison.Ordinal);
        Assert.Equal("https://example.com/jobs/a.html", Assert.Single(page.Links).Url);
    }

    [Fact]
    public async Task Binary_and_oversized_answers_are_refused()
    {
        using var binary = Reader(new Stub(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2, 3]) { Headers = { ContentType = new("image/png") } } }));
        using var huge = Reader(new Stub(_ => Html(new string('a', (2 << 20) + 10))));

        Assert.Equal("unsupported", (await Assert.ThrowsAsync<PetWebException>(() => binary.ReadAsync("https://example.com/a.png", Cancellation))).Code);
        Assert.Equal("too_large", (await Assert.ThrowsAsync<PetWebException>(() => huge.ReadAsync("https://example.com/big", Cancellation))).Code);
    }

    [Fact]
    public async Task A_page_that_trickles_its_body_is_cut_off_at_the_deadline()
    {
        using var slow = new PetWebReader(
            new ConfigurationBuilder().Build(), new Env("Production"), NullLogger<PetWebReader>.Instance,
            new Stub(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StreamContent(new StallingStream()) { Headers = { ContentType = new("text/html") } } }))
        { FetchDeadline = TimeSpan.FromMilliseconds(200) };

        Assert.Equal("failed", (await Assert.ThrowsAsync<PetWebException>(() => slow.ReadAsync("https://example.com/slow", Cancellation))).Code);
    }

    [Fact]
    public async Task Markup_that_defeats_the_parser_is_refused_not_a_server_error()
    {
        using var reader = Reader(new Stub(_ => Html(string.Concat(Enumerable.Repeat("<!--", 120_000)))));

        Assert.Equal("unsupported", (await Assert.ThrowsAsync<PetWebException>(() => reader.ReadAsync("https://example.com/x", Cancellation))).Code);
    }

    [Fact]
    public async Task A_search_returns_marked_links_and_refuses_a_credential()
    {
        const string results = "<a class=\"result__a\" href=\"//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=1\">Example <b>A</b></a><a class=\"result__snippet\" href=\"x\">The &amp; snippet</a>";
        using var reader = Reader(new Stub(_ => Html(results)));

        var found = await reader.SearchAsync("ebike deals", Cancellation);

        Assert.Equal(PetWebReader.Notice, found.Notice);
        var hit = Assert.Single(found.Results);
        Assert.Equal("https://example.org/a", hit.Url);
        Assert.Equal("Example A", hit.Title);
        Assert.Equal("The & snippet", hit.Snippet);
        await Assert.ThrowsAsync<PetWebException>(() => reader.SearchAsync("password: hunter2hunter2hunter2", Cancellation));
    }

    [Theory]
    [InlineData("Development", true)]
    [InlineData("Production", false)]
    public async Task The_test_host_map_works_only_in_development(string environment, bool reachable)
    {
        var seen = new List<Uri>();
        using var reader = Reader(new Stub(request => { seen.Add(request.RequestUri!); return Html("<p>ok</p>"); }), environment);

        var read = reader.ReadAsync("https://fixture.nix.test/jobs", Cancellation);

        if (reachable)
        {
            Assert.Equal("ok", (await read).Text);
            Assert.Equal("http://127.0.0.1:8777/jobs", Assert.Single(seen).ToString());
        }
        else
        {
            // Without the map the name is an ordinary public one: the real URL goes out, never the loopback one.
            await read;
            Assert.Equal("https://fixture.nix.test/jobs", Assert.Single(seen).ToString());
        }
    }

    private static PetWebReader Reader(HttpMessageHandler handler, string environment = "Production") => new(
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Nix:PetWeb:TestHosts:0"] = "fixture.nix.test=127.0.0.1:8777" }).Build(),
        new Env(environment), NullLogger<PetWebReader>.Instance, handler);

    private static HttpResponseMessage Html(string html) =>
        new(HttpStatusCode.OK) { Content = new StringContent(html, System.Text.Encoding.UTF8, "text/html") };

    private static HttpResponseMessage Redirect(string to) =>
        new(HttpStatusCode.Found) { Headers = { Location = new Uri(to) } };

    /// <summary>A body that never sends a byte until the caller gives up.</summary>
    private sealed class StallingStream : Stream
    {
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
            return 0;
        }

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    private sealed class Stub(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(answer(request));
    }

    private sealed class Env(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "test";
        public string ContentRootPath { get; set; } = "/";
        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } = null!;
    }
}
