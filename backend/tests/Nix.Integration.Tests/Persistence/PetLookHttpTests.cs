using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Identity;
using Nix.Domain.Tenancy;
using Nix.Features.Tokens;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;

namespace Nix.Integration.Tests.Persistence;

/// <summary>
/// [SEC] A picture of a view through the real pipeline: who may ask for one, what the 60-second look token the
/// browser worker draws with can reach, and that it sees exactly what a pet read sees (never a withheld or locked item).
/// </summary>
[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class PetLookHttpTests : IAsyncLifetime
{
    private static readonly Guid WorkspaceA = M0SchemaSeed.Alpha.WorkspaceId;
    private static readonly Guid Owner = M0SchemaSeed.Alpha.PrincipalId;
    private static readonly Guid WorkspaceB = new("100c0000-1111-4111-8111-100c00000001");

    private readonly NixPostgresFixture _fixture;
    private WebApplicationFactory<Program> _factory = null!;
    private readonly List<IDisposable> _owned = [];

    public PetLookHttpTests(NixPostgresFixture fixture) => _fixture = fixture;

    private static readonly string[] TitleColumn = ["title"];

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await _fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(_fixture);
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var owner = RawSql.Literal(Owner);
        var connection = await _fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, $$"""
                INSERT INTO workspace (workspace_id, tenant_id, name, version_retention_days, coalesce_window_min, storage_quota_bytes, created_at)
                VALUES ({{RawSql.Literal(WorkspaceB)}}, {{tenant}}, 'Other workspace', 30, 10, 1073741824, now());
                INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
                VALUES ({{RawSql.Literal(WorkspaceB)}}, 'principal', {{owner}}, {{tenant}}, 'owner', {{owner}}, now());
                """);
        }

        string signingKey;
        using (var key = ECDsa.Create(ECCurve.NamedCurves.nistP256))
        {
            signingKey = key.ExportECPrivateKeyPem();
        }

#pragma warning disable CA2000 // Owned by the test and disposed with it.
        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("ConnectionStrings:Nix", _fixture.ApplicationConnectionString);
            builder.UseSetting(InternalBoundaryMiddleware.SecretConfigurationKey, "pet-look-http-internal-secret");
            builder.UseSetting(SelfIssuedTokenService.IssuerConfigurationKey, "https://core.pet-look-http.test");
            builder.UseSetting(SelfIssuedTokenService.AudienceConfigurationKey, "nix");
            builder.UseSetting(SelfIssuedTokenService.KeyIdConfigurationKey, "pet-look-http-key");
            builder.UseSetting(SelfIssuedTokenService.SigningKeyConfigurationKey, signingKey);
            builder.UseSetting("Nix:Collaboration:BaseUrl", "http://127.0.0.1:8100");
            builder.UseSetting("Nix:ObjectStorage:Endpoint", "http://127.0.0.1:7070");
            builder.UseSetting("Nix:ObjectStorage:Region", "us-east-1");
            builder.UseSetting("Nix:ObjectStorage:Bucket", "nix-objects");
            builder.UseSetting("Nix:ObjectStorage:AccessKey", "look-access");
            builder.UseSetting("Nix:ObjectStorage:SecretKey", "look-secret");
        });
