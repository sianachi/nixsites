using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// Four more automation triggers: <c>item_created</c>, <c>comment_added</c>, <c>file_uploaded</c> and
/// <c>message_received</c>. Widens the rule's trigger-type check, adds the index their feeds probe, and adds
/// the row triggers that enqueue them the way <c>item_automation_property_changed</c> does.
/// </summary>
/// <remarks>
/// Hand-written. One helper, <c>nix_enqueue_automation_event</c>, holds the shared rules: the same
/// <c>nix.automation_depth</c> causation bound (a rule's own <c>create_item</c> can chain two deep, then is
/// recorded as suppressed), the same per-owner ceiling, bulk budget and one-trigger-per-minute coalescing, all
/// under the existing <c>automation.property</c> source and key shape. The feeds enqueue only for rules whose
/// scope covers the event; the executor still re-checks lock, scope, workspace and what the owner can read.
/// A message fires only the rules of the people it names (never its poster), keyed on the thread root.
/// </remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261129100000_AutomationEventTriggers")]
public sealed class AutomationEventTriggers : Migration
{
    private const string EventTypes = "'item_created', 'comment_added', 'file_uploaded', 'message_received'";

    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql($"""
            ALTER TABLE automation_rule
                DROP CONSTRAINT automation_rule_bounded,
                ADD CONSTRAINT automation_rule_bounded CHECK (
                    trigger_type IN ('schedule', 'date_arrives', 'property_changed', {EventTypes})
                    AND char_length(name) BETWEEN 1 AND 200 AND (trigger_type = 'property_changed') = (watch_key IS NOT NULL)
                    AND jsonb_typeof(actions) = 'array' AND jsonb_typeof(conditions) = 'array'
                    AND octet_length(trigger::text) <= 4096 AND octet_length(actions::text) <= 16384
                    AND octet_length(conditions::text) <= 8192 AND consecutive_failures >= 0);

            CREATE INDEX ix_automation_rule_event_watch ON automation_rule (tenant_id, workspace_id)
                WHERE enabled AND trigger_type IN ({EventTypes});
            """);

