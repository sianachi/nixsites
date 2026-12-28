using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Nix.Integration.Tests.Harness;
using Nix.Persistence;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

/// <summary>Upgrade a workspace containing existing chats. The application role reads without an API filter or closure rows.</summary>
[Collection(PostgresCollectionDefinition.Name)]
public sealed class PrivateGroupChatsMigrationTests(NixPostgresFixture fixture)
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Existing_chats_become_private_without_rewriting_history_or_trusting_the_author_of_a_reply()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        var options = new DbContextOptionsBuilder<NixDbContext>().UseNpgsql(fixture.MigratorConnectionString).Options;
        await using var context = new NixDbContext(options);
        var migrator = context.GetService<IMigrator>();
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var workspace = RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId);
        var owner = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        var creator = RawSql.Literal(Guid.NewGuid());
        var legacy = RawSql.Literal(Guid.NewGuid());
        var message = RawSql.Literal(Guid.NewGuid());
        var nested = RawSql.Literal(Guid.NewGuid());
        var mixed = RawSql.Literal(Guid.NewGuid());
        var broken = RawSql.Literal(Guid.NewGuid());
        var ordinary = RawSql.Literal(Guid.NewGuid());

        await using var app = new NpgsqlConnection(fixture.ApplicationConnectionString);
        await app.OpenAsync(Cancellation);
        async Task<string?> VisibleAsync(string actor)
        {
            await using var tx = await app.BeginTransactionAsync(Cancellation);
            await RawSql.ExecuteAsync(app, tx, $"""
                SELECT set_config('nix.tenant_id', {tenant}::text, true), set_config('nix.principal_id', {actor}::text, true)
                """);
            return await RawSql.TextAsync(app, tx, $"""
                SELECT string_agg(properties->>'title', ',' ORDER BY seq) FROM item
                WHERE id IN ({legacy}, {message}, {nested}, {mixed}, {broken}, {ordinary})
                """);
        }

        const string previous = "20261227120000_DirectMessages";
        const string all = "legacy,post,reply,mixed,broken,ordinary";
        await migrator.MigrateAsync(previous, Cancellation);
        try
        {
            await using var db = new NpgsqlConnection(fixture.MigratorConnectionString);
            await db.OpenAsync(Cancellation);
            await RawSql.ExecuteAsync(db, null, $"""
                INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status)
                VALUES ({creator}, {tenant}, 'group-creator', 'user', 'Creator', 'creator@example.test', 'active');
                INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
                VALUES ({workspace}, 'principal', {creator}, {tenant}, 'editor', {owner}, now());

                INSERT INTO item (id, tenant_id, workspace_id, type, parent_id, seq, properties,
                                  lifecycle_state, created_by, last_modified_by, created_at, last_modified_at)
                SELECT id, {tenant}, {workspace}, kind, parent, seq, jsonb_build_object('title', title, '$chat', roster),
                       'active', author, author, now(), now()
                FROM (VALUES
                    ({legacy}, 'chat', NULL, 1010, 'legacy', jsonb_build_object('pets', jsonb_build_array(
                        jsonb_build_object('id', {owner}, 'name', 'Same id as the owner')))::text, {creator}),
                    ({message}, 'message', {legacy}, 1020, 'post', NULL, {creator}),
                    ({nested}, 'message', {message}, 1030, 'reply', NULL, {owner}),
                    ({mixed}, 'chat', NULL, 1040, 'mixed', jsonb_build_object('pets', '[]'::jsonb,
                        'people', jsonb_build_array(jsonb_build_object('id', {owner}, 'name', 'Owner')))::text, {creator}),
                    ({broken}, 'chat', NULL, 1050, 'broken', 'not-json', {creator}),
                    ({ordinary}, 'message', NULL, 1060, 'ordinary', NULL, {creator})
                ) AS seed(id, kind, parent, seq, title, roster, author);
                """);

            Assert.Equal(all, await VisibleAsync(owner));
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
            Assert.Equal(all, await VisibleAsync(creator));
            Assert.Equal("mixed,ordinary", await VisibleAsync(owner));

            // No grants are inherited from the author, a matching pet id, or a stale derived path.
            await using var tx = await app.BeginTransactionAsync(Cancellation);
            await RawSql.ExecuteAsync(app, tx, $"""
                SELECT set_config('nix.tenant_id', {tenant}::text, true), set_config('nix.principal_id', {owner}::text, true)
                """);
            Assert.Equal(0, await RawSql.ExecuteAsync(app, tx, $"UPDATE item SET properties = NULL WHERE id = {legacy}"));
            var denied = await Assert.ThrowsAsync<PostgresException>(() => RawSql.ExecuteAsync(app, tx,
                $"UPDATE item SET parent_id = {nested} WHERE id = {ordinary}"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, denied.SqlState);
            await tx.RollbackAsync(Cancellation);

            // Hand over a populated group without rewriting the audit author. The original owner must
            // lose the root and both levels of replies even without a single derived closure edge.
            await RawSql.ExecuteAsync(db, null, $"""
                UPDATE item SET properties = jsonb_set(properties, ARRAY['$chat'],
                    to_jsonb(jsonb_build_object('ownerId', {owner}, 'people', '[]'::jsonb, 'pets', '[]'::jsonb)::text))
                    WHERE id = {legacy};
                """);
            Assert.Equal("mixed,broken,ordinary", await VisibleAsync(creator));
            Assert.Equal("legacy,post,reply,mixed,ordinary", await VisibleAsync(owner));
            Assert.Equal(1, await RawSql.CountAsync(db, null, $"SELECT count(*) FROM item WHERE id = {legacy} AND created_by = {creator}"));
            Assert.Equal(0, await RawSql.CountAsync(db, null, """
                SELECT count(*) FROM pg_roles WHERE rolname IN ('nix_app', 'nix_collab')
                  AND has_function_privilege(rolname, 'public.nix_group_chat_members(jsonb,uuid)', 'EXECUTE')
                """));
            await RawSql.ExecuteAsync(db, null, $"""
                UPDATE item SET properties = jsonb_set(properties, ARRAY['$chat'],
                    to_jsonb(jsonb_build_object('closed', true, 'people', '[]'::jsonb, 'pets', '[]'::jsonb)::text))
                    WHERE id = {legacy};
                """);
            Assert.Equal("mixed,ordinary", await VisibleAsync(owner));
            Assert.Equal("mixed,broken,ordinary", await VisibleAsync(creator));
            var unsafeRevert = await Assert.ThrowsAsync<PostgresException>(() =>
                migrator.MigrateAsync("20261227193000_PrivateGroupChats", Cancellation));
            Assert.Equal(PostgresErrorCodes.RaiseException, unsafeRevert.SqlState);
            await RawSql.ExecuteAsync(db, null, $"""
                UPDATE item SET properties = jsonb_set(properties, ARRAY['$chat'],
                    to_jsonb(jsonb_build_object('pets', '[]'::jsonb)::text)) WHERE id = {legacy};
                """);

            await migrator.MigrateAsync(previous, Cancellation);
            Assert.Equal(all, await VisibleAsync(owner));
        }
        finally
        {
            await migrator.MigrateAsync(targetMigration: null, cancellationToken: Cancellation);
        }

        Assert.Equal("mixed,ordinary", await VisibleAsync(owner));
        Assert.Equal(all, await VisibleAsync(creator));

        // Backlink extraction checks ids through the same item policy. It must still
        // resolve ordinary targets without seeing private targets or message bodies.
        var collabConnection = new NpgsqlConnectionStringBuilder(fixture.ApplicationConnectionString)
        {
            Username = NixDatabaseRoles.Collaboration,
            Password = NixDatabaseRoles.Password,
        };
        await using var collab = new NpgsqlConnection(collabConnection.ConnectionString);
        await collab.OpenAsync(Cancellation);
        await using var links = await collab.BeginTransactionAsync(Cancellation);
        await RawSql.ExecuteAsync(collab, links, $"""
            SELECT set_config('nix.tenant_id', {tenant}::text, true), set_config('nix.principal_id', {owner}::text, true)
            """);
        Assert.Equal(2, await RawSql.CountAsync(collab, links, $"SELECT count(id) FROM item WHERE id IN ({mixed}, {ordinary})"));
        Assert.Equal(0, await RawSql.CountAsync(collab, links, $"SELECT count(id) FROM item WHERE id IN ({legacy}, {message}, {nested}, {broken})"));
        var content = await Assert.ThrowsAsync<PostgresException>(() => RawSql.TextAsync(collab, links,
            $"SELECT properties::text FROM item WHERE id = {mixed}"));
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, content.SqlState);
    }
}
