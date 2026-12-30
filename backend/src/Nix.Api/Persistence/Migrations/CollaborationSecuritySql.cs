namespace Nix.Persistence.Migrations;

/// <summary>Append-only item history and a private disposition per reader and subject.</summary>
internal static class CollaborationSecuritySql
{
    internal const string Create = """
        -- PostgreSQL runs AFTER INSERT statement triggers in name order. Bump the
        -- per-note revision first. Its upsert holds the same row until commit, so
        -- the limit function counts all previously accepted replies after waiting.
        ALTER TRIGGER note_comment_bounded ON note_comment RENAME TO note_comment_revision_limit;

        CREATE TABLE collaboration_event (
            tenant_id uuid NOT NULL,
            workspace_id uuid NOT NULL,
            item_id uuid NOT NULL,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            seq bigint GENERATED ALWAYS AS IDENTITY,
            actor_id uuid NOT NULL,
            kind text NOT NULL CHECK (kind IN ('assign','task','decision','acknowledge','unacknowledge',
                'review','approve','changes','withdraw','comment','reply','resolve','reopen','edit','invite','publish','rollback','unpublish')),
            thread_id uuid REFERENCES note_comment(id) ON DELETE CASCADE,
            comment_id uuid REFERENCES note_comment(id) ON DELETE CASCADE,
            target_ids uuid[] NOT NULL DEFAULT '{}',
            task_id uuid,
            review_id uuid,
            version text,
            head_seq bigint,
            detail varchar(2000),
            due_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY (tenant_id, id),
            FOREIGN KEY (tenant_id, item_id) REFERENCES item(tenant_id, id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspace(tenant_id, workspace_id) ON DELETE CASCADE
        );
        CREATE INDEX collaboration_activity ON collaboration_event (tenant_id, workspace_id, seq DESC);
        CREATE INDEX collaboration_discussion ON collaboration_event (tenant_id, workspace_id, seq DESC) WHERE kind <> 'edit';
        CREATE INDEX collaboration_item ON collaboration_event (tenant_id, item_id, seq DESC);
        CREATE INDEX collaboration_thread ON collaboration_event (tenant_id, thread_id, kind, seq DESC) WHERE thread_id IS NOT NULL;
        CREATE INDEX collaboration_review ON collaboration_event (tenant_id, item_id, seq DESC) WHERE review_id IS NOT NULL;
        CREATE INDEX collaboration_task ON collaboration_event (tenant_id, task_id) WHERE task_id IS NOT NULL;
        ALTER TABLE collaboration_event ENABLE ROW LEVEL SECURITY;
        ALTER TABLE collaboration_event FORCE ROW LEVEL SECURITY;
        REVOKE ALL ON collaboration_event FROM PUBLIC, nix_app;
        GRANT SELECT, INSERT ON collaboration_event TO nix_app;
        CREATE POLICY collaboration_event_tenant ON collaboration_event
            USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND actor_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid);

        CREATE TABLE collaboration_state (
            tenant_id uuid NOT NULL,
            principal_id uuid NOT NULL,
            item_id uuid NOT NULL,
            subject_id uuid NOT NULL,
            following boolean NOT NULL DEFAULT false,
            seen_through bigint NOT NULL DEFAULT 0,
            done boolean NOT NULL DEFAULT false,
            snoozed_until timestamptz,
            PRIMARY KEY (tenant_id, principal_id, item_id, subject_id),
            FOREIGN KEY (tenant_id, principal_id) REFERENCES principal(tenant_id, principal_id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id, item_id) REFERENCES item(tenant_id, id) ON DELETE CASCADE
        );
        ALTER TABLE collaboration_state ENABLE ROW LEVEL SECURITY;
        ALTER TABLE collaboration_state FORCE ROW LEVEL SECURITY;
        REVOKE ALL ON collaboration_state FROM PUBLIC, nix_app;
        GRANT SELECT, INSERT, UPDATE ON collaboration_state TO nix_app;
        CREATE POLICY collaboration_state_owner ON collaboration_state
            USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid);

        CREATE TABLE workspace_access_request (
            tenant_id uuid NOT NULL,
            workspace_id uuid NOT NULL,
            id uuid NOT NULL,
            principal_id uuid NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            decided_at timestamptz,
            decided_by uuid,
            decision text CHECK (decision IN ('declined','invited')),
            PRIMARY KEY (tenant_id, id),
            FOREIGN KEY (tenant_id, principal_id) REFERENCES principal(tenant_id, principal_id) ON DELETE CASCADE,
            FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspace(tenant_id, workspace_id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX workspace_access_pending ON workspace_access_request (tenant_id, workspace_id, principal_id)
            WHERE decision IS NULL;
        ALTER TABLE workspace_access_request ENABLE ROW LEVEL SECURITY;
        ALTER TABLE workspace_access_request FORCE ROW LEVEL SECURITY;
        REVOKE ALL ON workspace_access_request FROM PUBLIC, nix_app;
        GRANT SELECT, INSERT, UPDATE ON workspace_access_request TO nix_app;
        CREATE POLICY access_request_tenant ON workspace_access_request
            USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid);

        -- Keep the original text and mentions exclusively on the comment. A deleted thread
        -- takes its actions with it. Importing someone else's comments never pings anyone.
        CREATE FUNCTION nix_collaboration_comments() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $body$
        DECLARE
            actor uuid := NULLIF(current_setting('nix.principal_id', true), '')::uuid;
            action text;
        BEGIN
            IF actor IS NULL OR NEW.imported_author IS NOT NULL THEN RETURN NULL; END IF;
            IF TG_OP = 'INSERT' AND NEW.author_principal_id = actor THEN
                action := CASE WHEN NEW.id = NEW.thread_id THEN 'comment' ELSE 'reply' END;
            ELSIF TG_OP = 'UPDATE' AND (NEW.resolved_at IS NULL) <> (OLD.resolved_at IS NULL) THEN
                action := CASE WHEN NEW.resolved_at IS NULL THEN 'reopen' ELSE 'resolve' END;
            ELSE RETURN NULL;
            END IF;
            INSERT INTO collaboration_event (tenant_id, workspace_id, item_id, actor_id, kind, thread_id, comment_id, target_ids)
            SELECT NEW.tenant_id, i.workspace_id, i.id, actor, action, NEW.thread_id, NEW.id,
                CASE WHEN action IN ('resolve','reopen') THEN ARRAY[NEW.author_principal_id] ELSE '{}'::uuid[] END
              FROM item i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.item_id AND i.template_id IS NULL;
            RETURN NULL;
        END
        $body$;
        REVOKE ALL ON FUNCTION nix_collaboration_comments() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_collaboration_comments() TO nix_app;
        CREATE TRIGGER collaboration_comments AFTER INSERT OR UPDATE OF resolved_at ON note_comment
            FOR EACH ROW EXECUTE FUNCTION nix_collaboration_comments();

        -- The scheduler runs in the recipient's session. A later reassignment, lock
        -- or revocation can suppress delivery before a notification is written.
        CREATE FUNCTION nix_queue_collaboration_notice() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $body$
        BEGIN
            IF NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                OR NEW.actor_id IS DISTINCT FROM NULLIF(current_setting('nix.principal_id', true), '')::uuid THEN
                RETURN NULL;
            END IF;
            INSERT INTO public.scheduled_trigger
                (tenant_id, id, workspace_id, principal_id, kind, source, source_item_id, rule_id,
                 fire_at, dedupe_key, status, attempts, created_at, updated_at)
            SELECT NEW.tenant_id, gen_random_uuid(), NEW.workspace_id, p.principal_id,
                   'system', 'note.collaboration', NEW.item_id, NEW.id, NEW.created_at,
                   'collaboration:' || NEW.id::text || ':' || coalesce(NEW.thread_id::text,'review'),
                   'pending', 0, NEW.created_at, NEW.created_at
              FROM public.principal p WHERE p.tenant_id = NEW.tenant_id AND p.status = 'active'
               AND p.principal_id = ANY(NEW.target_ids) AND p.principal_id <> NEW.actor_id
            ON CONFLICT (tenant_id, principal_id, dedupe_key) DO NOTHING;
            RETURN NULL;
        END
        $body$;
        REVOKE ALL ON FUNCTION nix_queue_collaboration_notice() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_queue_collaboration_notice() TO nix_app;
        CREATE TRIGGER collaboration_notice AFTER INSERT ON collaboration_event FOR EACH ROW
            WHEN (NEW.kind IN ('assign','review','approve','changes','withdraw','invite') AND cardinality(NEW.target_ids) > 0)
            EXECUTE FUNCTION nix_queue_collaboration_notice();

        -- Record the live transition, never a queue attempt. Retries of a worker
        -- acknowledgement cannot create a second event for the same activation.
        CREATE FUNCTION nix_collaboration_publication() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $body$
        DECLARE
            actor uuid := NULLIF(current_setting('nix.principal_id', true), '')::uuid;
        BEGIN
            IF actor IS NULL THEN RETURN NULL; END IF;
            INSERT INTO collaboration_event (tenant_id, workspace_id, item_id, id, actor_id, kind, head_seq, created_at)
            SELECT s.tenant_id, s.workspace_id, s.root_item_id, NEW.id, actor, NEW.reason, page.content_seq, NEW.applied_at
              FROM site s
              JOIN item i ON i.tenant_id = s.tenant_id AND i.id = s.root_item_id AND i.workspace_id = s.workspace_id
              LEFT JOIN site_build_page page ON page.tenant_id = s.tenant_id
                AND page.build_id = NEW.build_id AND page.item_id = s.root_item_id
             WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.site_id AND i.type IN ('note', 'folder', 'spreadsheet', 'canvas')
            ON CONFLICT (tenant_id, id) DO NOTHING;
            RETURN NULL;
        END
        $body$;
        REVOKE ALL ON FUNCTION nix_collaboration_publication() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_collaboration_publication() TO nix_app;
        CREATE TRIGGER collaboration_publication AFTER UPDATE OF applied_at ON site_activation FOR EACH ROW
            WHEN (OLD.applied_at IS NULL AND NEW.applied_at IS NOT NULL AND NEW.reason IN ('publish','rollback','unpublish'))
            EXECUTE FUNCTION nix_collaboration_publication();

        -- Collab cannot read or write the activity table. The only input is the committed
        -- update batch in this tenant, never a supplied workspace, item or preview.
        CREATE FUNCTION nix_collaboration_edits() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $body$
        BEGIN
            INSERT INTO public.collaboration_event (tenant_id, workspace_id, item_id, actor_id, kind, head_seq)
            SELECT d.tenant_id, i.workspace_id, i.id, u.actor_id, 'edit', max(u.seq)
              FROM inserted_updates u
              JOIN public.content_doc d ON d.tenant_id = u.tenant_id AND d.doc_id = u.doc_id
              JOIN public.item i ON i.tenant_id = d.tenant_id AND i.id = d.item_id
             WHERE u.tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
               AND u.actor_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid
               AND i.template_id IS NULL AND i.lifecycle_state = 'active' AND i.type IN ('note', 'folder', 'spreadsheet', 'canvas')
             GROUP BY d.tenant_id, i.workspace_id, i.id, u.actor_id;
            RETURN NULL;
        END
        $body$;
        REVOKE ALL ON FUNCTION nix_collaboration_edits() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_collaboration_edits() TO nix_collab;
        CREATE TRIGGER collaboration_edits AFTER INSERT ON content_update
            REFERENCING NEW TABLE AS inserted_updates FOR EACH STATEMENT EXECUTE FUNCTION nix_collaboration_edits();
        """;
}
