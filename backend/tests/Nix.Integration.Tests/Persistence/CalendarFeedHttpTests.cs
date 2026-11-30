using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Integration.Tests.Harness;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// [SEC] The secret-URL calendar feed through the real pipeline: it reads as the person who made it, is
/// re-checked on every request, and every way it can be dead answers the same bare 404.
/// </summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class CalendarFeedHttpTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static readonly Guid Member = new("7b5b6000-3333-4333-8333-7b5b60000001");
    private static readonly Guid Container = new("7b5b6000-3333-4333-8333-7b5b60000002");
    private static readonly string Workspace = M0SchemaSeed.Alpha.WorkspaceId.ToString("D");

    private CalendarSyncHost _host = null!;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    private static Uri Guess => new($"{CalendarSyncHost.PublicOrigin}/public/v1/calendar/{new string('A', 43)}.ics");

    private static string Day(int offset) =>
        DateTime.UtcNow.Date.AddDays(offset).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        _host = await CalendarSyncHost.StartAsync(fixture);
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var open = RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId);
        var owner = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        await ExecuteAsync($$"""
            INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status, deprovisioned_at)
            VALUES ({{RawSql.Literal(Member)}}, {{tenant}}, 'feed-member', 'user', 'Member', 'feed-member@example.test', 'active', NULL);
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({{open}}, 'principal', {{RawSql.Literal(Member)}}, {{tenant}}, 'viewer', {{owner}}, now());
            INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties, views, lifecycle_state, purge_after, created_by, last_modified_by, created_at, last_modified_at)
            VALUES
              ({{RawSql.Literal(Container)}}, {{tenant}}, {{open}}, 'note', NULL, 1000, '{"title": "Private plans"}'::jsonb,
               '{"views": [{"id": "v1", "kind": "calendar", "name": "When", "dateProperty": "due"}]}'::jsonb, 'active', NULL, {{owner}}, {{owner}}, now(), now()),
              ('7b5b6000-3333-4333-8333-7b5b60000003', {{tenant}}, {{open}}, 'note', {{RawSql.Literal(Container)}}, 1100,
               ('{"title": "Pay rent; and, tax now", "due": "' || '{{Day(3)}}' || '", "description": "never leaves"}')::jsonb, NULL, 'active', NULL, {{owner}}, {{owner}}, now(), now()),
              ('7b5b6000-3333-4333-8333-7b5b60000004', {{tenant}}, {{open}}, 'note', {{RawSql.Literal(Container)}}, 1200,
               ('{"title": "Old thing", "due": "' || '{{Day(-10)}}' || '"}')::jsonb, NULL, 'active', NULL, {{owner}}, {{owner}}, now(), now()),
              ('7b5b6000-3333-4333-8333-7b5b60000005', {{tenant}}, {{open}}, 'note', {{RawSql.Literal(Container)}}, 1300,
               ('{"title": "Too old", "due": "' || '{{Day(-45)}}' || '"}')::jsonb, NULL, 'active', NULL, {{owner}}, {{owner}}, now(), now()),
              ('7b5b6000-3333-4333-8333-7b5b60000006', {{tenant}}, {{open}}, 'note', {{RawSql.Literal(Container)}}, 1400,
               ('{"title": "Too far", "due": "' || '{{Day(120)}}' || '"}')::jsonb, NULL, 'active', NULL, {{owner}}, {{owner}}, now(), now()),
              ('7b5b6000-3333-4333-8333-7b5b60000007', {{tenant}}, {{open}}, 'note', {{RawSql.Literal(Container)}}, 1500,
               ('{"title": "Locked away", "due": "' || '{{Day(4)}}' || '"}')::jsonb, NULL, 'active', NULL, {{owner}}, {{owner}}, now(), now());
            -- A lock covers the subtree through the closure table.
            INSERT INTO item_closure (descendant_id, ancestor_id, tenant_id, workspace_id, depth)
            SELECT id, id, tenant_id, workspace_id, 0 FROM item WHERE id::text LIKE '7b5b6000-3333-4333-8333-%'
            UNION ALL
            SELECT id, {{RawSql.Literal(Container)}}, tenant_id, workspace_id, 1 FROM item WHERE id::text LIKE '7b5b6000-3333-4333-8333-%' AND id <> {{RawSql.Literal(Container)}};
            """);
    }

    public async ValueTask DisposeAsync() => await _host.DisposeAsync();

    [Fact]
    public async Task A_feed_serves_titles_and_times_for_the_window_and_nothing_else()
    {
        var url = await CreateAsync();

        using var response = await _host.Client.GetAsync(url, Cancellation);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/calendar", response.Content.Headers.ContentType?.MediaType);
        Assert.Contains("private", response.Headers.CacheControl?.ToString(), StringComparison.Ordinal);
        Assert.Contains("max-age=300", response.Headers.CacheControl?.ToString(), StringComparison.Ordinal);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        var feed = await response.Content.ReadAsStringAsync(Cancellation);
        Assert.Contains("SUMMARY:Pay rent\\; and\\, tax now\r\n", feed, StringComparison.Ordinal);
        Assert.Contains($"DTSTART;VALUE=DATE:{Day(3).Replace("-", string.Empty, StringComparison.Ordinal)}", feed, StringComparison.Ordinal);
        Assert.Contains("SUMMARY:Old thing", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("Too old", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("Too far", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("never leaves", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("Private plans", feed, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Items_under_a_locked_container_never_appear_in_the_feed()
    {
        await ExecuteAsync($"""
            INSERT INTO item_lock (item_id, tenant_id, password_hash, locked_by, locked_at)
            VALUES ('{Container}', '{M0SchemaSeed.Alpha.TenantId}',
                    'pbkdf2-sha256$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', '{Member}', now())
            """);
        var url = await CreateAsync();

        var feed = await (await _host.Client.GetAsync(url, Cancellation)).Content.ReadAsStringAsync(Cancellation);

        Assert.DoesNotContain("Pay rent", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("Locked away", feed, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_personal_access_token_cannot_make_read_or_revoke_a_feed()
    {
        var token = await _host.AccessTokenAsync(
            TestTenants.ContextFor(M0SchemaSeed.Alpha.TenantId, M0SchemaSeed.Alpha.WorkspaceId, Member),
            [AccessTokenScopes.Read, AccessTokenScopes.Write, AccessTokenScopes.Admin]);

        foreach (var method in new[] { HttpMethod.Get, HttpMethod.Post, HttpMethod.Delete })
        {
            using var response = await _host.SendAsync(method, $"/api/v1/workspaces/{Workspace}/calendar-feed", token);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }
    }

    [Fact]
    public async Task Making_a_new_feed_ends_the_old_one_and_revoking_ends_the_new_one_with_the_same_answer_as_a_guess()
    {
        var bearer = await BearerAsync();
        var first = await CreateAsync(bearer);
        var second = await CreateAsync(bearer);

        Assert.NotEqual(first, second);
        var guess = await Dead(Guess);
        Assert.Equal(guess, await Dead(first));
        Assert.Equal(HttpStatusCode.OK, (await _host.Client.GetAsync(second, Cancellation)).StatusCode);

        using (var state = await _host.SendAsync(HttpMethod.Get, $"/api/v1/workspaces/{Workspace}/calendar-feed", bearer))
        {
            using var body = JsonDocument.Parse(await state.Content.ReadAsStringAsync(Cancellation));
            Assert.True(body.RootElement.GetProperty("active").GetBoolean());
            Assert.Equal(JsonValueKind.Null, body.RootElement.GetProperty("url").ValueKind);
        }

        using (var revoke = await _host.SendAsync(HttpMethod.Delete, $"/api/v1/workspaces/{Workspace}/calendar-feed", bearer))
        {
            Assert.Equal(HttpStatusCode.NoContent, revoke.StatusCode);
        }

        Assert.Equal(guess, await Dead(second));
        using var again = await _host.SendAsync(HttpMethod.Delete, $"/api/v1/workspaces/{Workspace}/calendar-feed", bearer);
        Assert.Equal(HttpStatusCode.NotFound, again.StatusCode);
        Assert.Equal(0L, await CountAsync("SELECT count(*) FROM calendar_feed WHERE revoked_at IS NULL"));
    }

    [Fact]
    public async Task Only_a_hash_of_the_secret_is_stored()
    {
        var url = await CreateAsync();
        var secret = url.Segments[^1][..^".ics".Length];

        Assert.Equal(0L, await CountAsync($"SELECT count(*) FROM calendar_feed WHERE secret_hash = '{secret}'"));
        Assert.Equal(1L, await CountAsync("SELECT count(*) FROM calendar_feed WHERE secret_hash ~ '^[0-9a-f]{64}$'"));
    }

    [Fact]
    public async Task A_feed_dies_with_the_membership_that_made_it()
    {
        var url = await CreateAsync();
        Assert.Equal(HttpStatusCode.OK, (await _host.Client.GetAsync(url, Cancellation)).StatusCode);

        await ExecuteAsync($"DELETE FROM workspace_member WHERE subject_id = '{Member}'");

        Assert.Equal(await Dead(Guess), await Dead(url));

        // Regaining access later does not revive the old URL.
        await ExecuteAsync($$"""
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({{RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId)}}, 'principal', {{RawSql.Literal(Member)}}, {{RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}}, 'viewer', {{RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId)}}, now());
            """);
        Assert.Equal(await Dead(Guess), await Dead(url));
    }

    [Fact]
    public async Task A_feed_dies_with_a_deprovisioned_person()
    {
        var url = await CreateAsync();

        await ExecuteAsync($"UPDATE principal SET status = 'deprovisioned', deprovisioned_at = now() WHERE principal_id = '{Member}'");

        Assert.Equal(await Dead(Guess), await Dead(url));
    }

    [Fact]
    public async Task A_feed_stops_while_a_workspace_password_closes_the_workspace()
    {
        var url = await CreateAsync();

        await ExecuteAsync($"""
            INSERT INTO workspace_lock (workspace_id, tenant_id, password_hash, locked_by, locked_at)
            VALUES ('{M0SchemaSeed.Alpha.WorkspaceId}', '{M0SchemaSeed.Alpha.TenantId}',
                    'pbkdf2-sha256$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', '{M0SchemaSeed.Alpha.PrincipalId}', now())
            """);

        Assert.Equal(await Dead(Guess), await Dead(url));
    }

    [Fact]
    public async Task A_workspace_that_is_not_visible_cannot_get_a_feed()
    {
        var bearer = await BearerAsync(Member);
        using var response = await _host.SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{Guid.NewGuid():D}/calendar-feed", bearer);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Reads_are_rate_limited_per_address()
    {
        var url = await CreateAsync();
        using var factory = _host.Factory.WithWebHostBuilder(host => host.UseSetting("Nix:RateLimits:PublicLinkReadsPerMinute", "2"));
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 4; i++)
        {
            using var response = await client.GetAsync(new Uri(url.PathAndQuery, UriKind.Relative), Cancellation);
            statuses.Add(response.StatusCode);
        }

        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.OK, HttpStatusCode.TooManyRequests, HttpStatusCode.TooManyRequests], statuses);
    }

    // The status and the exact body: every dead feed must look like every other, and like a guess.
    private async Task<string> Dead(Uri url)
    {
        using var response = await _host.Client.GetAsync(url, Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        return await response.Content.ReadAsStringAsync(Cancellation);
    }

    private async Task<string> BearerAsync(Guid? principal = null) =>
        await _host.BearerAsync(await _host.SignInAsync(
            TestTenants.ContextFor(M0SchemaSeed.Alpha.TenantId, M0SchemaSeed.Alpha.WorkspaceId, principal ?? Member)));

    private async Task<Uri> CreateAsync(string? bearer = null)
    {
        bearer ??= await BearerAsync();
        using var response = await _host.SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{Workspace}/calendar-feed", bearer);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return new Uri(body.RootElement.GetProperty("url").GetString()!);
    }

    private async Task ExecuteAsync(string sql)
    {
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, sql);
        }
    }

    private async Task<long> CountAsync(string sql)
    {
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            return long.Parse(await RawSql.TextAsync(connection, transaction: null, $"SELECT ({sql})::text") ?? "0", CultureInfo.InvariantCulture);
        }
    }
}
