using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// Removes what only the phone and desktop apps used: the workspace change feed, the one-time sign-in
/// handoff and the app challenge carried through local sign-in.
/// </summary>
/// <remarks>
/// <para>
/// Hand-written; the dropped objects were created by raw SQL and are not in the model, so the snapshot is
/// unchanged. Runs as the migrator, which holds <c>BYPASSRLS</c>.
/// </para>
/// <para>
/// Kept on purpose: <c>workspace_sync_item_revision</c> and <c>workspace_sync_pending</c>. Pet task
/// renames compare an item's metadata revision before and after they write, so the revision count stays,
/// bumped once per transaction by a smaller trigger on <c>item</c> alone. <c>native_replay_receipt</c>
/// stays too: record upserts and batches use it as their idempotency receipt.
/// </para>
/// <para>
/// Down restores the objects as the first native sync migrations created them, so the older migrations'
/// own Down steps still find what they drop. The feed starts empty, item revision counts restart, and the
/// handoff rows are not brought back: the feed was derived state and handoff codes lived for sixty seconds.
/// </para>
/// </remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261216110000_RemoveNativeSync")]
public sealed class RemoveNativeSync : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);

        // The feed: every trigger on a content or scope table, then the functions they ran.
        migrationBuilder.Sql("""
            DROP TRIGGER IF EXISTS native_sync_content_doc ON content_doc;
            DROP TRIGGER IF EXISTS native_sync_file_body ON file_body;
            DROP TRIGGER IF EXISTS native_sync_file_version ON file_version;
            DROP TRIGGER IF EXISTS native_sync_workspace ON workspace;
            DROP TRIGGER IF EXISTS native_sync_workspace_member ON workspace_member;
            DROP TRIGGER IF EXISTS native_sync_acl_entry ON acl_entry;
            DROP TRIGGER IF EXISTS native_sync_item_lock ON item_lock;
            DROP TRIGGER IF EXISTS native_sync_tenant_role ON tenant_role;
            DROP TRIGGER IF EXISTS native_sync_group_membership ON group_membership;
            DROP TRIGGER IF EXISTS native_sync_item ON item;
            DROP TRIGGER IF EXISTS native_sync_flush ON workspace_sync_pending;
            DROP FUNCTION IF EXISTS native_sync_lock_changed();
            DROP FUNCTION IF EXISTS native_sync_tenant_changed();
            DROP FUNCTION IF EXISTS native_sync_row_changed();
            DROP FUNCTION IF EXISTS native_sync_flush();
            DROP FUNCTION IF EXISTS native_sync_mark(uuid, uuid, uuid, boolean);
            DROP INDEX IF EXISTS item_native_snapshot;
            DROP TABLE IF EXISTS workspace_sync_change, workspace_sync_revision;
            """);

        // The item revision, as it was but without the feed: staged by one trigger on item, counted once
        // per transaction and workspace when the transaction commits (or when a reader asks for it).
        migrationBuilder.Sql("""
            CREATE FUNCTION item_revision_stage() RETURNS trigger
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            BEGIN
                IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) - ARRAY['last_modified_at', 'last_modified_by'])
                        IS NOT DISTINCT FROM (to_jsonb(NEW) - ARRAY['last_modified_at', 'last_modified_by']) THEN
                    RETURN NEW;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM public.workspace AS stored_workspace
                    WHERE stored_workspace.tenant_id = NEW.tenant_id AND stored_workspace.workspace_id = NEW.workspace_id) THEN
                    RETURN NEW;
                END IF;
                -- One sentinel row per workspace and transaction queues the commit-time count.
                INSERT INTO public.workspace_sync_pending(tenant_id, workspace_id, transaction_id, item_id, publish, metadata_revision)
                    VALUES (NEW.tenant_id, NEW.workspace_id, txid_current(), '00000000-0000-0000-0000-000000000000'::uuid, true, false)
                    ON CONFLICT (tenant_id, workspace_id, transaction_id, item_id) DO NOTHING;
                INSERT INTO public.workspace_sync_pending(tenant_id, workspace_id, transaction_id, item_id, publish, metadata_revision)
                    VALUES (NEW.tenant_id, NEW.workspace_id, txid_current(), NEW.id, true, true)
                    ON CONFLICT (tenant_id, workspace_id, transaction_id, item_id) DO NOTHING;
                RETURN NEW;
            END;
            $$;
            REVOKE ALL ON FUNCTION item_revision_stage() FROM PUBLIC, nix_app, nix_collab;

            CREATE FUNCTION item_revision_flush() RETURNS trigger
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            DECLARE candidate record;
            BEGIN
                FOR candidate IN SELECT DISTINCT tenant_id, workspace_id FROM public.workspace_sync_pending
                                 WHERE transaction_id = txid_current() ORDER BY tenant_id, workspace_id LOOP
                    -- One counter writer per workspace at a time, in a fixed order, so two commits cannot deadlock.
                    PERFORM pg_advisory_xact_lock(197075, hashtext(candidate.workspace_id::text));
                    INSERT INTO public.workspace_sync_item_revision(tenant_id, workspace_id, item_id, seq)
                        SELECT tenant_id, workspace_id, item_id, 1 FROM public.workspace_sync_pending
                        WHERE tenant_id = candidate.tenant_id AND workspace_id = candidate.workspace_id
                          AND transaction_id = txid_current() AND metadata_revision
                        ORDER BY item_id
                        ON CONFLICT (tenant_id, workspace_id, item_id) DO UPDATE
                        SET seq = public.workspace_sync_item_revision.seq + 1;
                END LOOP;
                DELETE FROM public.workspace_sync_pending WHERE transaction_id = txid_current();
                RETURN NEW;
            END;
            $$;
            REVOKE ALL ON FUNCTION item_revision_flush() FROM PUBLIC, nix_app, nix_collab;

            CREATE CONSTRAINT TRIGGER item_revision_flush AFTER INSERT ON workspace_sync_pending
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                WHEN (NEW.item_id = '00000000-0000-0000-0000-000000000000'::uuid) EXECUTE FUNCTION item_revision_flush();
            CREATE TRIGGER item_revision_stage AFTER INSERT OR UPDATE ON item
                FOR EACH ROW EXECUTE FUNCTION item_revision_stage();
            """);

        // The sign-in handoff. Resetting an account no longer has handoff codes to clear.
        migrationBuilder.Sql("""
            DROP FUNCTION IF EXISTS nix_create_native_handoff(text, uuid, text, text, timestamptz);
            DROP FUNCTION IF EXISTS nix_consume_native_handoff(text);
            DROP TABLE IF EXISTS native_login_handoff;

            CREATE OR REPLACE FUNCTION nix_local_apply_reset(p_link uuid, p_password_hash text, p_keep_passkey uuid)
            RETURNS boolean
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            DECLARE
                v_principal uuid;
                v_tenant uuid;
            BEGIN
                IF (p_password_hash IS NULL) = (p_keep_passkey IS NULL) THEN RETURN false; END IF;
                SELECT l.principal_id, l.tenant_id INTO v_principal, v_tenant
                  FROM local_account_link l
                 WHERE l.id = p_link AND l.purpose = 'reset' AND l.used_at > now() - interval '1 minute'
                   FOR UPDATE;
                IF NOT FOUND THEN RETURN false; END IF;
                IF p_keep_passkey IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM local_passkey k WHERE k.id = p_keep_passkey AND k.principal_id = v_principal) THEN
                    RETURN false;
                END IF;

                UPDATE local_account
                   SET password_hash = p_password_hash, password_changed_at = now(),
                       failed_count = 0, failed_window_started_at = NULL, paused_until = NULL
                 WHERE principal_id = v_principal;
                IF NOT FOUND THEN RETURN false; END IF;
                DELETE FROM local_passkey k WHERE k.principal_id = v_principal AND k.id IS DISTINCT FROM p_keep_passkey;
                DELETE FROM local_totp t WHERE t.principal_id = v_principal;
                DELETE FROM local_second_step s WHERE s.principal_id = v_principal;
                DELETE FROM oauth_authorization_code c WHERE c.principal_id = v_principal;
                UPDATE personal_access_token t SET revoked_at = now()
                 WHERE t.tenant_id = v_tenant AND t.principal_id = v_principal AND t.revoked_at IS NULL;
                UPDATE browser_session s SET revoked_at = greatest(now(), s.created_at)
                 WHERE s.principal_id = v_principal AND s.revoked_at IS NULL AND s.expires_at > now();
                DELETE FROM local_account_link l WHERE l.id = p_link;
                RETURN true;
            END $$;
            """);

        // The app challenge a sign-in step carried, and the three functions that moved it.
        migrationBuilder.Sql("""
            DROP FUNCTION nix_local_create_challenge(uuid, text, uuid, text, text, text, timestamptz);
            DROP FUNCTION nix_local_get_challenge(uuid, text);
            DROP FUNCTION nix_local_take_challenge(uuid, text);
            ALTER TABLE local_second_step DROP COLUMN native;

            CREATE FUNCTION nix_local_create_challenge(
                p_id uuid, p_kind text, p_principal uuid, p_state text, p_return_to text, p_expires_at timestamptz)
            RETURNS boolean
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            BEGIN
                DELETE FROM local_second_step s WHERE s.expires_at <= now();
                IF (SELECT count(*) FROM local_second_step s WHERE s.kind = p_kind) >= 1024 THEN RETURN false; END IF;
                IF p_principal IS NULL THEN
                    INSERT INTO local_second_step (id, kind, state, return_to, expires_at)
                    VALUES (p_id, p_kind, p_state, p_return_to, p_expires_at);
                ELSE
                    INSERT INTO local_second_step (id, kind, principal_id, tenant_id, state, return_to, expires_at)
                    SELECT p_id, p_kind, p.principal_id, p.tenant_id, p_state, p_return_to, p_expires_at
                      FROM principal p WHERE p.principal_id = p_principal;
                    IF NOT FOUND THEN RETURN false; END IF;
                END IF;
                RETURN true;
            END $$;

            CREATE FUNCTION nix_local_get_challenge(p_id uuid, p_kind text)
            RETURNS TABLE (id uuid, kind text, principal_id uuid, tenant_id uuid, state text,
                           return_to text, attempts integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
                SELECT s.id, s.kind, s.principal_id, s.tenant_id, s.state, s.return_to, s.attempts
                  FROM local_second_step s
                 WHERE s.id = p_id AND s.kind = p_kind AND s.expires_at > now() AND s.attempts < 5
            $$;

            CREATE FUNCTION nix_local_take_challenge(p_id uuid, p_kind text)
            RETURNS TABLE (id uuid, kind text, principal_id uuid, tenant_id uuid, state text,
                           return_to text, attempts integer)
            LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
                WITH taken AS (
                    DELETE FROM local_second_step s
                     WHERE s.id = p_id AND s.kind = p_kind AND s.expires_at > now() AND s.attempts < 5
                    RETURNING s.id, s.kind, s.principal_id, s.tenant_id, s.state, s.return_to, s.attempts
                )
                SELECT t.id, t.kind, t.principal_id, t.tenant_id, t.state, t.return_to, t.attempts FROM taken t
            $$;

            REVOKE ALL ON FUNCTION nix_local_create_challenge(uuid, text, uuid, text, text, timestamptz),
                nix_local_get_challenge(uuid, text), nix_local_take_challenge(uuid, text) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_local_create_challenge(uuid, text, uuid, text, text, timestamptz),
                nix_local_get_challenge(uuid, text), nix_local_take_challenge(uuid, text) TO nix_app;
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);

        migrationBuilder.Sql("""
            DROP TRIGGER IF EXISTS item_revision_stage ON item;
            DROP TRIGGER IF EXISTS item_revision_flush ON workspace_sync_pending;
            DROP FUNCTION IF EXISTS item_revision_stage();
            DROP FUNCTION IF EXISTS item_revision_flush();
            DROP TABLE IF EXISTS workspace_sync_pending, workspace_sync_item_revision;
            """);
        NativeWorkspaceSyncSecuritySql.Apply(sql => migrationBuilder.Sql(sql));
        NativeHandoffSecuritySql.Apply(sql => migrationBuilder.Sql(sql));

        migrationBuilder.Sql("""
            DROP FUNCTION nix_local_create_challenge(uuid, text, uuid, text, text, timestamptz);
            DROP FUNCTION nix_local_get_challenge(uuid, text);
            DROP FUNCTION nix_local_take_challenge(uuid, text);
            ALTER TABLE local_second_step ADD COLUMN native text;

            CREATE FUNCTION nix_local_create_challenge(
                p_id uuid, p_kind text, p_principal uuid, p_state text, p_return_to text, p_native text,
                p_expires_at timestamptz)
            RETURNS boolean
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            BEGIN
                DELETE FROM local_second_step s WHERE s.expires_at <= now();
                IF (SELECT count(*) FROM local_second_step s WHERE s.kind = p_kind) >= 1024 THEN RETURN false; END IF;
                IF p_principal IS NULL THEN
                    INSERT INTO local_second_step (id, kind, state, return_to, native, expires_at)
                    VALUES (p_id, p_kind, p_state, p_return_to, p_native, p_expires_at);
                ELSE
                    INSERT INTO local_second_step (id, kind, principal_id, tenant_id, state, return_to, native, expires_at)
                    SELECT p_id, p_kind, p.principal_id, p.tenant_id, p_state, p_return_to, p_native, p_expires_at
                      FROM principal p WHERE p.principal_id = p_principal;
                    IF NOT FOUND THEN RETURN false; END IF;
                END IF;
                RETURN true;
            END $$;

            CREATE FUNCTION nix_local_get_challenge(p_id uuid, p_kind text)
            RETURNS TABLE (id uuid, kind text, principal_id uuid, tenant_id uuid, state text,
                           return_to text, native text, attempts integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
                SELECT s.id, s.kind, s.principal_id, s.tenant_id, s.state, s.return_to, s.native, s.attempts
                  FROM local_second_step s
                 WHERE s.id = p_id AND s.kind = p_kind AND s.expires_at > now() AND s.attempts < 5
            $$;

            CREATE FUNCTION nix_local_take_challenge(p_id uuid, p_kind text)
            RETURNS TABLE (id uuid, kind text, principal_id uuid, tenant_id uuid, state text,
                           return_to text, native text, attempts integer)
            LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
                WITH taken AS (
                    DELETE FROM local_second_step s
                     WHERE s.id = p_id AND s.kind = p_kind AND s.expires_at > now() AND s.attempts < 5
                    RETURNING s.id, s.kind, s.principal_id, s.tenant_id, s.state, s.return_to, s.native, s.attempts
                )
                SELECT t.id, t.kind, t.principal_id, t.tenant_id, t.state, t.return_to, t.native, t.attempts FROM taken t
            $$;

            REVOKE ALL ON FUNCTION nix_local_create_challenge(uuid, text, uuid, text, text, text, timestamptz),
                nix_local_get_challenge(uuid, text), nix_local_take_challenge(uuid, text) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_local_create_challenge(uuid, text, uuid, text, text, text, timestamptz),
                nix_local_get_challenge(uuid, text), nix_local_take_challenge(uuid, text) TO nix_app;

            DROP FUNCTION nix_local_apply_reset(uuid, text, uuid);
            """);
        LocalResetSecuritySql.Apply(sql => migrationBuilder.Sql(sql));
    }
}