        migrationBuilder.Sql("""
            CREATE OR REPLACE FUNCTION nix_enqueue_automation_event(
                p_type text, p_tenant_id uuid, p_workspace_id uuid, p_item_id uuid, p_scope_from uuid, p_recipients uuid[], p_actor uuid)
            RETURNS void
            LANGUAGE plpgsql
            VOLATILE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
            DECLARE
                v_setting text := current_setting('nix.automation_depth', true);
                v_depth integer := 0;
                v_now timestamptz := clock_timestamp();
                v_minute text := to_char(v_now AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI');
                v_fire_at timestamptz := date_trunc('minute', v_now) + interval '1 minute';
                v_budget_setting text := current_setting('nix.automation_enqueued', true);
                v_enqueued integer := 0;
                v_rows integer;
                v_noted uuid[];
            BEGIN
                IF v_setting IS NOT NULL AND v_setting <> '' AND pg_input_is_valid(v_setting, 'smallint') THEN
                    v_depth := GREATEST(v_setting::smallint, 0);
                END IF;

                IF v_budget_setting IS NOT NULL AND v_budget_setting <> '' AND pg_input_is_valid(v_budget_setting, 'integer') THEN
                    v_enqueued := GREATEST(v_budget_setting::integer, 0);
                END IF;

                -- Past the depth bound: recorded as suppressed, without the item's id, and not at all under a lock.
                IF v_depth > 1 THEN
                    IF EXISTS (
                        SELECT 1
                          FROM public.item_closure covering
                          JOIN public.item_lock held
                            ON held.tenant_id = covering.tenant_id AND held.item_id = covering.ancestor_id
                         WHERE covering.tenant_id = p_tenant_id AND covering.descendant_id = p_item_id) THEN
                        RETURN;
                    END IF;

                    WITH noted AS (
                    INSERT INTO public.automation_run
                        (tenant_id, id, rule_id, owner_principal_id, workspace_id, item_id, trigger_key,
                         origin, depth, status, detail, created_at)
                    SELECT p_tenant_id, gen_random_uuid(), matched.id, matched.owner_principal_id, matched.workspace_id, NULL,
                           'auto:' || matched.id::text || ':p' || v_depth::text || ':' || p_item_id::text || ':' || v_minute,
                           'property', v_depth, 'suppressed', '{"reason":"chain_depth"}'::jsonb, v_now
                      FROM (
                          SELECT ranked.id, ranked.owner_principal_id, ranked.workspace_id
                            FROM (
                                SELECT r.id, r.owner_principal_id, r.workspace_id,
                                       row_number() OVER (PARTITION BY r.owner_principal_id ORDER BY r.id) AS owner_rank
                                  FROM public.automation_rule r
                                 WHERE r.tenant_id = p_tenant_id AND r.workspace_id = p_workspace_id
                                   AND r.enabled AND r.trigger_type = p_type
                                   AND (p_recipients IS NULL OR r.owner_principal_id = ANY (p_recipients))
                                   AND r.owner_principal_id IS DISTINCT FROM p_actor
                                   AND (r.scope_item_id IS NULL OR EXISTS (
                                        SELECT 1 FROM public.item_closure edge
                                         WHERE edge.tenant_id = p_tenant_id AND edge.ancestor_id = r.scope_item_id
                                           AND edge.descendant_id = p_scope_from))
                            ) ranked
                           WHERE ranked.owner_rank <= 50
                      ) matched
                    ON CONFLICT (tenant_id, rule_id, trigger_key) DO NOTHING
                    RETURNING rule_id)
                    SELECT array_agg(noted.rule_id) INTO v_noted FROM noted;
                    PERFORM public.nix_trim_noted_automation_runs(p_tenant_id, v_noted);
                    RETURN;
                END IF;

                -- One bulk write enqueues at most 1000 triggers (property and event feeds share the count).
                -- The event feeds keep their own marker and note every event rule once, so neither they nor the
                -- property feed swallow each other's rules.
                IF v_enqueued >= 1000 THEN
                    IF current_setting('nix.automation_bulk_noted', true) = 'event:' || p_workspace_id::text THEN
                        RETURN;
                    END IF;

                    PERFORM set_config('nix.automation_bulk_noted', 'event:' || p_workspace_id::text, true);
                    WITH noted AS (
                    INSERT INTO public.automation_run
                        (tenant_id, id, rule_id, owner_principal_id, workspace_id, item_id, trigger_key,
                         origin, depth, status, detail, created_at)
                    SELECT p_tenant_id, gen_random_uuid(), r.id, r.owner_principal_id, r.workspace_id, NULL,
                           'auto:' || r.id::text || ':bulk:' || txid_current()::text,
                           'property', v_depth, 'throttled', '{"reason":"bulk_write"}'::jsonb, v_now
                      FROM public.automation_rule r
                     WHERE r.tenant_id = p_tenant_id AND r.workspace_id = p_workspace_id
                       AND r.enabled AND r.trigger_type IN ('item_created', 'comment_added', 'file_uploaded', 'message_received')
                    ON CONFLICT (tenant_id, rule_id, trigger_key) DO NOTHING
                    RETURNING rule_id)
                    SELECT array_agg(noted.rule_id) INTO v_noted FROM noted;
                    PERFORM public.nix_trim_noted_automation_runs(p_tenant_id, v_noted);
                    RETURN;
                END IF;

                INSERT INTO public.scheduled_trigger
                    (tenant_id, id, workspace_id, principal_id, kind, source, source_item_id, rule_id,
                     fire_at, dedupe_key, status, attempts, created_at, updated_at)
                SELECT p_tenant_id, gen_random_uuid(), matched.workspace_id, matched.owner_principal_id,
                       'automation', 'automation.property', p_item_id, matched.id, v_fire_at,
                       'auto:' || matched.id::text || ':p' || v_depth::text || ':' || p_item_id::text || ':' || v_minute,
                       'pending', 0, v_now, v_now
                  FROM (
                      SELECT ranked.id, ranked.owner_principal_id, ranked.workspace_id
                        FROM (
                            SELECT r.id, r.owner_principal_id, r.workspace_id,
                                   row_number() OVER (PARTITION BY r.owner_principal_id ORDER BY r.id) AS owner_rank
                              FROM public.automation_rule r
                             WHERE r.tenant_id = p_tenant_id AND r.workspace_id = p_workspace_id
                               AND r.enabled AND r.trigger_type = p_type
                               AND (p_recipients IS NULL OR r.owner_principal_id = ANY (p_recipients))
                               AND r.owner_principal_id IS DISTINCT FROM p_actor
                               AND (r.scope_item_id IS NULL OR EXISTS (
                                    SELECT 1 FROM public.item_closure edge
                                     WHERE edge.tenant_id = p_tenant_id AND edge.ancestor_id = r.scope_item_id
                                       AND edge.descendant_id = p_scope_from))
                        ) ranked
                       WHERE ranked.owner_rank <= 50
                  ) matched
                ON CONFLICT (tenant_id, principal_id, dedupe_key) DO NOTHING;
                GET DIAGNOSTICS v_rows = ROW_COUNT;
                IF v_rows > 0 THEN
                    PERFORM set_config('nix.automation_enqueued', (v_enqueued + v_rows)::text, true);
                END IF;
            END
            $function$;

            REVOKE ALL ON FUNCTION nix_enqueue_automation_event(text, uuid, uuid, uuid, uuid, uuid[], uuid) FROM PUBLIC;

            -- A new item: scope is read from the parent, whose closure rows already exist.
            CREATE OR REPLACE FUNCTION nix_automation_item_created()
            RETURNS trigger
            LANGUAGE plpgsql
            VOLATILE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
            BEGIN
                PERFORM public.nix_enqueue_automation_event(
                    'item_created', NEW.tenant_id, NEW.workspace_id, NEW.id, NEW.parent_id, NULL, NULL);
                RETURN NULL;
            END
            $function$;

            REVOKE ALL ON FUNCTION nix_automation_item_created() FROM PUBLIC;

            DROP TRIGGER IF EXISTS item_automation_created ON item;
            CREATE TRIGGER item_automation_created
                AFTER INSERT ON item
                FOR EACH ROW
                WHEN (NEW.template_id IS NULL AND NEW.lifecycle_state = 'active' AND NEW.type <> 'message')
                EXECUTE FUNCTION nix_automation_item_created();

            -- A message: only the people it names, except its poster, and the thread root is the triggering item.
            CREATE OR REPLACE FUNCTION nix_automation_message_received()
            RETURNS trigger
            LANGUAGE plpgsql
            VOLATILE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
            DECLARE
                v_to jsonb;
                v_people uuid[];
                v_root uuid;
            BEGIN
                BEGIN
                    v_to := (NEW.properties ->> '$message')::jsonb -> 'to';
                EXCEPTION WHEN others THEN
                    RETURN NULL;
                END;
                IF jsonb_typeof(v_to) IS DISTINCT FROM 'array' THEN
                    RETURN NULL;
                END IF;

                SELECT array_agg(DISTINCT (entry ->> 'id')::uuid) INTO v_people
                  FROM jsonb_array_elements(v_to) AS entry
                 WHERE jsonb_typeof(entry) = 'object' AND entry ->> 'kind' = 'person'
                   AND entry ->> 'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   AND (entry ->> 'id')::uuid <> NEW.created_by;
                IF v_people IS NULL THEN
                    RETURN NULL;
                END IF;

                SELECT up.ancestor_id INTO v_root
                  FROM public.item_closure up
                  JOIN public.item above ON above.tenant_id = up.tenant_id AND above.id = up.ancestor_id
                 WHERE up.tenant_id = NEW.tenant_id AND up.descendant_id = NEW.parent_id AND above.type = 'message'
                 ORDER BY up.depth DESC
                 LIMIT 1;

                PERFORM public.nix_enqueue_automation_event(
                    'message_received', NEW.tenant_id, NEW.workspace_id, COALESCE(v_root, NEW.id), NEW.parent_id, v_people, NULL);
                RETURN NULL;
            END
            $function$;

            REVOKE ALL ON FUNCTION nix_automation_message_received() FROM PUBLIC;

            DROP TRIGGER IF EXISTS item_automation_message_received ON item;
            CREATE TRIGGER item_automation_message_received
                AFTER INSERT ON item
                FOR EACH ROW
                WHEN (NEW.type = 'message' AND NEW.template_id IS NULL AND NEW.lifecycle_state = 'active')
                EXECUTE FUNCTION nix_automation_message_received();

            -- A comment (or reply) on a note; imported comments are history, not news.
            CREATE OR REPLACE FUNCTION nix_automation_comment_added()
            RETURNS trigger
            LANGUAGE plpgsql
            VOLATILE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
            DECLARE
                v_workspace uuid;
            BEGIN
                SELECT n.workspace_id INTO v_workspace
                  FROM public.item n
                 WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.item_id
                   AND n.template_id IS NULL AND n.lifecycle_state = 'active';
                IF v_workspace IS NOT NULL THEN
                    PERFORM public.nix_enqueue_automation_event(
                        'comment_added', NEW.tenant_id, v_workspace, NEW.item_id, NEW.item_id, NULL, NEW.author_principal_id);
                END IF;
                RETURN NULL;
            END
            $function$;

            REVOKE ALL ON FUNCTION nix_automation_comment_added() FROM PUBLIC;

            DROP TRIGGER IF EXISTS note_comment_automation_added ON note_comment;
            CREATE TRIGGER note_comment_automation_added
                AFTER INSERT ON note_comment
                FOR EACH ROW
                WHEN (NEW.deleted_at IS NULL AND NEW.imported_author IS NULL)
                EXECUTE FUNCTION nix_automation_comment_added();

            -- A file or a new version of one: the triggering item is the item the file is attached to (its parent);
            -- a file with no parent is its own triggering item.
            CREATE OR REPLACE FUNCTION nix_automation_file_uploaded()
            RETURNS trigger
            LANGUAGE plpgsql
            VOLATILE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
            DECLARE
                v_found boolean;
                v_parent uuid;
            BEGIN
                SELECT true, f.parent_id INTO v_found, v_parent
                  FROM public.item f
                 WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.item_id
                   AND f.template_id IS NULL AND f.lifecycle_state = 'active';
                IF v_found THEN
                    PERFORM public.nix_enqueue_automation_event(
                        'file_uploaded', NEW.tenant_id, NEW.workspace_id,
                        COALESCE(v_parent, NEW.item_id), COALESCE(v_parent, NEW.item_id), NULL, NULL);
                END IF;
                RETURN NULL;
            END
            $function$;

            REVOKE ALL ON FUNCTION nix_automation_file_uploaded() FROM PUBLIC;

            DROP TRIGGER IF EXISTS file_version_automation_uploaded ON file_version;
            CREATE TRIGGER file_version_automation_uploaded
                AFTER INSERT ON file_version
                FOR EACH ROW
                EXECUTE FUNCTION nix_automation_file_uploaded();
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql($"""
            DROP TRIGGER IF EXISTS file_version_automation_uploaded ON file_version;
            DROP TRIGGER IF EXISTS note_comment_automation_added ON note_comment;
            DROP TRIGGER IF EXISTS item_automation_message_received ON item;
            DROP TRIGGER IF EXISTS item_automation_created ON item;
            DROP FUNCTION IF EXISTS nix_automation_file_uploaded();
            DROP FUNCTION IF EXISTS nix_automation_comment_added();
            DROP FUNCTION IF EXISTS nix_automation_message_received();
            DROP FUNCTION IF EXISTS nix_automation_item_created();
            DROP FUNCTION IF EXISTS nix_enqueue_automation_event(text, uuid, uuid, uuid, uuid, uuid[], uuid);
            DELETE FROM scheduled_trigger
             WHERE source = 'automation.property'
               AND rule_id IN (SELECT id FROM automation_rule WHERE trigger_type IN ({EventTypes}));
            DELETE FROM automation_rule WHERE trigger_type IN ({EventTypes});
            DROP INDEX IF EXISTS ix_automation_rule_event_watch;
            ALTER TABLE automation_rule
                DROP CONSTRAINT automation_rule_bounded,
                ADD CONSTRAINT automation_rule_bounded CHECK (
                    trigger_type IN ('schedule', 'date_arrives', 'property_changed')
                    AND char_length(name) BETWEEN 1 AND 200 AND (trigger_type = 'property_changed') = (watch_key IS NOT NULL)
                    AND jsonb_typeof(actions) = 'array' AND jsonb_typeof(conditions) = 'array'
                    AND octet_length(trigger::text) <= 4096 AND octet_length(actions::text) <= 16384
                    AND octet_length(conditions::text) <= 8192 AND consecutive_failures >= 0);
            """);
    }
}
