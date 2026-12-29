using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Nix.Abstractions;
using Nix.Features.Pets;
using Nix.Integration.Tests.Harness;
using Nix.Persistence;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class RestoreOpenAiProviderMigrationTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private const string BeforeCalls = "20261227224000_ChatFollowUps";
    private const string Previous = "20261228110000_CompanionCalls";
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task Existing_call_keys_keep_their_owner_protected_bytes_hint_and_revision_after_upgrade()
    {
        var options = new DbContextOptionsBuilder<NixDbContext>().UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        await migrator.MigrateAsync(Previous, Cancellation);
        try
        {
            var protector = new PetProviderKeyProtector(new EphemeralDataProtectionProvider());
            var savedAt = new DateTimeOffset(2026, 12, 28, 11, 10, 0, TimeSpan.Zero);
            const string alpha = "fixture-migrated-openai-alpha-1234";
            const string beta = "fixture-migrated-openai-beta-5678";
            var entries = new[]
            {
                new Credential(TestTenants.AlphaContext, alpha, protector.Protect(alpha)),
                new Credential(TestTenants.BetaContext, beta, protector.Protect(beta)),
            };
            foreach (var entry in entries)
            {
                await context.Database.ExecuteSqlAsync($"""
                    INSERT INTO pet_provider_credential (tenant_id, principal_id, provider, protected_key, key_hint, saved_at)
                    VALUES ({entry.Owner.TenantId.Value}, {entry.Owner.PrincipalId.Value}, 'openai-live', {entry.ProtectedKey}, {entry.Hint}, {savedAt});
                    INSERT INTO pet_usage (id, tenant_id, principal_id, pet_id, provider, model, source,
                        input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd, started_at, duration_ms)
                    VALUES (gen_random_uuid(), {entry.Owner.TenantId.Value}, {entry.Owner.PrincipalId.Value}, gen_random_uuid(),
                        'openai-live', 'gpt-live-1.2', 'call.personal', 10, 0, 0, 10, 0.01, {savedAt}, 1000);
                    """, Cancellation);
            }

            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
            foreach (var entry in entries)
            {
                await using var work = await fixture.Application.BeginUnitOfWorkAsync(entry.Owner, Cancellation);
                var store = work.Resolve<IPetProviderCredentialStore>();
                var credential = Assert.Single(await store.ListAsync(entry.Owner.TenantId, entry.Owner.PrincipalId, Cancellation));
                Assert.Equal("openai", credential.Provider);
                Assert.Equal(entry.Hint, credential.KeyHint);
                Assert.Equal(savedAt, credential.SavedAt);
                Assert.Equal(entry.ProtectedKey, credential.ProtectedKey.ToArray());
                Assert.Equal(entry.Key, protector.Unprotect(credential.ProtectedKey));
            }

            var historicalUsage = await context.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM pet_usage WHERE provider = 'openai-live' AND source = 'call.personal'
                """).SingleAsync(Cancellation);
            Assert.Equal(entries.Length, historicalUsage);
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }
    }

    [Theory]
    [InlineData("history")]
    [InlineData("key")]
    [InlineData("call usage")]
    [InlineData("chat usage")]
    [InlineData("profile")]
    public async Task Downgrade_keeps_data_an_older_build_cannot_represent(string data)
    {
        var options = new DbContextOptionsBuilder<NixDbContext>().UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        var owner = M0SchemaSeed.Alpha;
        if (data == "history")
        {
            await M0SchemaSeed.SeedPetCallsAsync(fixture);
        }
        else if (data == "key")
        {
            await context.Database.ExecuteSqlAsync($"""
                INSERT INTO pet_provider_credential (tenant_id, principal_id, provider, protected_key, key_hint, saved_at)
                VALUES ({owner.TenantId}, {owner.PrincipalId}, 'openai', decode('0102', 'hex'), 'seed', now())
                """, Cancellation);
        }
        else if (data == "profile")
        {
            await context.Database.ExecuteSqlAsync($"""
                UPDATE pet_preferences SET settings = jsonb_set(settings, ARRAY['profiles'],
                    jsonb_build_array(jsonb_build_object('provider', 'openai'))) WHERE principal_id = {owner.PrincipalId}
                """, Cancellation);
        }
        else
        {
            var chat = data == "chat usage";
            await context.Database.ExecuteSqlAsync($"""
                INSERT INTO pet_usage (id, tenant_id, principal_id, pet_id, provider, model, source,
                    input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd, started_at, duration_ms)
                VALUES (gen_random_uuid(), {owner.TenantId}, {owner.PrincipalId}, gen_random_uuid(),
                    {(chat ? "openai" : "openai-live")}, {(chat ? "gpt-6-luna" : "gpt-live-1.2")},
                    {(chat ? "app" : "call.personal")}, 10, 0, 0, 10, 0.01, now(), 1000)
                """, Cancellation);
        }

        try
        {
            var target = data is "profile" or "chat usage" ? Previous : BeforeCalls;
            var refusal = await Assert.ThrowsAsync<PostgresException>(() => migrator.MigrateAsync(target, Cancellation));
            Assert.Equal(PostgresErrorCodes.RaiseException, refusal.SqlState);
            Assert.Contains("Cannot downgrade", refusal.MessageText, StringComparison.Ordinal);
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }

        var retained = await context.Database.SqlQueryRaw<int>("""
            SELECT (
                (SELECT count(*) FROM pet_call WHERE history = 'Private call') +
                (SELECT count(*) FROM pet_provider_credential WHERE provider = 'openai' AND key_hint = 'seed') +
                (SELECT count(*) FROM pet_usage WHERE provider IN ('openai', 'openai-live')) +
                (SELECT count(*) FROM pet_preferences WHERE settings->'profiles'->0->>'provider' = 'openai')
            )::int AS "Value"
            """).SingleAsync(Cancellation);
        Assert.Equal(data == "history" ? 2 : 1, retained);
    }

    private sealed record Credential(NixSessionContext Owner, string Key, byte[] ProtectedKey)
    {
        public string Hint => Key[^4..];
    }
}
