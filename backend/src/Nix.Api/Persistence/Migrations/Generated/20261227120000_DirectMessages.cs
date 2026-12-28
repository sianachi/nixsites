using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

[DbContext(typeof(NixDbContext))]
[Migration("20261227120000_DirectMessages")]
public sealed class DirectMessages : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TABLE direct_conversation (
                tenant_id uuid NOT NULL,
                workspace_id uuid NOT NULL,
                id uuid NOT NULL,
                first_principal uuid NOT NULL,
                second_principal uuid NOT NULL,
                first_read bigint NOT NULL DEFAULT 0,
                second_read bigint NOT NULL DEFAULT 0,
                updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (tenant_id, id),
                UNIQUE (tenant_id, workspace_id, first_principal, second_principal),
                CHECK (first_principal < second_principal),
                FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspace(tenant_id, workspace_id) ON DELETE CASCADE,
                FOREIGN KEY (tenant_id, first_principal) REFERENCES principal(tenant_id, principal_id) ON DELETE CASCADE,
                FOREIGN KEY (tenant_id, second_principal) REFERENCES principal(tenant_id, principal_id) ON DELETE CASCADE
            );
            CREATE INDEX ix_direct_conversation_first ON direct_conversation (tenant_id, workspace_id, first_principal, updated_at DESC, id);
            CREATE INDEX ix_direct_conversation_second ON direct_conversation (tenant_id, workspace_id, second_principal, updated_at DESC, id);

            CREATE TABLE direct_message (
                tenant_id uuid NOT NULL,
                conversation_id uuid NOT NULL,
                id uuid NOT NULL,
                author_id uuid NOT NULL,
                position bigint NOT NULL CHECK (position > 0),
                upload_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
                body text NOT NULL CHECK (char_length(body) <= 12000),
                created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (tenant_id, conversation_id, id),
                UNIQUE (tenant_id, conversation_id, position),
                FOREIGN KEY (tenant_id, conversation_id) REFERENCES direct_conversation(tenant_id, id) ON DELETE CASCADE
            );

            CREATE FUNCTION nix_is_direct_message_member(p_tenant uuid, p_workspace uuid, p_principal uuid)
            RETURNS boolean
            LANGUAGE sql STABLE
            SET search_path = pg_catalog, pg_temp
            AS $$
                SELECT EXISTS (
                    SELECT 1 FROM public.workspace w
                    JOIN public.principal p ON p.tenant_id = w.tenant_id
                    WHERE w.tenant_id = p_tenant AND w.workspace_id = p_workspace
                      AND w.lifecycle_state = 'active'
                      AND p.principal_id = p_principal AND p.status = 'active' AND p.kind = 'user'
                      AND EXISTS (
                          SELECT 1 FROM public.workspace_member m
                          WHERE m.tenant_id = p_tenant AND m.workspace_id = p_workspace
                            AND m.role IN ('owner', 'editor', 'commenter', 'viewer')
                            AND ((m.subject_type = 'principal' AND m.subject_id = p_principal)
                                OR (m.subject_type = 'group' AND EXISTS (
                                    SELECT 1 FROM public.group_membership g
                                    WHERE g.tenant_id = p_tenant AND g.group_id = m.subject_id
                                      AND g.principal_id = p_principal)))
                      )
                );
            $$;
            REVOKE ALL ON FUNCTION nix_is_direct_message_member(uuid, uuid, uuid) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_is_direct_message_member(uuid, uuid, uuid) TO nix_app;

            ALTER TABLE direct_conversation ENABLE ROW LEVEL SECURITY;
            ALTER TABLE direct_conversation FORCE ROW LEVEL SECURITY;
            CREATE POLICY direct_conversation_participant ON direct_conversation USING (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND NULLIF(current_setting('nix.principal_id', true), '')::uuid IN (first_principal, second_principal)
                AND public.nix_is_direct_message_member(tenant_id, workspace_id, first_principal)
                AND public.nix_is_direct_message_member(tenant_id, workspace_id, second_principal)
            );

            ALTER TABLE direct_message ENABLE ROW LEVEL SECURITY;
            ALTER TABLE direct_message FORCE ROW LEVEL SECURITY;
            CREATE POLICY direct_message_participant ON direct_message USING (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND EXISTS (SELECT 1 FROM direct_conversation c
                            WHERE c.tenant_id = direct_message.tenant_id AND c.id = conversation_id)
            ) WITH CHECK (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND author_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid
                AND EXISTS (SELECT 1 FROM direct_conversation c
                            WHERE c.tenant_id = direct_message.tenant_id AND c.id = conversation_id)
            );
            REVOKE ALL ON direct_conversation, direct_message FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT ON direct_conversation, direct_message TO nix_app;
            GRANT UPDATE (updated_at, first_read, second_read) ON direct_conversation TO nix_app;

            ALTER TABLE file_upload DROP CONSTRAINT "CK_file_upload_purpose";
            ALTER TABLE file_upload ADD CONSTRAINT "CK_file_upload_purpose"
                CHECK (purpose IN ('file', 'document_import', 'template_import', 'direct_message'));

            CREATE TABLE direct_attachment (
                tenant_id uuid NOT NULL,
                conversation_id uuid NOT NULL,
                upload_id uuid NOT NULL,
                actor_id uuid NOT NULL,
                message_id uuid,
                file_name text NOT NULL,
                byte_length bigint NOT NULL,
                media_type text,
                thumbnail boolean NOT NULL DEFAULT false,
                PRIMARY KEY (tenant_id, upload_id),
                FOREIGN KEY (tenant_id, conversation_id) REFERENCES direct_conversation(tenant_id, id) ON DELETE CASCADE,
                FOREIGN KEY (tenant_id, conversation_id, message_id)
                    REFERENCES direct_message(tenant_id, conversation_id, id) ON DELETE CASCADE,
                FOREIGN KEY (tenant_id, upload_id) REFERENCES file_upload(tenant_id, upload_id) ON DELETE CASCADE
            );
            CREATE INDEX ix_direct_attachment_message ON direct_attachment(tenant_id, conversation_id, message_id);

            ALTER TABLE direct_attachment ENABLE ROW LEVEL SECURITY;
            ALTER TABLE direct_attachment FORCE ROW LEVEL SECURITY;
            CREATE POLICY direct_attachment_participant ON direct_attachment USING (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND (actor_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid OR message_id IS NOT NULL)
                AND (EXISTS (SELECT 1 FROM direct_conversation c WHERE c.tenant_id = direct_attachment.tenant_id
                             AND c.id = conversation_id)
                     OR (message_id IS NULL AND actor_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid))
            ) WITH CHECK (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND actor_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid
                AND EXISTS (SELECT 1 FROM direct_conversation c WHERE c.tenant_id = direct_attachment.tenant_id
                            AND c.id = conversation_id)
            );
            REVOKE ALL ON direct_attachment FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT ON direct_attachment TO nix_app;
            GRANT UPDATE (message_id, media_type, thumbnail) ON direct_attachment TO nix_app;

            CREATE FUNCTION nix_queue_direct_message_notice() RETURNS trigger
            LANGUAGE plpgsql SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $$
            BEGIN
                -- Only an accepted message insert calls this trigger. Derive the other participant
                -- from the protected conversation even though the writer cannot queue a notice as them.
                INSERT INTO public.scheduled_trigger
                    (tenant_id, id, workspace_id, principal_id, kind, source, source_item_id,
                     rule_id, fire_at, dedupe_key, status, attempts, created_at, updated_at)
                SELECT c.tenant_id, gen_random_uuid(), c.workspace_id,
                       CASE WHEN c.first_principal = NEW.author_id THEN c.second_principal ELSE c.first_principal END,
                       'system', 'direct-message.posted', c.id, NEW.id, clock_timestamp(),
                       'direct-message:' || c.id::text || ':' || NEW.id::text,
                       'pending', 0, clock_timestamp(), clock_timestamp()
                FROM public.direct_conversation c
                WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.conversation_id
                  AND NEW.author_id IN (c.first_principal, c.second_principal)
                ON CONFLICT (tenant_id, principal_id, dedupe_key) DO NOTHING;
                RETURN NULL;
            END;
            $$;
            REVOKE ALL ON FUNCTION nix_queue_direct_message_notice() FROM PUBLIC;
            CREATE TRIGGER direct_message_notice AFTER INSERT ON direct_message
                FOR EACH ROW EXECUTE FUNCTION nix_queue_direct_message_notice();
            """);
        AbandonedObjectReapingSecuritySql.Apply(sql => migrationBuilder.Sql(sql), includeDirectMessages: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // The preceding schema has nowhere to keep private messages, their files or their notices.
        migrationBuilder.Sql("""
            DELETE FROM scheduled_trigger WHERE source = 'direct-message.posted';
            DELETE FROM notification WHERE dedupe_key LIKE 'direct-message:%';
            DROP TABLE direct_attachment;
            DELETE FROM file_upload WHERE purpose = 'direct_message';
            ALTER TABLE file_upload DROP CONSTRAINT "CK_file_upload_purpose";
            ALTER TABLE file_upload ADD CONSTRAINT "CK_file_upload_purpose"
                CHECK (purpose IN ('file', 'document_import', 'template_import'));
            DROP TABLE direct_message;
            DROP TABLE direct_conversation;
            DROP FUNCTION nix_queue_direct_message_notice();
            DROP FUNCTION nix_is_direct_message_member(uuid, uuid, uuid);
            """);
        AbandonedObjectReapingSecuritySql.Apply(sql => migrationBuilder.Sql(sql));
    }
}
