using System.Collections.Immutable;
using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Nix.Abstractions;
using Nix.Authentication;
using Nix.Domain.Authorization;
using Nix.Domain.Identity;
using Nix.Domain.Items;
using Nix.Domain.Properties;
using Nix.Domain.Tenancy;
using Nix.Domain.Views;
using Nix.Features.Items;
using Nix.Features.Properties;
using Nix.Features.Tokens;
using Nix.Features.Views;
using Nix.Integration.Tests.Harness;
using Nix.Messaging;
using Nix.Persistence;
using Npgsql;
using NpgsqlTypes;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresCollectionDefinition.Name)]
public sealed class PublicFormSubmissionConcurrencyTests(NixPostgresFixture fixture, ITestOutputHelper output) : IAsyncLifetime
{
    private const string SigningKey = "a-test-signing-key-that-is-at-least-thirty-two-bytes";
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task A_tracked_public_submission_records_its_form()
    {
        var link = await CreatePublishedFormAsync();
        await using (var setup = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            var result = await setup.Resolve<NixDispatcher>().SendAsync<SetItemSchema, PropertySchema>(
                new(link.ItemId, PropertySchema.Empty with
                {
                    Properties = [new("nix_submission_form", "Submission form", PropertyType.Text, [], false)],
                }), Cancellation);
            Assert.True(result.IsSuccess);
            await setup.CommitAsync(Cancellation);
        }

        await using var factory = Host(new SubmissionLockInterceptor(pauseAfterLock: false));
        using var client = factory.CreateClient();
        using var response = await SubmitAsync(client, link, Cancellation);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var saved = await work.DbContext.Items.SingleAsync(item => item.ParentId == link.ItemId, Cancellation);
        using var properties = JsonDocument.Parse(Assert.IsType<string>(saved.Properties));
        Assert.Equal(link.ViewId, properties.RootElement.GetProperty("nix_submission_form").GetString());
    }

    [Fact]
    public async Task A_submission_waits_for_an_in_flight_mode_change_and_does_not_save_a_temporary_form()
    {
        var link = await CreatePublishedFormAsync();
        var observer = new SubmissionLockInterceptor(pauseAfterLock: false);
        await using var factory = Host(observer);
        using var client = factory.CreateClient();
        await AssertPublishedAsync(client, link);

        await using var editor = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        Assert.True((await editor.Resolve<NixDispatcher>().SendAsync<SetContainerViews, ImmutableArray<ViewDefinition>>(
            new(link.ItemId, [Form("temporary")], "form"), Cancellation)).IsSuccess);

        await WithSubmissionAsync(client, link, observer, async submit =>
        {
            try
            {
                await WaitForLockAsync(observer.Arrived.Task, submit);
                await fixture.WaitForBlockedBackendAsync(observer.BackendPid, Cancellation);
                Assert.False(submit.IsCompleted);
            }
            finally
            {
                await editor.CommitAsync(Cancellation);
            }
            var response = await submit.WaitAsync(TimeSpan.FromSeconds(20), Cancellation);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            await AssertSavedResponsesAsync(link.ItemId, 0);
        });
    }

    [Fact]
    public async Task A_mode_change_waits_until_an_already_locked_submission_has_committed()
    {
        var link = await CreatePublishedFormAsync();
        var observer = new SubmissionLockInterceptor(pauseAfterLock: true);
        await using var factory = Host(observer);
        using var client = factory.CreateClient();
        await AssertPublishedAsync(client, link);

        await WithSubmissionAsync(client, link, observer, async submit =>
        {
            await WaitForLockAsync(observer.Locked.Task, submit);
            await using var editor = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
            var connection = Assert.IsType<NpgsqlConnection>(editor.DbContext.Database.GetDbConnection());
            var change = editor.Resolve<NixDispatcher>().SendAsync<SetContainerViews, ImmutableArray<ViewDefinition>>(
                new(link.ItemId, [Form("temporary")], "form"), Cancellation).AsTask();
            bool modeChanged;
            try
            {
                await fixture.WaitForBlockedBackendAsync(connection.ProcessID, Cancellation);
                Assert.False(change.IsCompleted);
            }
            finally
            {
                observer.Release.TrySetResult();
                modeChanged = (await change).IsSuccess;
            }

            var response = await submit.WaitAsync(TimeSpan.FromSeconds(20), Cancellation);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            Assert.True(modeChanged);
            await editor.CommitAsync(Cancellation);
            await AssertSavedResponsesAsync(link.ItemId, 1);
            await using var verify = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
            var item = await verify.Resolve<IItemTree>().FindAsync(link.ItemId, Cancellation);
            Assert.Equal("temporary", ViewDefinitionsJson.Read(Assert.IsType<Item>(item).Views).Views[0].Mode);
        });
    }

