using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Nix.Integration.Tests.Harness;
using Nix.Persistence;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class RemoveNativeSyncMigrationTests(NixPostgresFixture fixture) : IAsyncLifetime
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        await M0SchemaSeed.SeedCurrentSchemaRowsAsync(fixture);
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task Upgrade_drops_the_feed_and_the_handoff_keeps_the_item_revision_and_walks_back_and_forth()
    {
        var options = new DbContextOptionsBuilder<NixDbContext>()
            .UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        try
        {
            await AssertRemovedAsync(context);

            // Down brings back what the older migrations drop in their own Down steps.
            await migrator.MigrateAsync("20261122140000_SyncBoundedExpiry", Cancellation);
            Assert.Equal(1, await CountAsync(context, "SELECT count(*)::int AS \"Value\" FROM information_schema.tables WHERE table_name = 'workspace_sync_change'"));
            Assert.Equal(1, await CountAsync(context, "SELECT count(*)::int AS \"Value\" FROM information_schema.tables WHERE table_name = 'native_login_handoff'"));
            Assert.Equal(1, await CountAsync(context, "SELECT count(*)::int AS \"Value\" FROM pg_proc WHERE proname = 'native_sync_flush'"));
            Assert.Equal(1, await CountAsync(context, "SELECT count(*)::int AS \"Value\" FROM information_schema.columns WHERE table_name = 'local_second_step' AND column_name = 'native'"));

            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
            await AssertRemovedAsync(context);
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }
    }

    private static async Task AssertRemovedAsync(NixDbContext context)
    {
        Assert.Equal(0, await CountAsync(context, """
            SELECT count(*)::int AS "Value" FROM information_schema.tables
             WHERE table_name IN ('workspace_sync_change', 'workspace_sync_revision', 'native_login_handoff')
            """));
        Assert.Equal(0, await CountAsync(context, """
            SELECT count(*)::int AS "Value" FROM pg_proc
             WHERE proname LIKE 'native\_sync\_%' OR proname IN ('nix_create_native_handoff', 'nix_consume_native_handoff')
            """));
        Assert.Equal(0, await CountAsync(context, """
            SELECT count(*)::int AS "Value" FROM pg_trigger WHERE tgname LIKE 'native\_sync\_%' AND NOT tgisinternal
            """));
        Assert.Equal(0, await CountAsync(context, """
            SELECT count(*)::int AS "Value" FROM information_schema.columns
             WHERE table_name = 'local_second_step' AND column_name = 'native'
            """));
        Assert.Equal(0, await CountAsync(context, "SELECT count(*)::int AS \"Value\" FROM pg_indexes WHERE indexname = 'item_native_snapshot'"));
        // Kept: pet task renames compare these counts, and record upserts keep their receipts here.
        Assert.Equal(2, await CountAsync(context, """
            SELECT count(*)::int AS "Value" FROM pg_trigger WHERE tgname IN ('item_revision_stage', 'item_revision_flush') AND NOT tgisinternal
            """));
        Assert.Equal(2, await CountAsync(context, """
            SELECT count(*)::int AS "Value" FROM information_schema.tables
             WHERE table_name IN ('workspace_sync_item_revision', 'native_replay_receipt')
            """));
    }

    private static async Task<int> CountAsync(NixDbContext context, string sql) =>
        (await context.Database.SqlQueryRaw<int>(sql).ToListAsync(Cancellation)).Single();
}
