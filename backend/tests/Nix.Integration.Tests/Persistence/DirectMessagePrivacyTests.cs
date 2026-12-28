using Microsoft.Extensions.DependencyInjection;
using Nix.Integration.Tests.Harness;
using Nix.Persistence.ObjectStorage;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

[Collection(PostgresSecondaryCollectionDefinition.Name)]
public sealed class DirectMessagePrivacyTests(NixPostgresFixture fixture)
{
    [Fact]
    public async Task Only_current_participants_see_messages_and_sent_attachments()
    {
        await fixture.ResetAsync();
        await M0SchemaSeed.SeedBothTenantsAsync(fixture);
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var workspace = RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId);
        var sender = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        var recipientId = Guid.NewGuid();
        var recipient = RawSql.Literal(recipientId);
        var outsider = RawSql.Literal(Guid.NewGuid());
        var conversation = RawSql.Literal(Guid.NewGuid());
        var message = RawSql.Literal(Guid.NewGuid());
        var upload = RawSql.Literal(Guid.NewGuid());

        await using var migrator = new NpgsqlConnection(fixture.MigratorConnectionString);
        await migrator.OpenAsync(TestContext.Current.CancellationToken);
        await RawSql.ExecuteAsync(migrator, null, $"""
            INSERT INTO principal (principal_id, tenant_id, external_subject, kind, display_name, email, status)
            VALUES ({recipient}, {tenant}, 'dm-recipient', 'user', 'Recipient', 'recipient@example.test', 'active'),
                   ({outsider}, {tenant}, 'dm-outsider', 'user', 'Outsider', 'outsider@example.test', 'active');
            INSERT INTO workspace_member (workspace_id, subject_type, subject_id, tenant_id, role, granted_by, granted_at)
            VALUES ({workspace}, 'principal', {recipient}, {tenant}, 'viewer', {sender}, now()),
                   ({workspace}, 'principal', {outsider}, {tenant}, 'editor', {sender}, now());
            """);

        await using var app = new NpgsqlConnection(fixture.ApplicationConnectionString);
        await app.OpenAsync(TestContext.Current.CancellationToken);
        await using (var transaction = await app.BeginTransactionAsync(TestContext.Current.CancellationToken))
        {
            await SetActor(app, transaction, tenant, sender);
            await RawSql.ExecuteAsync(app, transaction, $"""
                INSERT INTO direct_conversation (tenant_id, workspace_id, id, first_principal, second_principal)
                VALUES ({tenant}, {workspace}, {conversation}, least({sender}, {recipient}), greatest({sender}, {recipient}));
                INSERT INTO direct_message (tenant_id, conversation_id, id, author_id, body, position)
                VALUES ({tenant}, {conversation}, {message}, {sender}, 'private text', 1);
                INSERT INTO file_upload (upload_id, tenant_id, workspace_id, actor_id, idempotency_key, purpose,
                                         file_name, declared_media_type, declared_byte_length, object_key, status,
                                         expires_at, created_at, updated_at)
                VALUES ({upload}, {tenant}, {workspace}, {sender}, 'privacy-test', 'direct_message',
                        'notes.txt', 'text/plain', 3, 'unused', 'pending_upload', now() + interval '1 hour', now(), now());
                INSERT INTO direct_attachment (tenant_id, conversation_id, upload_id, actor_id, file_name, byte_length)
                VALUES ({tenant}, {conversation}, {upload}, {sender}, 'notes.txt', 3);
                """);
            await transaction.CommitAsync(TestContext.Current.CancellationToken);
        }