    [Fact]
    public async Task Revoking_the_saved_form_link_blocks_both_public_reads_and_submissions()
    {
        var link = await CreatePublishedFormAsync();
        await using var factory = Host(new SubmissionLockInterceptor(pauseAfterLock: false));
        using var client = factory.CreateClient();
        await AssertPublishedAsync(client, link);
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var token = await work.Resolve<NixDispatcher>().SendAsync<CreateAccessToken, IssuedAccessToken>(
            new CreateAccessToken("revoke-form", [AccessTokenScopes.Read, AccessTokenScopes.Write, AccessTokenScopes.Admin], 1), Cancellation);
        Assert.True(token.IsSuccess);
        await work.CommitAsync(Cancellation);
        using var exchange = await client.PostAsJsonAsync(new Uri("/public/v1/auth/token", UriKind.Relative), new { token = token.Value.Secret }, Cancellation);
        exchange.EnsureSuccessStatusCode();
        using var document = JsonDocument.Parse(await exchange.Content.ReadAsStringAsync(Cancellation));
        using var request = new HttpRequestMessage(HttpMethod.Delete, new Uri($"/api/v1/items/{link.ItemId.Value:D}/views/{link.ViewId}/public-link", UriKind.Relative));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", document.RootElement.GetProperty("accessToken").GetString());
        using var revoked = await client.SendAsync(request, Cancellation);
        Assert.Equal(HttpStatusCode.OK, revoked.StatusCode);
        using var status = JsonDocument.Parse(await revoked.Content.ReadAsStringAsync(Cancellation));
        Assert.False(status.RootElement.GetProperty("published").GetBoolean());
        using var read = await client.GetAsync(FormPath(link), Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, read.StatusCode);
        using var submit = await SubmitAsync(client, link, Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, submit.StatusCode);
        await AssertSavedResponsesAsync(link.ItemId, 0);
    }

    [Fact]
    public async Task Archiving_a_workspace_stops_public_reads_and_submissions()
    {
        var link = await CreatePublishedFormAsync();
        await using var factory = Host(new SubmissionLockInterceptor(pauseAfterLock: false));
        using var client = factory.CreateClient();
        await AssertPublishedAsync(client, link);

        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await RawSql.ExecuteAsync(connection, null,
            $"UPDATE workspace SET lifecycle_state = 'archived', archived_at = now() WHERE workspace_id = '{link.WorkspaceId.Value}'");
        using var read = await client.GetAsync(FormPath(link), Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, read.StatusCode);
        using var submit = await SubmitAsync(client, link, Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, submit.StatusCode);
        await AssertSavedResponsesAsync(link.ItemId, 0);

        await RawSql.ExecuteAsync(connection, null,
            $"UPDATE workspace SET lifecycle_state = 'active', archived_at = NULL WHERE workspace_id = '{link.WorkspaceId.Value}'");
        await AssertPublishedAsync(client, link);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task An_in_flight_archive_or_revocation_prevents_a_stale_submission(bool archive)
    {
        var link = await CreatePublishedFormAsync();
        var observer = new SubmissionLockInterceptor(pauseAfterLock: false);
        await using var factory = Host(observer);
        using var client = factory.CreateClient();
        await AssertPublishedAsync(client, link);

        await using var connection = await fixture.OpenMigratorConnectionAsync();
        await using var change = await connection.BeginTransactionAsync(Cancellation);
        await RawSql.ExecuteAsync(connection, change, archive
            ? $"UPDATE workspace SET lifecycle_state = 'archived', archived_at = now() WHERE workspace_id = {RawSql.Literal(link.WorkspaceId.Value)}"
            : $"UPDATE public_form_link SET revoked_at = now() WHERE id = {RawSql.Literal(link.Id)}");

        await WithSubmissionAsync(client, link, observer, async submit =>
        {
            try
            {
                await WaitForLockAsync(observer.Arrived.Task, submit);
                await fixture.WaitForBlockedBackendAsync(observer.BackendPid, Cancellation);
                Assert.False(submit.IsCompleted);
            }
            finally
            {
                await change.CommitAsync(Cancellation);
            }
            var response = await submit.WaitAsync(TimeSpan.FromSeconds(20), Cancellation);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            await AssertSavedResponsesAsync(link.ItemId, 0);
        });
    }

    [Fact]
    public async Task A_form_on_a_locked_item_answers_not_found_to_a_read_and_a_submission()
    {
        var link = await CreatePublishedFormAsync();
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, transaction: null, $"INSERT INTO item_lock (item_id, tenant_id, password_hash, locked_by, locked_at) VALUES ('{link.ItemId.Value}', '{TestTenants.Alpha}', 'pbkdf2-sha256$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', '{TestTenants.AlphaPrincipal}', now())");
        }

