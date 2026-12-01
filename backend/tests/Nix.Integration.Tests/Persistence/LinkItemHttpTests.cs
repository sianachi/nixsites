using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions.Workers;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Features.Tokens;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Workers;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// [SEC] Link items through the real pipeline: a link tells a viewer nothing about a target that viewer cannot read now.
/// </summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class LinkItemHttpTests : IAsyncLifetime
{
    private const string InternalSecret = "link-item-http-internal-secret";
    private readonly NixPostgresFixture _fixture;
    private readonly WorkerCapabilityRegistry _capabilities = new();
    private WebApplicationFactory<Program> _factory = null!;
    private HttpClient _client = null!;

    public LinkItemHttpTests(NixPostgresFixture fixture) => _fixture = fixture;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    private static readonly Guid WorkspaceB = new("4c4c0000-1111-4111-8111-4c4c00000001");
    private static readonly Guid Viewer = new("4c4c0000-1111-4111-8111-4c4c00000002");
    private static readonly Guid WorkspaceA = M0SchemaSeed.Alpha.WorkspaceId;

    public async ValueTask InitializeAsync()
    {
        await _fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(_fixture);
        string signingKey;
        using (var key = ECDsa.Create(ECCurve.NamedCurves.nistP256))
        {
            signingKey = key.ExportECPrivateKeyPem();
        }

        _factory = new ConfiguredApplicationFactory(_capabilities, new Dictionary<string, string?>
        {
            ["ConnectionStrings:Nix"] = _fixture.ApplicationConnectionString,
            [InternalBoundaryMiddleware.SecretConfigurationKey] = InternalSecret,
            [SelfIssuedTokenService.IssuerConfigurationKey] = "https://core.link-item-http.test",
            [SelfIssuedTokenService.AudienceConfigurationKey] = "nix",
            [SelfIssuedTokenService.KeyIdConfigurationKey] = "link-item-http-key",
            [SelfIssuedTokenService.SigningKeyConfigurationKey] = signingKey,
            ["Nix:Collaboration:BaseUrl"] = "http://127.0.0.1:8100",
            ["Nix:ObjectStorage:Endpoint"] = "http://127.0.0.1:7070",
            ["Nix:ObjectStorage:Region"] = "us-east-1",
            ["Nix:ObjectStorage:Bucket"] = "nix-objects",
            ["Nix:ObjectStorage:AccessKey"] = "lock-access",
            ["Nix:ObjectStorage:SecretKey"] = "lock-secret",
        });
        _client = _factory.CreateClient();
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var owner = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        await ExecuteAsync($$"""
            INSERT INTO workspace (workspace_id, tenant_id, name, version_retention_days, coalesce_window_min, storage_quota_bytes, created_at)
            VALUES ({{RawSql.Literal(WorkspaceB)}}, {{tenant}}, 'Other workspace', 30, 10, 1073741824, now());
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({{RawSql.Literal(WorkspaceB)}}, 'principal', {{owner}}, {{tenant}}, 'owner', {{owner}}, now());
            INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status, deprovisioned_at)
            VALUES ({{RawSql.Literal(Viewer)}}, {{tenant}}, 'link-viewer', 'user', 'Viewer', 'link-viewer@example.test', 'active', NULL);
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({{RawSql.Literal(WorkspaceA)}}, 'principal', {{RawSql.Literal(Viewer)}}, {{tenant}}, 'editor', {{owner}}, now());
            """);
        var now = DateTimeOffset.UtcNow;
        _capabilities.Replace(new WorkerCapabilityAdvertisement(
            Nix.Workers.ExportCapabilityAdvertiser.InstanceId,
            "export",
            now,
            now.AddMinutes(2),
            [new ExportFormatCapability(
                "pdf",
                "PDF",
                "pdf",
                "application/pdf",
                Lossless: false,
                DeclaredLoss: ["Interactive behavior is flattened."])]));
    }

    private async Task ExecuteAsync(string sql)
    {
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, sql);
        }
    }

    public async ValueTask DisposeAsync()
    {
        _client.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task A_link_names_its_target_only_to_a_viewer_who_can_read_it()
    {
        var owner = await AccessTokenAsync("link-owner", M0SchemaSeed.Alpha.PrincipalId);
        var viewer = await AccessTokenAsync("link-viewer", Viewer);
        var secret = await CreateItemAsync(owner, WorkspaceB, "Secret plan");
        var link = await CreateLinkAsync(owner, WorkspaceA, secret);
        Assert.Equal("Link", await TitleAsync(viewer, link));
        var named = await CreateLinkAsync(owner, WorkspaceA, secret, "Roadmap");
        Assert.Equal("Roadmap", await TitleAsync(viewer, named));

        using (var mine = await SendAsync(HttpMethod.Get, $"/api/v1/items/{link}/link", owner))
        {
            using var body = JsonDocument.Parse(await mine.Content.ReadAsStringAsync(Cancellation));
            Assert.Equal("available", body.RootElement.GetProperty("state").GetString());
            var target = body.RootElement.GetProperty("target");
            Assert.Equal(secret, target.GetProperty("itemId").GetGuid());
            Assert.Equal(WorkspaceB, target.GetProperty("workspaceId").GetGuid());
            Assert.Equal("Secret plan", target.GetProperty("title").GetString());
        }

        // The viewer is in A, not B: the link's own title and nothing else.
        var resolved = await ReadAsync(viewer, $"/api/v1/items/{link}/link");
        Assert.Equal($$"""{"itemId":"{{link:D}}","title":"Link","state":"unavailable","target":null}""", resolved);
        // No read of the link carries the target's id or workspace.
        foreach (var path in new[] { $"/api/v1/items/{link}", $"/api/v1/workspaces/{WorkspaceA:D}/items", $"/api/v1/items/{link}/references" })
        {
            var text = await ReadAsync(viewer, path);
            Assert.DoesNotContain(secret.ToString("D"), text, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(WorkspaceB.ToString("D"), text, StringComparison.OrdinalIgnoreCase);
        }

        using var refused = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{WorkspaceA:D}/links", viewer, new { targetItemId = secret });
        Assert.Equal(HttpStatusCode.NotFound, refused.StatusCode);
        using var plain = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{WorkspaceA:D}/items", owner, new { type = "link", title = "forged" });
        Assert.False(plain.IsSuccessStatusCode);
        Assert.Equal("items.reserved_type", await HttpProblem.CodeAsync(plain));
    }

    [Fact]
    public async Task A_trashed_or_locked_target_reads_unavailable_and_returns_when_it_comes_back()
    {
        var owner = await AccessTokenAsync("link-owner-2", M0SchemaSeed.Alpha.PrincipalId);
        var viewer = await AccessTokenAsync("link-viewer-2", Viewer);
        var trashed = await CreateItemAsync(owner, WorkspaceA, "Soon trashed");
        var locked = await CreateItemAsync(owner, WorkspaceA, "Locked note");
        var toTrashed = await CreateLinkAsync(owner, WorkspaceA, trashed);
        var toLocked = await CreateLinkAsync(owner, WorkspaceA, locked);

        using (var _ = await SendAsync(HttpMethod.Put, $"/api/v1/items/{locked}/lock", owner, new { password = "hunter22" }))
        {
        }

        Assert.Equal("available", await StateAsync(viewer, toTrashed));
        Assert.Equal("unavailable", await StateAsync(viewer, toLocked));
        using (var deleted = await SendAsync(HttpMethod.Delete, $"/api/v1/items/{trashed}", owner))
        {
            Assert.True(deleted.IsSuccessStatusCode);
        }

        Assert.Equal("unavailable", await StateAsync(viewer, toTrashed));
        using (var restored = await SendAsync(HttpMethod.Post, $"/api/v1/items/{trashed}/restore", owner))
        {
            Assert.True(restored.IsSuccessStatusCode);
        }

        Assert.Equal("available", await StateAsync(viewer, toTrashed));
    }

    [Fact]
    public async Task A_pet_turn_follows_a_link_only_inside_its_workspace_and_never_to_a_withheld_target()
    {
        var owner = await AccessTokenAsync("link-owner-3", M0SchemaSeed.Alpha.PrincipalId);
        var other = await CreateItemAsync(owner, WorkspaceB, "Other workspace note");
        var same = await CreateItemAsync(owner, WorkspaceA, "Same workspace note");
        var withheld = await CreateItemAsync(owner, WorkspaceA, "Withheld note");
        await ExecuteAsync($"UPDATE item SET settings = '{{\"withholdFromPets\": true}}'::jsonb WHERE id = '{withheld}'");
        var toOther = await CreateLinkAsync(owner, WorkspaceA, other);
        var toSame = await CreateLinkAsync(owner, WorkspaceA, same);
        var toWithheld = await CreateLinkAsync(owner, WorkspaceA, withheld);
        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Read);

        Assert.Equal("available", await StateAsync(owner, toOther));
        Assert.Equal("unavailable", await StateAsync(pet, toOther));
        Assert.Equal("available", await StateAsync(pet, toSame));
        Assert.Equal("available", await StateAsync(owner, toWithheld));
        Assert.Equal("unavailable", await StateAsync(pet, toWithheld));
    }

    [Fact]
    public async Task A_pet_turn_cannot_create_a_link()
    {
        var owner = await AccessTokenAsync("link-owner-4", M0SchemaSeed.Alpha.PrincipalId);
        var same = await CreateItemAsync(owner, WorkspaceA, "Same workspace note");
        var pet = _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintPetTurn(PrincipalId.From(M0SchemaSeed.Alpha.PrincipalId), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), PetTurnMode.Write);
        using var refused = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{WorkspaceA:D}/links", pet, new { targetItemId = same });
        Assert.False(refused.IsSuccessStatusCode);
    }

    [Fact]
    public async Task A_link_or_target_under_a_locked_folder_or_in_a_password_workspace_reads_unavailable()
    {
        var owner = await AccessTokenAsync("link-owner-5", M0SchemaSeed.Alpha.PrincipalId, admin: true);
        var folder = await CreateItemAsync(owner, WorkspaceA, "Folder");
        var inside = await CreateItemAsync(owner, WorkspaceA, "Inside", folder);
        var outside = await CreateItemAsync(owner, WorkspaceA, "Outside");
        var toInside = await CreateLinkAsync(owner, WorkspaceA, inside);
        var linkInside = await CreateLinkAsync(owner, WorkspaceA, outside, parent: folder);
        var other = await CreateItemAsync(owner, WorkspaceB, "Other workspace note");
        var toOther = await CreateLinkAsync(owner, WorkspaceA, other);
        Assert.Equal("available", await StateAsync(owner, linkInside));
        Assert.Equal("available", await StateAsync(owner, toOther));

        using (var _ = await SendAsync(HttpMethod.Put, $"/api/v1/items/{folder}/lock", owner, new { password = "hunter22" }))
        {
        }

        using (var set = await SendAsync(HttpMethod.Put, $"/api/v1/workspaces/{WorkspaceB:D}/password", owner, new { password = "correct horse" }))
        {
            Assert.Equal(HttpStatusCode.NoContent, set.StatusCode);
        }

        var fresh = await AccessTokenAsync("link-owner-5b", M0SchemaSeed.Alpha.PrincipalId);
        Assert.Equal("unavailable", await StateAsync(fresh, toInside));
        Assert.Equal("unavailable", await StateAsync(fresh, toOther));
        using var locked = await SendAsync(HttpMethod.Get, $"/api/v1/items/{linkInside}/link", fresh);
        Assert.False(locked.IsSuccessStatusCode);
    }

    [Fact]
    public async Task Structured_create_refuses_the_link_type()
    {
        var owner = await AccessTokenAsync("link-owner-6", M0SchemaSeed.Alpha.PrincipalId);
        using var response = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{WorkspaceA:D}/structured-items", owner, new
        {
            type = "link",
            title = "forged",
            schema = new { properties = Array.Empty<object>(), inherit = true },
            views = new { views = Array.Empty<object>() },
        });
        Assert.Equal("items.reserved_type", await HttpProblem.CodeAsync(response));
    }

    private async Task<string> TitleAsync(string bearer, Guid link)
    {
        using var body = JsonDocument.Parse(await ReadAsync(bearer, $"/api/v1/items/{link}/link"));
        return body.RootElement.GetProperty("title").GetString()!;
    }

    private async Task<string> StateAsync(string bearer, Guid link)
    {
        using var body = JsonDocument.Parse(await ReadAsync(bearer, $"/api/v1/items/{link}/link"));
        return body.RootElement.GetProperty("state").GetString()!;
    }

    private async Task<string> ReadAsync(string bearer, string path)
    {
        using var response = await SendAsync(HttpMethod.Get, path, bearer);
        Assert.True(response.IsSuccessStatusCode, $"{path} answered {response.StatusCode}.");
        return await response.Content.ReadAsStringAsync(Cancellation);
    }

    private async Task<Guid> CreateItemAsync(string bearer, Guid workspace, string title, Guid? parent = null)
    {
        using var response = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{workspace:D}/items", bearer, new { type = "note", title, parentId = parent });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<Guid> CreateLinkAsync(string bearer, Guid workspace, Guid target, string? title = null, Guid? parent = null)
    {
        using var response = await SendAsync(HttpMethod.Post, $"/api/v1/workspaces/{workspace:D}/links", bearer, new { targetItemId = target, title, parentId = parent });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private async Task<string> AccessTokenAsync(string name, Guid principal, bool admin = false)
    {
        await using var work = await _fixture.Application.BeginUnitOfWorkAsync(
            TestTenants.ContextFor(TestTenants.Alpha, TestTenants.AlphaWorkspace, principal),
            Cancellation);
        var result = await work.Resolve<NixDispatcher>().SendAsync<CreateAccessToken, IssuedAccessToken>(
            new CreateAccessToken(name, admin ? [AccessTokenScopes.Read, AccessTokenScopes.Write, AccessTokenScopes.Admin] : [AccessTokenScopes.Read, AccessTokenScopes.Write], 1),
            Cancellation);
        Assert.True(result.IsSuccess, result.IsFailure ? result.Error.Message : string.Empty);
        await work.CommitAsync(Cancellation);
        using var exchange = await _client.PostAsJsonAsync(
            "/public/v1/auth/token",
            new { token = result.Value.Secret },
            Cancellation);
        exchange.EnsureSuccessStatusCode();
        using var body = JsonDocument.Parse(await exchange.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("accessToken").GetString()!;
    }

    private async Task<HttpResponseMessage> SendAsync(
        HttpMethod method,
        string path,
        string bearer,
        object? body = null)
    {
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }

        return await _client.SendAsync(request, Cancellation);
    }

    private sealed class ConfiguredApplicationFactory(
        WorkerCapabilityRegistry capabilities,
        Dictionary<string, string?> settings) : WebApplicationFactory<Program>
    {
        protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
        {
            foreach (var (key, value) in settings)
            {
                builder.UseSetting(key, value);
            }

            builder.ConfigureServices(services => services.AddSingleton<IWorkerCapabilityRegistry>(capabilities));
        }
    }
}
