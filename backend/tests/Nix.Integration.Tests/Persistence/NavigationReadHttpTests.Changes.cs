using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    private const string Changes = "/api/v1/me/changes/stream";

    private static object Subscription(params Guid[] notes) => SubscriptionAt(0, notes);

    private async Task<object> FromCurrentAsync(Guid openNote, params Guid[] other)
    {
        var snapshot = await ReadAsync($"/api/v1/items/{openNote:D}/comments");
        var current = snapshot["revision"]!.GetValue<long>();
        Assert.True(current > 0);
        return SubscriptionAt(current, [openNote, .. other]);
    }

    private static object SubscriptionAt(long current, params Guid[] notes) => new
    {
        inbox = 0,
        unread = 0,
        comments = notes.Select((id, index) => new { itemId = id, revision = index == 0 ? current : 0 }).ToArray(),
    };

    private static async Task<HttpResponseMessage> SubscribeAsync(SiteHttpHost host, string bearer, object body)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, Changes);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        request.Content = JsonContent.Create(body);
        return await host.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Cancellation);
    }

    private static async Task<JsonNode> FrameAsync(StreamReader reader, int timeoutSeconds = 4, bool skipIdle = false)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));
        while (true)
        {
            var line = await reader.ReadLineAsync(deadline.Token);
            Assert.NotNull(line);
            Assert.StartsWith("data: ", line, StringComparison.Ordinal);
            Assert.Equal("", await reader.ReadLineAsync(deadline.Token));
            var result = JsonNode.Parse(line[6..])!;
            Assert.Equal(4, result.AsObject().Count);
            // A repair heartbeat can already be buffered when the write commits. Return any
            // payload or state change to the caller, under the original delivery deadline.
            if (!skipIdle || result["state"]!.GetValue<string>() != "ok" || result["inbox"] is not null
                || result["comments"]!.AsArray().Count != 0 || result["denied"]!.AsArray().Count != 0)
            {
                return result;
            }
        }
    }

    private async Task<Guid> NewCommentNoteAsync()
    {
        var note = await WriteAsync(HttpMethod.Post, $"{Workspace}/items", new { type = "note", title = "Private note" });
        var id = note["id"]!.GetValue<Guid>();
        await WriteAsync(HttpMethod.Put, $"/api/v1/items/{id:D}/settings", new { comments = true });
        return id;
    }

    [Fact]
    public async Task DefaultStreamIsBoundedAndForAuthenticatedBrowsersOnly()
    {
        var host = _host;
        using var subscription = await SubscribeAsync(host, _session, Subscription());
        subscription.EnsureSuccessStatusCode();
        var browser = _session;
        var token = await host.TokenAsync(TestTenants.AlphaContext);
        var pet = host.PetTurnToken(TestTenants.AlphaContext);
        using var body = JsonContent.Create(Subscription());
        using var anonymous = await host.Client.PostAsync(new Uri(Changes, UriKind.Relative), body, Cancellation);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        foreach (var credential in new[] { token, pet })
        {
            foreach (var path in new[] { Changes, Changes + "/" })
            {
                using var refused = await host.SendAsync(HttpMethod.Post, path, credential, Subscription());
                Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
            }
        }
        var note = Guid.NewGuid();
        foreach (var request in new object[]
        {
            Subscription(Guid.Empty),
            Subscription(note, note),
            Subscription(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid()),
            new { comments = Array.Empty<object>() },
            new { inbox = -1, unread = 0, comments = Array.Empty<object>() },
            new { inbox = 1, comments = Array.Empty<object>() },
            new { comments = new object?[] { null } },
            new { comments = new[] { new { itemId = note, revision = 9007199254740992L } } },
        })
        {
            using var invalid = await SubscribeAsync(host, browser, request);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }
    }

    [Fact]
    public async Task ActiveStreamsAreBoundedAndHoldNoTenantTransactionWhileIdle()
    {
        var host = _host;
        var token = _session;
        using var one = await SubscribeAsync(host, token, Subscription());
        using var two = await SubscribeAsync(host, token, Subscription());
        Assert.True(one.Headers.CacheControl!.NoStore);
        Assert.Equal("text/event-stream", one.Content.Headers.ContentType!.MediaType);
        Assert.Equal("no", Assert.Single(one.Headers.GetValues("X-Accel-Buffering")));
        using var three = await SubscribeAsync(host, token, Subscription());
        Assert.Equal(HttpStatusCode.TooManyRequests, three.StatusCode);
        Assert.Equal(TimeSpan.FromSeconds(5), three.Headers.RetryAfter!.Delta);
        using var watch = await host.SendAsync(HttpMethod.Get, "/api/v1/me/notifications/watch?after=0", token);
        Assert.Equal(HttpStatusCode.TooManyRequests, watch.StatusCode);
        Assert.Equal(TimeSpan.FromSeconds(5), watch.Headers.RetryAfter!.Delta);
        var connection = await fixture.OpenSuperuserConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            Assert.False(await RawSql.BooleanAsync(connection, """
                SELECT EXISTS (
                    SELECT FROM pg_stat_activity
                    WHERE datname = current_database() AND state = 'idle in transaction' AND pid <> pg_backend_pid()
                )
                """));
        }
        one.Dispose();
        for (var attempt = 0; attempt < 30; attempt++)
        {
            using var replacement = await SubscribeAsync(host, token, Subscription());
            if (replacement.IsSuccessStatusCode)
            {
                return;
            }
            await Task.Delay(50, Cancellation);
        }
        Assert.Fail("Cancellation must free a slot.");
    }

    [Fact]
    public async Task AnotherCoreInstanceWakesThisSessionAfterCommitAndOnlySendsAuthorizedRevisions()
    {
        var note = await NewCommentNoteAsync();
        await using var readerHost = SiteHttpHost.Create(fixture);
        var session = await readerHost.InteractiveTokenAsync(TestTenants.AlphaContext);
        var writerHost = _host;
        var writer = _session;
        var beta = M0SchemaSeed.Beta.ItemId;
        var missing = Guid.NewGuid();
        using var stream = await SubscribeAsync(readerHost, session, await FromCurrentAsync(note, beta, missing));
        using var frames = new StreamReader(await stream.Content.ReadAsStreamAsync(Cancellation));
        var initial = await FrameAsync(frames);
        Assert.Equal(new[] { beta, missing }, initial["denied"]!.AsArray().Select(id => id!.GetValue<Guid>()));
        Assert.Empty(initial["comments"]!.AsArray());
        using var result = await writerHost.SendAsync(HttpMethod.Post, $"/api/v1/items/{note:D}/comments",
            writer, new { body = "Other instance" });
        result.EnsureSuccessStatusCode();
        var change = await FrameAsync(frames);
        var comment = Assert.Single(change["comments"]!.AsArray())!;
        Assert.Equal(2, comment.AsObject().Count);
        Assert.Equal(note, comment["itemId"]!.GetValue<Guid>());
        Assert.Empty(change["denied"]!.AsArray());
        var snapshot = await ReadAsync($"/api/v1/items/{note:D}/comments");
        Assert.True(JsonNode.DeepEquals(snapshot["revision"], comment["revision"]));
        Assert.DoesNotContain("Other instance", change.ToJsonString(), StringComparison.Ordinal);
    }

    private sealed class LostSignals : IChangeWakeups
    {
        public Task NextSignal { get; } = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously).Task;
    }

    [Fact]
    public async Task AnUnavailableListenerStillRechecksIdleSubscriptionsAndCatchesMissedChanges()
    {
        var item = await NewCommentNoteAsync();
        await using var subscriber = SiteHttpHost.Create(fixture,
            services: services => services.AddSingleton<IChangeWakeups>(new LostSignals()));
        var credential = await subscriber.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var response = await SubscribeAsync(subscriber, credential, await FromCurrentAsync(item));
        using var frames = new StreamReader(await response.Content.ReadAsStreamAsync(Cancellation));
        Assert.Empty((await FrameAsync(frames))["comments"]!.AsArray());
        await WriteAsync(HttpMethod.Post, $"/api/v1/items/{item:D}/comments", new { body = "During listener outage" });
        Assert.Equal(item, Assert.Single((await FrameAsync(frames, 15))["comments"]!.AsArray())!["itemId"]!.GetValue<Guid>());
    }

    [Theory]
    [InlineData("session")]
    [InlineData("expiry")]
    [InlineData("disabled")]
    [InlineData("membership")]
    [InlineData("lock")]
    public async Task ActiveStreamRechecksSessionAndNoteAccessBeforeDelivery(string revoke)
    {
        var id = await NewCommentNoteAsync();
        // Have the other host ready before subscribing and keep it alive through delivery.
        await using var writerHost = revoke == "lock" ? SiteHttpHost.Create(fixture) : null;
        var writer = writerHost is null ? null : await writerHost.InteractiveTokenAsync(TestTenants.AlphaContext);
        using var stream = await SubscribeAsync(_host, _session, await FromCurrentAsync(id));
        using var frames = new StreamReader(await stream.Content.ReadAsStreamAsync(Cancellation));
        Assert.Equal("ok", (await FrameAsync(frames))["state"]!.GetValue<string>());
        if (writerHost is not null)
        {
            Assert.NotNull(writer);
            using var locked = await writerHost.SendAsync(HttpMethod.Put, $"/api/v1/items/{id:D}/lock", writer, new { password = "local-lock-test" });
            locked.EnsureSuccessStatusCode();
        }

        var sql = revoke switch
        {
            "session" => "UPDATE browser_session SET revoked_at = now()",
            "expiry" => "UPDATE browser_session SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'",
            "disabled" => $"UPDATE principal SET status = 'suspended' WHERE principal_id = '{TestTenants.AlphaPrincipal:D}'",
            "membership" => $"DELETE FROM workspace_member WHERE workspace_id = '{TestTenants.AlphaWorkspace:D}'",
            _ => null,
        };
        if (sql is not null)
        {
            var connection = await fixture.OpenMigratorConnectionAsync();
            await using (connection.ConfigureAwait(false))
            {
                await RawSql.ExecuteAsync(connection, null, sql);
                await RawSql.ExecuteAsync(connection, null, "NOTIFY nix_browser_changes; NOTIFY nix_browser_changes");
            }
        }

        var after = await FrameAsync(frames, skipIdle: true);
        Assert.Empty(after["comments"]!.AsArray());
        Assert.Null(after["inbox"]);
        if (revoke is "membership" or "lock")
        {
            Assert.Equal(id, Assert.Single(after["denied"]!.AsArray())!.GetValue<Guid>());
        }
        else
        {
            Assert.Equal("ended", after["state"]!.GetValue<string>());
            Assert.Empty(after["denied"]!.AsArray());
        }
    }
}