        await using var factory = Host(new SubmissionLockInterceptor(pauseAfterLock: false));
        using var client = factory.CreateClient();
        using var read = await client.GetAsync(FormPath(link), Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, read.StatusCode);
        using var submit = await SubmitAsync(client, link, Cancellation);
        Assert.Equal(HttpStatusCode.NotFound, submit.StatusCode);
    }

    [Fact]
    public async Task The_submission_lock_is_tenant_scoped_and_uses_a_point_index_on_a_realistic_corpus()
    {
        await SeedCorpusAsync();
        var link = await CreatePublishedFormAsync();
        var observer = new SubmissionLockInterceptor(pauseAfterLock: false, explain: true);
        await using var application = NixPersistenceHost.Create(fixture.ApplicationConnectionString, observer);
        await using (var work = await application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation))
        {
            Assert.True(await work.Resolve<IPublicFormStore>().LockSubmissionAsync(link, Cancellation));
            var plan = Assert.IsType<string>(observer.Plan);
            output.WriteLine(plan);
            Assert.Contains("Index Scan", plan, StringComparison.Ordinal);
            Assert.DoesNotContain("Seq Scan", plan, StringComparison.Ordinal);
            Assert.Contains("Buffers:", plan, StringComparison.Ordinal);
        }
        await using var foreign = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.BetaContext, Cancellation);
        Assert.False(await foreign.Resolve<IPublicFormStore>().LockSubmissionAsync(link, Cancellation));
    }

    private async Task<PublicFormLink> CreatePublishedFormAsync()
    {
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        var dispatcher = work.Resolve<NixDispatcher>();
        var created = await dispatcher.SendAsync<CreateItem, Item>(
            new(WorkspaceId.From(TestTenants.AlphaWorkspace), "note", "Public calculator", null, null), Cancellation);
        Assert.True(created.IsSuccess);
        Assert.True((await dispatcher.SendAsync<SetContainerViews, ImmutableArray<ViewDefinition>>(
            new(created.Value.Id, [Form("saved")], "form"), Cancellation)).IsSuccess);
        var principalId = PrincipalId.Create();
        var link = new PublicFormLink
        {
            Id = Guid.CreateVersion7(),
            TenantId = TestTenants.AlphaContext.TenantId,
            WorkspaceId = created.Value.WorkspaceId,
            ItemId = created.Value.Id,
            ViewId = "form",
            Nonce = "public-form-concurrency",
            SubmissionPrincipalId = principalId,
            PublishedBy = TestTenants.AlphaContext.PrincipalId,
            PublishedAt = DateTimeOffset.UtcNow,
        };
        var store = work.Resolve<IPublicFormStore>();
        store.Add(link, new Principal
        {
            Id = principalId,
            TenantId = link.TenantId,
            ExternalSubject = $"nix:public-form:{link.Id:D}",
            Kind = PrincipalKind.Service,
            DisplayName = "Public form",
            Status = PrincipalStatus.Active,
        }, new WorkspaceMember
        {
            WorkspaceId = link.WorkspaceId,
            TenantId = link.TenantId,
            SubjectType = SubjectType.Principal,
            SubjectId = principalId.Value,
            Role = WorkspaceRoles.ToText(WorkspaceRole.Editor),
            GrantedBy = link.PublishedBy,
            GrantedAt = link.PublishedAt,
        });
        await store.SaveAsync(Cancellation);
        await work.CommitAsync(Cancellation);
        return link;
    }

    private static ViewDefinition Form(string mode) => new(
        "form", "Form", ViewKind.InteractiveForm, [], null, [], null, null, false, Mode: mode,
        InteractiveForm: new InteractiveFormDefinition(
            [new FormPage("page", "Page", null, [], [new FormBlock("intro", "paragraph", null, "Calculate here", null, false, null, [])])],
            "generated", null, "Thanks", "Done"));

    private static Uri FormPath(PublicFormLink link)
    {
        var tokens = new PublicFormTokenService(new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { [PublicFormTokenService.SigningKeyConfiguration] = SigningKey }).Build());
        return new Uri($"/public/v1/forms/{tokens.Create(link.TenantId, link.Id, link.SubmissionPrincipalId, link.Nonce)}", UriKind.Relative);
    }

    private static async Task AssertPublishedAsync(HttpClient client, PublicFormLink link)
    {
        // Start the host and exercise the public route before either transaction holds a lock.
        using var read = await client.GetAsync(FormPath(link), Cancellation);
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);
    }

    // The client must outlive the in-flight request, even if a lock assertion fails.
    private static async Task WithSubmissionAsync(
        HttpClient client, PublicFormLink link, SubmissionLockInterceptor observer, Func<Task<HttpResponseMessage>, Task> check)
    {
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var submit = SubmitAsync(client, link, cancellation.Token);
        try
        {
            await check(submit);
        }
        finally
        {
            observer.Release.TrySetResult();
            await cancellation.CancelAsync();
            try
            {
                using var response = await submit;
            }
            catch (OperationCanceledException)
            {
            }
        }
    }

    private static async Task WaitForLockAsync(Task signal, Task<HttpResponseMessage> submit)
    {
        if (await Task.WhenAny(signal, submit).WaitAsync(TimeSpan.FromSeconds(20), Cancellation) == submit)
        {
            var response = await submit;
            Assert.Fail($"Submission returned HTTP {(int)response.StatusCode} before reaching the expected lock.");
        }
    }

    private static async Task<HttpResponseMessage> SubmitAsync(HttpClient client, PublicFormLink link, CancellationToken cancellation)
    {
        using var content = new StringContent("""{"answers":{}}""", Encoding.UTF8, "application/json");
        return await client.PostAsync(FormPath(link), content, cancellation);
    }

    private WebApplicationFactory<Program> Host(SubmissionLockInterceptor observer)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        return new FormApplicationFactory(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Nix"] = fixture.ApplicationConnectionString,
            [PublicFormTokenService.SigningKeyConfiguration] = SigningKey,
            [InternalBoundaryMiddleware.SecretConfigurationKey] = "public-form-test-internal-secret",
            [SelfIssuedTokenService.IssuerConfigurationKey] = "https://core.public-form.test",
            [SelfIssuedTokenService.AudienceConfigurationKey] = "nix",
            [SelfIssuedTokenService.KeyIdConfigurationKey] = "public-form-test-key",
            [SelfIssuedTokenService.SigningKeyConfigurationKey] = key.ExportECPrivateKeyPem(),
            ["Nix:Collaboration:BaseUrl"] = "http://127.0.0.1:8100",
            ["Nix:ObjectStorage:Endpoint"] = "http://127.0.0.1:7070",
            ["Nix:ObjectStorage:Region"] = "us-east-1",
            ["Nix:ObjectStorage:Bucket"] = "nix-objects",
            ["Nix:ObjectStorage:AccessKey"] = "form-access",
            ["Nix:ObjectStorage:SecretKey"] = "form-secret",
        }, observer);
    }

    private async Task AssertSavedResponsesAsync(ItemId parent, int count)
    {
        await using var work = await fixture.Application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
        Assert.Equal(count, await work.DbContext.Items.CountAsync(item => item.ParentId == parent, Cancellation));
        // Runtime audit access is insert-only; verification uses the schema owner, never extra grants.
        await using var auditConnection = await fixture.OpenMigratorConnectionAsync();
        await using var audit = new NpgsqlCommand(
            "SELECT count(*) FROM audit_event WHERE tenant_id = @tenant_id AND action = 'public_form.response_created'",
            auditConnection);
        audit.Parameters.AddWithValue("tenant_id", TestTenants.Alpha);
        Assert.Equal((long)count, Assert.IsType<long>(await audit.ExecuteScalarAsync(Cancellation)));
    }

    private async Task SeedCorpusAsync()
    {
        await using var connection = await fixture.OpenMigratorConnectionAsync();
        foreach (var seed in new[] { M0SchemaSeed.Alpha, M0SchemaSeed.Beta })
        {
            await RawSql.ExecuteAsync(connection, null, $$"""
                INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties,
                    lifecycle_state, created_by, last_modified_by, created_at, last_modified_at)
                SELECT gen_random_uuid(), '{{seed.TenantId}}'::uuid, '{{seed.WorkspaceId}}'::uuid,
                    'note', NULL, 900000 + n, jsonb_build_object('title', 'Public form corpus ' || n),
                    'active', '{{seed.PrincipalId}}'::uuid, '{{seed.PrincipalId}}'::uuid, now(), now()
                FROM generate_series(1, 3200) n;
                """);
        }
        await RawSql.ExecuteAsync(connection, null, "ANALYZE item;");
    }

    private sealed class FormApplicationFactory(
        Dictionary<string, string?> settings, SubmissionLockInterceptor observer) : WebApplicationFactory<Program>
    {
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Testing");
            foreach (var (key, value) in settings)
            {
                builder.UseSetting(key, value);
            }
            builder.ConfigureServices(services => services.AddDbContext<NixDbContext>(
                (_, options) => options.AddInterceptors(observer)));
        }
    }

    private sealed class SubmissionLockInterceptor(bool pauseAfterLock, bool explain = false) : DbCommandInterceptor
    {
        internal TaskCompletionSource Arrived { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Locked { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int BackendPid { get; private set; }
        internal string? Plan { get; private set; }

        private static bool IsSubmissionLock(DbCommand command) => command.CommandText.Contains("FOR UPDATE", StringComparison.Ordinal);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (!IsSubmissionLock(command))
            {
                return result;
            }
            var connection = Assert.IsType<NpgsqlConnection>(command.Connection);
            BackendPid = connection.ProcessID;
            Arrived.TrySetResult();
            if (explain)
            {
                // Capture the fixed EF statement and parameter values under the runtime RLS session.
#pragma warning disable CA2100
                await using var plan = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS) " + command.CommandText,
                    connection, Assert.IsType<NpgsqlTransaction>(command.Transaction));
#pragma warning restore CA2100
                foreach (DbParameter parameter in command.Parameters)
                {
                    var source = Assert.IsType<NpgsqlParameter>(parameter);
                    var copy = new NpgsqlParameter { ParameterName = source.ParameterName, Value = source.Value };
                    if (source.NpgsqlDbType != NpgsqlDbType.Unknown)
                    {
                        copy.NpgsqlDbType = source.NpgsqlDbType;
                    }
                    else
                    {
                        copy.DbType = source.DbType;
                    }
                    plan.Parameters.Add(copy);
                }
                var text = new StringBuilder();
                await using var reader = await plan.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    text.AppendLine(reader.GetString(0));
                }
                Plan = text.ToString();
            }
            return result;
        }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result,
            CancellationToken cancellationToken = default)
        {
            if (IsSubmissionLock(command))
            {
                Locked.TrySetResult();
                if (pauseAfterLock)
                {
                    await Release.Task.WaitAsync(cancellationToken);
                }
            }
            return result;
        }
    }
}
