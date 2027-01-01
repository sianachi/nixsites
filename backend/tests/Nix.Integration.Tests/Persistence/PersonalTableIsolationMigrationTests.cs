using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Nix.Integration.Tests.Harness;
using Nix.Persistence;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class PersonalTableIsolationMigrationTests(NixPostgresFixture fixture)
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Personal_rows_survive_downgrade_and_upgrade_and_only_the_trigger_can_promote_chats()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        var options = new DbContextOptionsBuilder<NixDbContext>().UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        var owner = M0SchemaSeed.Alpha.PrincipalId;
        var other = Guid.CreateVersion7();

        async Task<string?> VisibleAsync(Guid principal)
        {
            await using var app = new NpgsqlConnection(fixture.ApplicationConnectionString);
            await app.OpenAsync(Cancellation);
            await using var tx = await app.BeginTransactionAsync(Cancellation);
            await RawSql.ExecuteAsync(app, tx, $"""
                SELECT set_config('nix.tenant_id', {RawSql.Literal(M0SchemaSeed.Alpha.TenantId)}::text, true),
                       set_config('nix.principal_id', {RawSql.Literal(principal)}::text, true)
                """);
            return await RawSql.TextAsync(app, tx, """
                SELECT concat_ws(',', (SELECT count(*) FROM personal_access_token),
                                      (SELECT count(*) FROM browser_session),
                                      (SELECT count(*) FROM canvas_library))
                """);
        }

        try
        {
            await migrator.MigrateAsync("20261230130000_CollaborationWorkflow", Cancellation);
            Assert.Equal("1,1,1", await VisibleAsync(other));
            Assert.True(await context.Database.SqlQueryRaw<bool>("""
                SELECT to_regprocedure('public.nix_promote_hidden_chats()') IS NULL
                   AND has_function_privilege('nix_app', 'public.nix_local_apply_reset(uuid,text,uuid)', 'execute')
                   AND NOT has_function_privilege('nix_collab', 'public.nix_local_apply_reset(uuid,text,uuid)', 'execute') AS "Value"
                """).SingleAsync(Cancellation));

            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
            Assert.Equal("0,0,0", await VisibleAsync(other));
            Assert.Equal("1,1,1", await VisibleAsync(owner));
            Assert.True(await context.Database.SqlQueryRaw<bool>("""
                SELECT NOT has_function_privilege('nix_app', 'public.nix_promote_hidden_chats()', 'execute')
                   AND NOT has_function_privilege('nix_collab', 'public.nix_promote_hidden_chats()', 'execute')
                   AND has_function_privilege('nix_app', 'public.nix_local_apply_reset(uuid,text,uuid)', 'execute')
                   AND NOT has_function_privilege('nix_collab', 'public.nix_local_apply_reset(uuid,text,uuid)', 'execute') AS "Value"
                """).SingleAsync(Cancellation));
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }
    }
}