        // The other participant may read the message but cannot see the author's saves,
        // remove them or create one on behalf of the author.
        await using (var transaction = await app.BeginTransactionAsync(TestContext.Current.CancellationToken))
        {
            await SetActor(app, transaction, tenant, sender);
            var save = $"""
                INSERT INTO chat_follow_up (tenant_id, principal_id, workspace_id, id, kind, conversation_id, message_id, bookmarked_at)
                VALUES ({tenant}, {sender}, {workspace}, gen_random_uuid(), 'direct', {conversation}, {message}::text, now())
                """;
            Assert.Equal(1, await RawSql.ExecuteAsync(app, transaction, save));
            Assert.Equal("direct", await RawSql.TextAsync(app, transaction, "SELECT kind FROM chat_follow_up"));
            await SetActor(app, transaction, tenant, recipient);
            Assert.Null(await RawSql.TextAsync(app, transaction, "SELECT kind FROM chat_follow_up"));
            Assert.Equal(0, await RawSql.ExecuteAsync(app, transaction, $"DELETE FROM chat_follow_up WHERE principal_id = {sender}"));
            var refused = await Assert.ThrowsAsync<PostgresException>(() => RawSql.ExecuteAsync(app, transaction, save));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, refused.SqlState);
        }

        await AssertVisibility(app, tenant, recipient, message, upload, seesMessage: true, seesAttachment: false);
        await AssertVisibility(app, tenant, outsider, message, upload, seesMessage: false, seesAttachment: false);

        await using (var transaction = await app.BeginTransactionAsync(TestContext.Current.CancellationToken))
        {
            await SetActor(app, transaction, tenant, sender);
            Assert.Equal(1, await RawSql.ExecuteAsync(app, transaction, $"""
                UPDATE direct_attachment SET message_id = {message}, media_type = 'text/plain' WHERE upload_id = {upload}
                """));
            Assert.Equal(1, await RawSql.ExecuteAsync(app, transaction, $"""
                UPDATE file_upload SET status = 'completed', expires_at = now() - interval '1 minute' WHERE upload_id = {upload}
                """));
            await transaction.CommitAsync(TestContext.Current.CancellationToken);
        }

        // A sent attachment survives the upload deadline. The reaper owns only unsent drafts.
        await using (var scope = fixture.Application.CreateUnscopedScope())
        {
            var reaper = scope.ServiceProvider.GetRequiredService<AbandonedObjectReaper>();
            Assert.Equal(0, await reaper.ReapOnceAsync(TestContext.Current.CancellationToken));
        }

        await AssertVisibility(app, tenant, recipient, message, upload, seesMessage: true, seesAttachment: true);
        await AssertVisibility(app, tenant, outsider, message, upload, seesMessage: false, seesAttachment: false);
        // Read access to a sent attachment does not transfer authorship or write access.
        await using (var transaction = await app.BeginTransactionAsync(TestContext.Current.CancellationToken))
        {
            await SetActor(app, transaction, tenant, recipient);
            var refused = await Assert.ThrowsAsync<PostgresException>(() =>
                RawSql.ExecuteAsync(app, transaction, $"UPDATE direct_attachment SET message_id = NULL WHERE upload_id = {upload}"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, refused.SqlState);
        }
        await using (var transaction = await app.BeginTransactionAsync(TestContext.Current.CancellationToken))
        {
            await SetActor(app, transaction, tenant, recipient);
            var refused = await Assert.ThrowsAsync<PostgresException>(() =>
                RawSql.ExecuteAsync(app, transaction, $"""
                    INSERT INTO direct_message (tenant_id, conversation_id, id, author_id, body, position)
                    VALUES ({tenant}, {conversation}, gen_random_uuid(), {sender}, 'wrong author', 2)
                    """));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, refused.SqlState);
        }
        var notice = await RawSql.TextAsync(migrator, null, $"""
            SELECT principal_id::text FROM scheduled_trigger WHERE source = 'direct-message.posted' AND rule_id = {message}
            """);
        Assert.Equal(recipientId.ToString("D"), notice);
        await RawSql.ExecuteAsync(migrator, null, $"""
            DELETE FROM workspace_member WHERE tenant_id = {tenant} AND workspace_id = {workspace} AND subject_id = {recipient}
            """);
        await AssertVisibility(app, tenant, recipient, message, upload, seesMessage: false, seesAttachment: false);
        await AssertVisibility(app, tenant, sender, message, upload, seesMessage: false, seesAttachment: false);
    }

    private static Task<int> SetActor(NpgsqlConnection app, NpgsqlTransaction transaction, string tenant, string actor) =>
        RawSql.ExecuteAsync(app, transaction, $"""
            SELECT set_config('nix.tenant_id', {tenant}::text, true), set_config('nix.principal_id', {actor}::text, true)
            """);

    private static async Task AssertVisibility(NpgsqlConnection app, string tenant, string actor, string message, string upload,
        bool seesMessage, bool seesAttachment)
    {
        await using var transaction = await app.BeginTransactionAsync(TestContext.Current.CancellationToken);
        await SetActor(app, transaction, tenant, actor);
        Assert.Equal(seesMessage ? "private text" : null,
            await RawSql.TextAsync(app, transaction, $"SELECT body FROM direct_message WHERE id = {message}"));
        Assert.Equal(seesAttachment ? "notes.txt" : null,
            await RawSql.TextAsync(app, transaction, $"SELECT file_name FROM direct_attachment WHERE upload_id = {upload}"));
    }
}
