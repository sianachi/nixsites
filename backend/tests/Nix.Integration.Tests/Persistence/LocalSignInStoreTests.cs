using Microsoft.AspNetCore.DataProtection;
using Nix.Abstractions;
using Nix.Domain.Identity;
using Nix.Integration.Tests.Harness;
using Nix.Persistence.Identity;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

/// <summary>The local sign-in functions over real Postgres: the pause, single-use links, codes and challenges.</summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class LocalSignInStoreTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static readonly PrincipalId Alpha = PrincipalId.From(TestTenants.AlphaPrincipal);
    private static readonly PrincipalId Beta = PrincipalId.From(TestTenants.BetaPrincipal);

    private NpgsqlDataSource _dataSource = null!;
    private LocalAccountStore _accounts = null!;
    private LocalCredentialStore _credentials = null!;
    private LocalAccountLinkStore _links = null!;

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        _dataSource = NpgsqlDataSource.Create(fixture.ApplicationConnectionString);

        // Only the pre-tenant methods are exercised here; creation needs a unit of work and is covered by the HTTP lane.
        _accounts = new LocalAccountStore(_dataSource, null!, null!, null!);
        _credentials = new LocalCredentialStore(_dataSource, new EphemeralDataProtectionProvider());
        _links = new LocalAccountLinkStore(_dataSource);

        Assert.True(await CreateAccountAsync(Alpha, "alpha@example.test"));
    }

    public async ValueTask DisposeAsync() => await _dataSource.DisposeAsync();

    [Fact]
    public async Task An_account_is_found_by_email_across_tenants_and_emails_are_unique_install_wide()
    {
        var found = await _accounts.FindByEmailAsync("alpha@example.test", Cancellation);

        Assert.NotNull(found);
        Assert.Equal(Alpha, found.PrincipalId);
        Assert.True(await _accounts.AnyAsync(Cancellation));
        Assert.False(await CreateAccountAsync(Beta, "alpha@example.test"));
        Assert.Null(await _accounts.FindByEmailAsync("nobody@example.test", Cancellation));
    }

    [Fact]
    public async Task Ten_failures_pause_the_account_and_a_password_change_lifts_the_pause()
    {
        for (var i = 0; i < 9; i++)
        {
            Assert.Null(await _accounts.RegisterFailureAsync(Alpha, Cancellation));
        }

        var until = await _accounts.RegisterFailureAsync(Alpha, Cancellation);

        Assert.NotNull(until);
        Assert.True(until > DateTimeOffset.UtcNow.AddMinutes(4));
        Assert.True((await _accounts.FindByEmailAsync("alpha@example.test", Cancellation))!.IsPaused(DateTimeOffset.UtcNow));

        Assert.True(await _accounts.SetPasswordAsync(Alpha, "$argon2id$stub", changed: true, Cancellation));
        Assert.False((await _accounts.FindByEmailAsync("alpha@example.test", Cancellation))!.IsPaused(DateTimeOffset.UtcNow));
    }

    [Fact]
    public async Task The_hash_mix_counts_carried_over_bcrypt_and_setup_refuses_an_install_with_two_tenants()
    {
        Assert.True(await _accounts.SetPasswordAsync(Alpha, "$2a$14$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW", changed: true, Cancellation));

        var mix = await _accounts.HashMixAsync(Cancellation);

        Assert.Equal((1, 14), (mix.Bcrypt, mix.BcryptCost));
        Assert.Null(await _accounts.FindSessionAsync(BrowserSessionId.From(Guid.NewGuid()), Cancellation));
        await using var command = _dataSource.CreateCommand("SELECT nix_local_setup_tenant()");
        Assert.Equal(DBNull.Value, await command.ExecuteScalarAsync(Cancellation));
    }

    [Fact]
    public async Task A_link_works_once_and_a_newer_link_replaces_an_unused_one()
    {
        var first = LocalLinkToken.Mint();
        var second = LocalLinkToken.Mint();
        var expires = DateTimeOffset.UtcNow.AddHours(1);
        Assert.True(await _links.CreateAsync(Alpha, LocalLinkPurpose.Setup, first.Hash, expires, null, Cancellation));
        Assert.True(await _links.CreateAsync(Alpha, LocalLinkPurpose.Reset, second.Hash, expires, null, Cancellation));

        Assert.Null(await _links.FindAsync(first.Hash, Cancellation));
        Assert.Equal(LocalLinkPurpose.Reset, (await _links.FindAsync(second.Hash, Cancellation))!.Purpose);
        Assert.NotNull(await _links.ConsumeAsync(second.Hash, Cancellation));
        Assert.Null(await _links.ConsumeAsync(second.Hash, Cancellation));
        Assert.Null(await _links.FindAsync(second.Hash, Cancellation));
    }

    [Fact]
    public async Task An_expired_link_is_unknown()
    {
        var token = LocalLinkToken.Mint();
        Assert.True(await _links.CreateAsync(Alpha, LocalLinkPurpose.Reset, token.Hash, DateTimeOffset.UtcNow.AddSeconds(-1), null, Cancellation));

        Assert.Null(await _links.FindAsync(token.Hash, Cancellation));
        Assert.Null(await _links.ConsumeAsync(token.Hash, Cancellation));
    }

    [Fact]
    public async Task An_authenticator_code_step_is_accepted_once_and_only_in_order()
    {
        Assert.True(await _credentials.SetPendingTotpAsync(Alpha, [1, 2, 3, 4], Cancellation));
        Assert.False(await _credentials.UseTotpStepAsync(Alpha, 100, Cancellation));

        Assert.True(await _credentials.ConfirmTotpAsync(Alpha, 100, Cancellation));
        Assert.False(await _credentials.UseTotpStepAsync(Alpha, 100, Cancellation));
        Assert.False(await _credentials.UseTotpStepAsync(Alpha, 99, Cancellation));
        Assert.True(await _credentials.UseTotpStepAsync(Alpha, 101, Cancellation));

        var stored = await _credentials.GetTotpAsync(Alpha, Cancellation);
        Assert.Equal(new byte[] { 1, 2, 3, 4 }, stored!.Secret.ToArray());
        Assert.Equal(101, stored.LastUsedStep);
    }

    [Fact]
    public async Task A_challenge_is_taken_once_and_five_wrong_answers_end_it()
    {
        var id = Guid.CreateVersion7();
        Assert.True(await _links.CreateAsync(id, LocalChallengeKind.SecondStep, Alpha, "state", "/home", DateTimeOffset.UtcNow.AddMinutes(5), Cancellation));

        Assert.NotNull(await _links.GetAsync(id, LocalChallengeKind.SecondStep, Cancellation));
        Assert.Null(await _links.GetAsync(id, LocalChallengeKind.PasskeySignIn, Cancellation));
        for (var i = 0; i < 5; i++)
        {
            await _links.BumpAsync(id, Cancellation);
        }

        Assert.Null(await _links.TakeAsync(id, LocalChallengeKind.SecondStep, Cancellation));

        var other = Guid.CreateVersion7();
        Assert.True(await _links.CreateAsync(other, LocalChallengeKind.PasskeySignIn, null, "{}", null, DateTimeOffset.UtcNow.AddMinutes(5), Cancellation));
        Assert.NotNull(await _links.TakeAsync(other, LocalChallengeKind.PasskeySignIn, Cancellation));
        Assert.Null(await _links.TakeAsync(other, LocalChallengeKind.PasskeySignIn, Cancellation));
    }

    [Fact]
    public async Task Passkeys_are_found_by_credential_id_and_removed_by_their_owner_only()
    {
        var passkey = new LocalPasskeyRecord(
            Guid.CreateVersion7(), new byte[] { 9, 9, 9 }, new byte[] { 1 }, 0, null, ["internal"], "nix.example", LocalPasskeyKind.Passkey, "Laptop", DateTimeOffset.UtcNow, null);
        Assert.True(await _credentials.AddPasskeyAsync(Alpha, passkey, Cancellation));
        Assert.False(await _credentials.AddPasskeyAsync(Alpha, passkey with { Id = Guid.CreateVersion7() }, Cancellation));

        var owner = await _credentials.FindPasskeyAsync(new byte[] { 9, 9, 9 }, Cancellation);
        Assert.Equal(Alpha, owner!.PrincipalId);

        Assert.False(await _credentials.RemovePasskeyAsync(Beta, passkey.Id, Cancellation));
        Assert.True(await _credentials.RemovePasskeyAsync(Alpha, passkey.Id, Cancellation));
    }

    [Fact]
    public async Task A_reset_link_with_a_password_removes_every_other_way_in()
    {
        var intruder = await SeedOtherWaysInAsync();
        var link = await ConsumeLinkAsync(LocalLinkPurpose.Reset);

        Assert.True(await _links.ApplyResetAsync(link.Id, "$argon2id$new", null, Cancellation));

        var account = await _accounts.FindByPrincipalAsync(Alpha, Cancellation);
        Assert.Equal("$argon2id$new", account!.PasswordHash);
        Assert.Equal((0, 0, false), (account.PasskeyCount, account.SecurityKeyCount, account.TotpEnabled));
        Assert.Null(await _credentials.FindPasskeyAsync(intruder.CredentialId.ToArray(), Cancellation));
        Assert.Equal(0, await StandingAsync());
        // The devices that received the person's notifications go too, and only theirs.
        Assert.Equal(0, await CountAsync($"SELECT count(*) FROM push_subscription WHERE principal_id = '{Alpha.Value:D}'"));
        Assert.Equal(1, await CountAsync($"SELECT count(*) FROM push_subscription WHERE principal_id = '{Beta.Value:D}'"));
        Assert.Equal(1, await CountAsync($"SELECT count(*) FROM calendar_feed WHERE principal_id = '{Beta.Value:D}' AND revoked_at IS NULL"));
        Assert.Equal(1, await CountAsync($"SELECT count(*) FROM pet_peer WHERE owner_id = '{Beta.Value:D}' AND revoked_at IS NULL"));
        // The other tenant's person keeps their token, and the link cannot be applied twice.
        Assert.Equal(1, await CountAsync($"SELECT count(*) FROM personal_access_token WHERE principal_id = '{Beta.Value:D}' AND revoked_at IS NULL"));
        Assert.False(await _links.ApplyResetAsync(link.Id, "$argon2id$again", null, Cancellation));
    }

    [Fact]
    public async Task A_reset_link_with_a_passkey_keeps_only_that_passkey_and_clears_the_password()
    {
        var intruder = await SeedOtherWaysInAsync();
        var link = await ConsumeLinkAsync(LocalLinkPurpose.Reset);
        var fresh = intruder with { Id = Guid.CreateVersion7(), CredentialId = new byte[] { 5, 5, 5 }, Name = "New" };
        Assert.True(await _credentials.AddPasskeyAsync(Alpha, fresh, Cancellation));

        // Neither or both arguments, and a passkey that is not the person's, change nothing.
        Assert.False(await _links.ApplyResetAsync(link.Id, null, null, Cancellation));
        Assert.False(await _links.ApplyResetAsync(link.Id, "$argon2id$x", fresh.Id, Cancellation));
        Assert.False(await _links.ApplyResetAsync(link.Id, null, Guid.CreateVersion7(), Cancellation));
        Assert.True(await _links.ApplyResetAsync(link.Id, null, fresh.Id, Cancellation));

        var account = await _accounts.FindByPrincipalAsync(Alpha, Cancellation);
        Assert.Null(account!.PasswordHash);
        Assert.Equal((1, 0, false), (account.PasskeyCount, account.SecurityKeyCount, account.TotpEnabled));
        Assert.Equal(fresh.Id, Assert.Single(await _credentials.ListPasskeysAsync(Alpha, Cancellation)).Id);
        Assert.Equal(0, await StandingAsync());
    }

    [Fact]
    public async Task A_setup_link_and_an_unused_reset_link_cannot_clear_an_account()
    {
        _ = await SeedOtherWaysInAsync();
        // Other tests in this class leave sessions behind, so compare with what stood before.
        var standing = await StandingAsync();
        var setup = await ConsumeLinkAsync(LocalLinkPurpose.Setup);
        Assert.False(await _links.ApplyResetAsync(setup.Id, "$argon2id$new", null, Cancellation));

        var token = LocalLinkToken.Mint();
        Assert.True(await _links.CreateAsync(Alpha, LocalLinkPurpose.Reset, token.Hash, DateTimeOffset.UtcNow.AddHours(1), null, Cancellation));
        var unused = await _links.FindAsync(token.Hash, Cancellation);
        Assert.False(await _links.ApplyResetAsync(unused!.Id, "$argon2id$new", null, Cancellation));

        Assert.Equal("$argon2id$old", (await _accounts.FindByPrincipalAsync(Alpha, Cancellation))!.PasswordHash);
        Assert.Equal(standing, await StandingAsync());
    }

    /// <summary>A password, an intruder's passkey, a security key, an authenticator app, a browser session and a command-line one.</summary>
    private async Task<LocalPasskeyRecord> SeedOtherWaysInAsync()
    {
        Assert.True(await _accounts.SetPasswordAsync(Alpha, "$argon2id$old", changed: true, Cancellation));
        var passkey = new LocalPasskeyRecord(
            Guid.CreateVersion7(), new byte[] { 9, 9, 9 }, new byte[] { 1 }, 0, null, ["internal"], "nix.example", LocalPasskeyKind.Passkey, "Intruder", DateTimeOffset.UtcNow, null);
        Assert.True(await _credentials.AddPasskeyAsync(Alpha, passkey, Cancellation));
        Assert.True(await _credentials.AddPasskeyAsync(
            Alpha, passkey with { Id = Guid.CreateVersion7(), CredentialId = new byte[] { 8, 8, 8 }, Kind = LocalPasskeyKind.SecurityKey }, Cancellation));
        Assert.True(await _credentials.SetPendingTotpAsync(Alpha, [1, 2, 3, 4], Cancellation));
        Assert.True(await _credentials.ConfirmTotpAsync(Alpha, 100, Cancellation));
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, null, $"""
                INSERT INTO browser_session(session_id,tenant_id,principal_id,token_hash,created_at,expires_at)
                SELECT md5('reset'||n)::uuid, '{M0SchemaSeed.Alpha.TenantId:D}', '{Alpha.Value:D}',
                    md5('reset'||n)||md5('reset'||n), now(), now()+interval '8 hours' FROM generate_series(1,2) n;
                INSERT INTO cli_session_link(session_id,source_session_id) VALUES (md5('reset2')::uuid, md5('reset1')::uuid);
                INSERT INTO calendar_feed(id, secret_hash, tenant_id, principal_id, workspace_id, created_at)
                SELECT gen_random_uuid(), md5(id::text) || md5(id::text), tenant_id, created_by, workspace_id, now()
                  FROM item WHERE id IN ('{M0SchemaSeed.Alpha.ItemId:D}', '{M0SchemaSeed.Beta.ItemId:D}');
                INSERT INTO pet_peer(id, tenant_id, owner_id, workspace_id, item_id, pet_id, name, kind, expires_at)
                SELECT gen_random_uuid(), tenant_id, created_by, workspace_id, id, gen_random_uuid(), 'Test', 'client', now() + interval '1 day'
                  FROM item WHERE id IN ('{M0SchemaSeed.Alpha.ItemId:D}', '{M0SchemaSeed.Beta.ItemId:D}');
                """);
        }

        return passkey;
    }

    /// <summary>Ways to retain access to the account or its data after recovery.</summary>
    private async Task<long> StandingAsync() => await CountAsync($"""
        SELECT (SELECT count(*) FROM personal_access_token WHERE principal_id = '{Alpha.Value:D}' AND revoked_at IS NULL)
             + (SELECT count(*) FROM browser_session WHERE principal_id = '{Alpha.Value:D}' AND revoked_at IS NULL)
             + (SELECT count(*) FROM calendar_feed WHERE principal_id = '{Alpha.Value:D}' AND revoked_at IS NULL)
             + (SELECT count(*) FROM pet_peer WHERE owner_id = '{Alpha.Value:D}' AND revoked_at IS NULL)
             + (SELECT count(*) FROM push_subscription WHERE principal_id = '{Alpha.Value:D}')
        """);

    private async Task<long> CountAsync(string sql)
    {
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            return await RawSql.CountAsync(connection, null, sql);
        }
    }

    private async Task<LocalLinkRecord> ConsumeLinkAsync(LocalLinkPurpose purpose)
    {
        var token = LocalLinkToken.Mint();
        Assert.True(await _links.CreateAsync(Alpha, purpose, token.Hash, DateTimeOffset.UtcNow.AddHours(1), null, Cancellation));
        return (await _links.ConsumeAsync(token.Hash, Cancellation))!;
    }

    private async Task<bool> CreateAccountAsync(PrincipalId principal, string email)
    {
        var connection = await fixture.OpenApplicationConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            var command = new NpgsqlCommand("SELECT nix_local_create_account(@principal, @email, NULL)", connection);
            await using (command.ConfigureAwait(false))
            {
                command.Parameters.AddWithValue("principal", principal.Value);
                command.Parameters.AddWithValue("email", email);
                return (bool)(await command.ExecuteScalarAsync(Cancellation))!;
            }
        }
    }
}
