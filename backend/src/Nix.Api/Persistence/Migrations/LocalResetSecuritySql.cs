namespace Nix.Persistence.Migrations;

/// <summary>
/// What redeeming a reset link does to the account: one function, so one transaction, that leaves the new
/// password or the new passkey as the only way in.
/// </summary>
public static class LocalResetSecuritySql
{
    /// <summary>Creates the function.</summary>
    public static void Apply(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            -- Trusted caller: Core, in the request that just used the link through nix_local_consume_link.
            -- The arguments are still checked: the link must be a reset link used within the last minute, the
            -- person comes from its row and never from an argument, and the kept passkey must be theirs. The
            -- link row is deleted at the end, so one link clears one account once.
            -- Exactly one of p_password_hash (password branch) and p_keep_passkey (passkey branch) is given;
            -- the passkey branch clears the password. Access tokens are revoked, not deleted: the row is the
            -- record of what could act as the person. Command-line sessions are browser_session rows.
            CREATE FUNCTION nix_local_apply_reset(p_link uuid, p_password_hash text, p_keep_passkey uuid)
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
                -- Half-finished sign-ins and connector approvals started before the reset end too.
                DELETE FROM local_second_step s WHERE s.principal_id = v_principal;
                DELETE FROM oauth_authorization_code c WHERE c.principal_id = v_principal;
                DELETE FROM native_login_handoff h WHERE h.principal_id = v_principal;
                UPDATE personal_access_token t SET revoked_at = now()
                 WHERE t.tenant_id = v_tenant AND t.principal_id = v_principal AND t.revoked_at IS NULL;
                UPDATE browser_session s SET revoked_at = greatest(now(), s.created_at)
                 WHERE s.principal_id = v_principal AND s.revoked_at IS NULL AND s.expires_at > now();
                DELETE FROM local_account_link l WHERE l.id = p_link;
                RETURN true;
            END $$;

            REVOKE ALL ON FUNCTION nix_local_apply_reset(uuid, text, uuid) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_local_apply_reset(uuid, text, uuid) TO nix_app;
            """);
    }

    /// <summary>Drops the function. Nothing it removed comes back.</summary>
    public static void Revert(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("DROP FUNCTION nix_local_apply_reset(uuid, text, uuid);");
    }
}