#pragma warning restore CA2000
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var owned in _owned)
        {
            owned.Dispose();
        }

        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task Only_a_pets_turn_can_ask_with_the_switch_on_and_the_worker_gets_a_workspace_bound_read_token_that_lasts_a_minute()
    {
        var worker = StartWorker();
        var on = Derive(lookOn: true, worker.Url);
        var owner = await BrowserAsync(Owner);
        var board = await CreateItemAsync(on, owner, "Board");
        await SetViewsAsync(on, owner, board);
        var pet = Pet(PetTurnMode.Read);

        // Switch off: not available, and the worker is never called (so no token reached it).
        var off = Derive(lookOn: false, worker.Url);
        using (var refused = await SendAsync(off, HttpMethod.Get, Look(board), pet))
        {
            Assert.Equal(HttpStatusCode.NotFound, refused.StatusCode);
            Assert.Equal("pets.look_unavailable", await HttpProblem.CodeAsync(refused));
        }

        // A person's session, a PAT and the look token itself are all refused.
        var access = await AccessTokenAsync(on, Owner);
        var lookToken = LookToken(WorkspaceA);
        foreach (var bearer in new[] { owner, access, lookToken })
        {
            using var response = await SendAsync(on, HttpMethod.Get, Look(board), bearer);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }

        Assert.Empty(worker.Commands);

        // No worker configured: not available.
        using (var noWorker = await SendAsync(Derive(lookOn: true, workerUrl: null), HttpMethod.Get, Look(board), pet))
        {
            Assert.Equal("pets.look_unavailable", await HttpProblem.CodeAsync(noWorker));
        }

        using (var picture = await SendAsync(on, HttpMethod.Get, Look(board), pet))
        {
            Assert.Equal(HttpStatusCode.OK, picture.StatusCode);
            Assert.Equal("image/png", picture.Content.Headers.ContentType?.MediaType);
        }

        var command = Assert.Single(worker.Commands);
        Assert.Equal("capture", command.GetProperty("operation").GetString());
        Assert.Equal(WorkspaceA, command.GetProperty("workspaceId").GetGuid());
        Assert.Equal(board, command.GetProperty("itemId").GetGuid());
        Assert.Equal("all", command.GetProperty("viewId").GetString());
        var minted = command.GetProperty("token").GetString()!;
        using var scope = _factory.Services.CreateScope();
        var validator = scope.ServiceProvider.GetRequiredService<NixTokenValidator>();
        var validated = Assert.IsType<ValidatedPetTurnToken>(await validator.ValidateAsync(minted, Cancellation));
        Assert.Equal(WorkspaceA, validated.LookWorkspace);
        Assert.Equal(PetTurnMode.Read, validated.Mode);
        Assert.False(validated.MayWrite);
        var jwt = new JwtSecurityTokenHandler().ReadJwtToken(minted);
        Assert.Equal(TimeSpan.FromSeconds(60), jwt.ValidTo - jwt.ValidFrom);

        // A view that does not exist, a withheld item and a locked item get no picture and no worker call.
        using (var missing = await SendAsync(on, HttpMethod.Get, Look(board, "nope"), pet))
        {
            Assert.Equal("views.not_found", await HttpProblem.CodeAsync(missing));
        }

        var withheld = await CreateItemAsync(on, owner, "Withheld");
        await SetViewsAsync(on, owner, withheld);
        using (var protect = await SendAsync(on, HttpMethod.Put, $"/api/v1/items/{withheld}/pet-protection", owner, new { withholdFromPets = true }))
        {
            protect.EnsureSuccessStatusCode();
        }

        var locked = await CreateItemAsync(on, owner, "Locked");
        await SetViewsAsync(on, owner, locked);
        using (var lockIt = await SendAsync(on, HttpMethod.Put, $"/api/v1/items/{locked}/lock", owner, new { password = "fixture-lock-password" }))
        {
            lockIt.EnsureSuccessStatusCode();
        }

        using (var hidden = await SendAsync(on, HttpMethod.Get, Look(withheld), pet))
        {
            Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        }

        using (var closed = await SendAsync(on, HttpMethod.Get, Look(locked), pet))
        {
            Assert.Equal(HttpStatusCode.Forbidden, closed.StatusCode);
        }

        Assert.Single(worker.Commands);
    }

    [Fact]
    public async Task The_look_token_reads_one_workspace_and_nothing_else()
    {
        var host = Derive(lookOn: true, workerUrl: null);
        var owner = await BrowserAsync(Owner);
        var inA = await CreateItemAsync(host, owner, "In A");
        var inB = await CreateItemAsync(host, owner, "In B", WorkspaceB);
        var look = LookToken(WorkspaceA);

        foreach (var allowed in new[] { $"/api/v1/items/{inA}", $"/api/v1/items/{inA}/views", $"/api/v1/items/{inA}/schema", $"/api/v1/workspaces/{WorkspaceA:D}", "/api/v1/me" })
        {
            using var response = await SendAsync(host, HttpMethod.Get, allowed, look);
            Assert.True(response.IsSuccessStatusCode, $"{allowed} answered {response.StatusCode}.");
        }

        // Another workspace: its item is not found, its record and queries are refused.
        using (var otherItem = await SendAsync(host, HttpMethod.Get, $"/api/v1/items/{inB}", look))
        {
            Assert.Equal(HttpStatusCode.NotFound, otherItem.StatusCode);
        }

        foreach (var (method, path) in new[]
        {
            (HttpMethod.Get, $"/api/v1/workspaces/{WorkspaceB:D}"),
            (HttpMethod.Post, $"/api/v1/workspaces/{WorkspaceB:D}/query"),
        })
        {
            using var response = await SendAsync(host, method, path, look, method == HttpMethod.Post ? new { } : null);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }

        // Writes, whatever the route.
        foreach (var (method, path) in new[]
        {
            (HttpMethod.Patch, $"/api/v1/items/{inA}"),
            (HttpMethod.Post, $"/api/v1/workspaces/{WorkspaceA:D}/items"),
            (HttpMethod.Put, $"/api/v1/items/{inA}/views"),
            (HttpMethod.Delete, $"/api/v1/items/{inA}"),
        })
        {
            using var response = await SendAsync(host, method, path, look, new { type = "note", title = "x" });
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }

        // Routes outside what drawing a view needs: tokens, people, export, file bytes, a body, the picture route.
        foreach (var path in new[]
        {
            "/api/v1/me/tokens", "/api/v1/tenant/people", "/api/v1/exports/formats", $"/api/v1/items/{inA}/file/download",
            $"/api/v1/items/{inA}/body", $"/api/v1/workspaces/{WorkspaceA:D}/members", $"/api/v1/items/{inA}/look?viewId=all", "/api/v1/sites/operators",
        })
        {
            using var response = await SendAsync(host, HttpMethod.Get, path, look);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }

        // The workspace list holds the bound workspace only.
        using var list = await SendAsync(host, HttpMethod.Get, "/api/v1/workspaces", look);
        list.EnsureSuccessStatusCode();
        using var body = JsonDocument.Parse(await list.Content.ReadAsStringAsync(Cancellation));
        var ids = body.RootElement.GetProperty("items").EnumerateArray().Select(row => row.GetProperty("id").GetGuid()).ToArray();
        Assert.Equal([WorkspaceA], ids);
    }

    [Fact]
    public async Task The_look_token_sees_what_a_pet_read_sees_and_a_workspace_with_a_withheld_item_gets_no_picture()
    {
        var worker = StartWorker();
        var host = Derive(lookOn: true, worker.Url);
        var owner = await BrowserAsync(Owner);
        var board = await CreateItemAsync(host, owner, "Board");
        await SetViewsAsync(host, owner, board);
        var visible = await CreateItemAsync(host, owner, "Visible row", parent: board);
        var vault = await CreateItemAsync(host, owner, "Vault");
        await SetViewsAsync(host, owner, vault);
        var secret = await CreateItemAsync(host, owner, "Secret row", parent: vault);
        using (var lockIt = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{vault}/lock", owner, new { password = "fixture-lock-password" }))
        {
            lockIt.EnsureSuccessStatusCode();
        }

        var look = LookToken(WorkspaceA);
        var pet = Pet(PetTurnMode.Read);

        // A locked container's rows stay closed to the look token exactly as they are to a pet read.
        foreach (var path in new[] { $"/api/v1/workspaces/{WorkspaceA:D}/items?parentId={vault}", $"/api/v1/items/{vault}/views" })
        {
            using var asLook = await SendAsync(host, HttpMethod.Get, path, look);
            using var asPet = await SendAsync(host, HttpMethod.Get, path, pet);
            Assert.Equal(asPet.StatusCode, asLook.StatusCode);
            var lookBody = WithoutTrace(await asLook.Content.ReadAsStringAsync(Cancellation));
            Assert.Equal(WithoutTrace(await asPet.Content.ReadAsStringAsync(Cancellation)), lookBody);
            Assert.False(lookBody.Contains(secret.ToString(), StringComparison.OrdinalIgnoreCase), "locked child in " + path);
        }

        using var visibleRead = await SendAsync(host, HttpMethod.Get, $"/api/v1/workspaces/{WorkspaceA:D}/items?parentId={board}", look);
        Assert.Contains(visible.ToString(), await visibleRead.Content.ReadAsStringAsync(Cancellation), StringComparison.OrdinalIgnoreCase);

        // One withheld item anywhere in the workspace and Core takes no picture: its listings would still carry the row.
        var withheld = await CreateItemAsync(host, owner, "Withheld row", parent: board);
        using (var protect = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{withheld}/pet-protection", owner, new { withholdFromPets = true }))
        {
            protect.EnsureSuccessStatusCode();
        }

        using var withheldRead = await SendAsync(host, HttpMethod.Get, $"/api/v1/items/{withheld}", look);
        Assert.Equal(HttpStatusCode.NotFound, withheldRead.StatusCode);
        using var refused = await SendAsync(host, HttpMethod.Get, Look(board), pet);
        Assert.Equal(HttpStatusCode.NotFound, refused.StatusCode);
        Assert.Equal("pets.look_withheld", await HttpProblem.CodeAsync(refused));
        Assert.Empty(worker.Commands);
    }

    [Fact]
    public async Task A_saved_query_in_one_workspace_never_shows_rows_from_another_through_the_look_token()
    {
        var host = Derive(lookOn: true, workerUrl: null);
        var owner = await BrowserAsync(Owner);
        var smart = await CreateItemAsync(host, owner, "Smart list");
        var matchA = await CreateItemAsync(host, owner, "Match in A", parent: smart);
        var matchB = await CreateItemAsync(host, owner, "Match in B", WorkspaceB);
        var withheldB = await CreateItemAsync(host, owner, "Match withheld in B", WorkspaceB);
        using (var protect = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{withheldB}/pet-protection", owner, new { withholdFromPets = true }))
        {
            protect.EnsureSuccessStatusCode();
        }

        using (var put = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{smart}/views", owner, new
        {
            views = new[] { new { id = "q", name = "Q", kind = "query", columns = TitleColumn, groupOrder = Array.Empty<string>(), sortDescending = false,
                filters = new[] { new { property = "title", @operator = "contains", value = "Match" } } } },
            @default = "q",
        }))
        {
            Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        }

        var path = $"/api/v1/items/{smart}/query?view=q&today=2026-12-04";
        using var asPerson = await SendAsync(host, HttpMethod.Get, path, owner);
        var person = await asPerson.Content.ReadAsStringAsync(Cancellation);
        // The premise: a person's saved query spans every workspace they can read.
        Assert.Contains(matchB.ToString(), person, StringComparison.OrdinalIgnoreCase);

        using var asLook = await SendAsync(host, HttpMethod.Get, path, LookToken(WorkspaceA));
        var look = await asLook.Content.ReadAsStringAsync(Cancellation);
        Assert.Equal(HttpStatusCode.OK, asLook.StatusCode);
        Assert.Contains(matchA.ToString(), look, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(matchB.ToString(), look, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(withheldB.ToString(), look, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task A_picture_is_discarded_when_an_item_is_withheld_while_it_is_taken_and_a_second_capture_for_the_person_is_refused()
    {
        var worker = StartWorker();
        var host = Derive(lookOn: true, worker.Url);
        var owner = await BrowserAsync(Owner);
        var board = await CreateItemAsync(host, owner, "Board");
        await SetViewsAsync(host, owner, board);
        var pet = Pet(PetTurnMode.Read);

        // Withheld while the worker draws: the picture is thrown away.
        var late = await CreateItemAsync(host, owner, "Added during the capture", parent: board);
        worker.Meanwhile = async () =>
        {
            using var protect = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{late}/pet-protection", owner, new { withholdFromPets = true });
            protect.EnsureSuccessStatusCode();
        };
        using (var discarded = await SendAsync(host, HttpMethod.Get, Look(board), pet))
        {
            Assert.Equal(HttpStatusCode.NotFound, discarded.StatusCode);
            Assert.Equal("pets.look_withheld", await HttpProblem.CodeAsync(discarded));
        }

        // One capture at a time per person: the second asks while the first is still in the worker.
        using var fresh = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{late}/pet-protection", owner, new { withholdFromPets = false });
        fresh.EnsureSuccessStatusCode();
        var gate = new TaskCompletionSource();
        var seen = worker.Commands.Count;
        worker.Meanwhile = () => gate.Task;
        var first = SendAsync(host, HttpMethod.Get, Look(board), pet);
        while (worker.Commands.Count == seen)
        {
            await Task.Delay(20, Cancellation);
        }

        using (var second = await SendAsync(host, HttpMethod.Get, Look(board), Pet(PetTurnMode.Read)))
        {
            Assert.Equal(HttpStatusCode.NotFound, second.StatusCode);
            Assert.Equal("pets.look_unavailable", await HttpProblem.CodeAsync(second));
        }

        gate.SetResult();
        using var finished = await first;
        Assert.Equal(HttpStatusCode.OK, finished.StatusCode);
    }

    private static string WithoutTrace(string body) => System.Text.RegularExpressions.Regex.Replace(body, "\"traceId\":\"[^\"]*\"", string.Empty);

    private string Pet(PetTurnMode mode) => _factory.Services.GetRequiredService<SelfIssuedTokenService>()
        .MintPetTurn(PrincipalId.From(Owner), TenantId.From(M0SchemaSeed.Alpha.TenantId), Guid.NewGuid(), mode);

    private string LookToken(Guid workspace) => _factory.Services.GetRequiredService<SelfIssuedTokenService>()
        .MintPetLook(PrincipalId.From(Owner), TenantId.From(M0SchemaSeed.Alpha.TenantId), WorkspaceId.From(workspace));

    private static string Look(Guid item, string view = "all") => $"/api/v1/items/{item}/look?viewId={view}";

    private (WebApplicationFactory<Program> Factory, HttpClient Client) Derive(bool lookOn, string? workerUrl)
    {
#pragma warning disable CA2000 // Owned by the test and disposed with it.
        var factory = _factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Nix:Pets:LookViews", lookOn ? "true" : "false");
            if (workerUrl is not null)
            {
                builder.UseSetting("Nix:PetBrowser:Url", workerUrl);
                builder.UseSetting("Nix:PetBrowser:InternalSecret", "look-worker-secret");
            }
        });
        var client = factory.CreateClient();
#pragma warning restore CA2000
        _owned.Add(client);
        _owned.Add(factory);
        return (factory, client);
    }

    private static async Task<Guid> CreateItemAsync((WebApplicationFactory<Program> Factory, HttpClient Client) host, string bearer, string title, Guid? workspace = null, Guid? parent = null)
    {
        using var response = await SendAsync(host, HttpMethod.Post, $"/api/v1/workspaces/{workspace ?? WorkspaceA:D}/items", bearer,
            new { type = "note", title, parentId = parent });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private static async Task SetViewsAsync((WebApplicationFactory<Program> Factory, HttpClient Client) host, string bearer, Guid item)
    {
        using var response = await SendAsync(host, HttpMethod.Put, $"/api/v1/items/{item}/views", bearer, new
        {
            views = new[] { new { id = "all", name = "All", kind = "list", columns = TitleColumn, groupOrder = Array.Empty<string>(), sortDescending = false } },
            @default = "all",
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private async Task<string> BrowserAsync(Guid person)
    {
        var sessionId = BrowserSessionId.Create();
        await using (var work = await NixUnitOfWork.StartAsync(_factory.Services.CreateAsyncScope(),
            NixSessionContext.ForTenant(TenantId.From(M0SchemaSeed.Alpha.TenantId), PrincipalId.From(person)),
            System.Data.IsolationLevel.ReadCommitted, Cancellation))
        {
            await work.Resolve<IBrowserSessions>().AddAsync(new BrowserSession
            {
                Id = sessionId,
                TenantId = TenantId.From(M0SchemaSeed.Alpha.TenantId),
                PrincipalId = PrincipalId.From(person),
                TokenHash = BrowserSessionSecret.Mint().Hash,
                CreatedAt = DateTimeOffset.UtcNow,
                ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            }, Cancellation);
            await work.CommitAsync(Cancellation);
        }

        return _factory.Services.GetRequiredService<SelfIssuedTokenService>()
            .MintBrowserSession(PrincipalId.From(person), TenantId.From(M0SchemaSeed.Alpha.TenantId), sessionId);
    }

    private async Task<string> AccessTokenAsync((WebApplicationFactory<Program> Factory, HttpClient Client) host, Guid person)
    {
        await using var work = await NixUnitOfWork.StartAsync(_factory.Services.CreateAsyncScope(),
            NixSessionContext.ForTenant(TenantId.From(M0SchemaSeed.Alpha.TenantId), PrincipalId.From(person)),
            System.Data.IsolationLevel.ReadCommitted, Cancellation);
        var issued = await work.Resolve<NixDispatcher>().SendAsync<CreateAccessToken, IssuedAccessToken>(
            new CreateAccessToken("look-http", [AccessTokenScopes.Read, AccessTokenScopes.Write, AccessTokenScopes.Admin], 1), Cancellation);
        Assert.True(issued.IsSuccess);
        await work.CommitAsync(Cancellation);
        using var exchange = await host.Client.PostAsJsonAsync("/public/v1/auth/token", new { token = issued.Value.Secret }, Cancellation);
        exchange.EnsureSuccessStatusCode();
        using var body = JsonDocument.Parse(await exchange.Content.ReadAsStringAsync(Cancellation));
        return body.RootElement.GetProperty("accessToken").GetString()!;
    }

    private static async Task<HttpResponseMessage> SendAsync((WebApplicationFactory<Program> Factory, HttpClient Client) host, HttpMethod method, string path, string bearer, object? body = null)
    {
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }

        return await host.Client.SendAsync(request, Cancellation);
    }

    private RecordingWorker StartWorker()
    {
        var worker = new RecordingWorker();
        _owned.Add(worker);
        return worker;
    }

    /// <summary>A stand-in for the browser worker: records each command and answers with a PNG-sized payload.</summary>
    private sealed class RecordingWorker : IDisposable
    {
        private readonly HttpListener _listener = new();
        private readonly List<JsonElement> _commands = [];

        /// <summary>Runs after a command is recorded and before the reply: a test's way to change things mid-capture.</summary>
        public Func<Task>? Meanwhile { get; set; }

        public RecordingWorker()
        {
            using var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            var port = ((IPEndPoint)probe.LocalEndpoint).Port;
            probe.Stop();
            Url = $"http://127.0.0.1:{port}";
            _listener.Prefixes.Add(Url + "/");
            _listener.Start();
            _ = Task.Run(async () =>
            {
                while (_listener.IsListening)
                {
                    HttpListenerContext context;
                    try
                    {
                        context = await _listener.GetContextAsync();
                    }
                    catch (Exception error) when (error is HttpListenerException or ObjectDisposedException)
                    {
                        return;
                    }

                    using var reader = new StreamReader(context.Request.InputStream);
                    using var document = JsonDocument.Parse(await reader.ReadToEndAsync());
                    lock (_commands)
                    {
                        _commands.Add(document.RootElement.Clone());
                    }

                    if (Meanwhile is { } meanwhile)
                    {
                        await meanwhile();
                    }

                    var reply = Encoding.UTF8.GetBytes($"{{\"png\":\"{Convert.ToBase64String(new byte[32])}\"}}");
                    context.Response.ContentType = "application/json";
                    await context.Response.OutputStream.WriteAsync(reply);
                    context.Response.Close();
                }
            });
        }

        public string Url { get; }

        public IReadOnlyList<JsonElement> Commands
        {
            get
            {
                lock (_commands)
                {
                    return [.. _commands];
                }
            }
        }

        public void Dispose() => _listener.Close();
    }
}
