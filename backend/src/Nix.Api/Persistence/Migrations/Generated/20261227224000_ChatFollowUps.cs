using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

[DbContext(typeof(NixDbContext))]
[Migration("20261227224000_ChatFollowUps")]
public sealed class ChatFollowUps : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // Only opaque addresses live here. Names, message text and file capabilities stay at the source.
        migrationBuilder.Sql("""
            CREATE TABLE chat_follow_up (
                tenant_id uuid NOT NULL,
                principal_id uuid NOT NULL,
                workspace_id uuid NOT NULL,
                id uuid NOT NULL,
                kind text NOT NULL CHECK (kind IN ('direct', 'group', 'thread', 'pet')),
                conversation_id uuid NOT NULL,
                message_id varchar(80) NOT NULL,
                bookmarked_at timestamptz,
                remind_at timestamptz,
                PRIMARY KEY (tenant_id, principal_id, id),
                UNIQUE (tenant_id, principal_id, workspace_id, kind, conversation_id, message_id),
                FOREIGN KEY (tenant_id, principal_id) REFERENCES principal(tenant_id, principal_id) ON DELETE CASCADE,
                FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspace(tenant_id, workspace_id) ON DELETE CASCADE,
                CHECK (bookmarked_at IS NOT NULL OR remind_at IS NOT NULL),
                CHECK (CASE WHEN kind = 'pet' THEN message_id ~ '^[A-Za-z0-9:_.-]{1,80}$'
                       ELSE message_id::uuid::text = message_id END)
            );
            ALTER TABLE chat_follow_up ENABLE ROW LEVEL SECURITY;
            ALTER TABLE chat_follow_up FORCE ROW LEVEL SECURITY;
            REVOKE ALL ON chat_follow_up FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT, UPDATE, DELETE ON chat_follow_up TO nix_app;
            CREATE POLICY chat_follow_up_owner ON chat_follow_up
                USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                   AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid)
                WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                   AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid);
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // Only the new personal saves and their delivery state are lost on downgrade.
        migrationBuilder.Sql("""
            DELETE FROM scheduled_trigger WHERE source = 'chat.reminder';
            DELETE FROM notification WHERE dedupe_key LIKE 'chat-reminder:%';
            DROP TABLE chat_follow_up;
            """);
    }
}
