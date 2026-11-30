namespace Nix.Persistence.Migrations;

/// <summary>
/// Secret-URL calendar feeds. Only the SHA-256 of the URL secret is stored, and the table is reachable
/// only through exact functions: the anonymous feed read resolves a secret to the person who made it,
/// and the owner's create, state and revoke take the owner from the caller's session.
/// </summary>
public static class CalendarFeedSecuritySql
{
    /// <summary>Creates the capability-only table and its functions.</summary>
    public static void Apply(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            CREATE TABLE calendar_feed (
                id uuid PRIMARY KEY,
                secret_hash text NOT NULL UNIQUE CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
                tenant_id uuid NOT NULL,
                principal_id uuid NOT NULL,
                workspace_id uuid NOT NULL,
                created_at timestamptz NOT NULL,
                revoked_at timestamptz
            );
            -- One live feed per person per workspace.
            CREATE UNIQUE INDEX "IX_calendar_feed_live" ON calendar_feed(principal_id, workspace_id) WHERE revoked_at IS NULL;
            ALTER TABLE calendar_feed ENABLE ROW LEVEL SECURITY;
            ALTER TABLE calendar_feed FORCE ROW LEVEL SECURITY;
            REVOKE ALL ON calendar_feed FROM PUBLIC, nix_app;

            -- Replaces the person's live feed for the workspace; revoked rows are kept only briefly.
            CREATE FUNCTION nix_create_calendar_feed(p_secret_hash text, p_tenant_id uuid, p_principal_id uuid, p_workspace_id uuid)
            RETURNS boolean
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            BEGIN
                IF p_secret_hash !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
                PERFORM pg_advisory_xact_lock(197074, 4);
                DELETE FROM calendar_feed WHERE revoked_at < now() - interval '1 day';
                UPDATE calendar_feed SET revoked_at = now()
                    WHERE principal_id = p_principal_id AND workspace_id = p_workspace_id AND revoked_at IS NULL;
                INSERT INTO calendar_feed(id, secret_hash, tenant_id, principal_id, workspace_id, created_at)
                    VALUES (gen_random_uuid(), p_secret_hash, p_tenant_id, p_principal_id, p_workspace_id, now());
                RETURN true;
            END $$;

            CREATE FUNCTION nix_revoke_calendar_feed(p_tenant_id uuid, p_principal_id uuid, p_workspace_id uuid)
            RETURNS boolean
            LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
                WITH done AS (
                    UPDATE calendar_feed SET revoked_at = now()
                    WHERE tenant_id = p_tenant_id AND principal_id = p_principal_id AND workspace_id = p_workspace_id AND revoked_at IS NULL
                    RETURNING 1)
                SELECT EXISTS (SELECT 1 FROM done)
            $$;

            CREATE FUNCTION nix_calendar_feed_created_at(p_tenant_id uuid, p_principal_id uuid, p_workspace_id uuid)
            RETURNS timestamptz
            LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, public, pg_temp AS $$
                SELECT created_at FROM calendar_feed
                WHERE tenant_id = p_tenant_id AND principal_id = p_principal_id AND workspace_id = p_workspace_id AND revoked_at IS NULL
            $$;

            -- The anonymous read: a live secret names its owner and workspace; nothing else is returned.
            CREATE FUNCTION nix_resolve_calendar_feed(p_secret_hash text)
            RETURNS TABLE (tenant_id uuid, principal_id uuid, workspace_id uuid)
            LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, public, pg_temp AS $$
                SELECT f.tenant_id, f.principal_id, f.workspace_id FROM calendar_feed f
                WHERE f.secret_hash = p_secret_hash AND f.revoked_at IS NULL
            $$;

            REVOKE ALL ON FUNCTION nix_create_calendar_feed(text, uuid, uuid, uuid), nix_revoke_calendar_feed(uuid, uuid, uuid),
                nix_calendar_feed_created_at(uuid, uuid, uuid), nix_resolve_calendar_feed(text) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_create_calendar_feed(text, uuid, uuid, uuid), nix_revoke_calendar_feed(uuid, uuid, uuid),
                nix_calendar_feed_created_at(uuid, uuid, uuid), nix_resolve_calendar_feed(text) TO nix_app;
            """);
    }

    /// <summary>Drops the feed table and functions.</summary>
    public static void Revert(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            DROP FUNCTION nix_create_calendar_feed(text, uuid, uuid, uuid), nix_revoke_calendar_feed(uuid, uuid, uuid),
                nix_calendar_feed_created_at(uuid, uuid, uuid), nix_resolve_calendar_feed(text);
            DROP TABLE calendar_feed;
            """);
    }
}
