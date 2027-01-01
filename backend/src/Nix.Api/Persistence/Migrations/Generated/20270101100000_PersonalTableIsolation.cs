using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// Binds personal rows to their owner, revokes external access on account recovery and keeps
/// private groups reachable by their members when the containing folder is purged.
/// </summary>
/// <remarks>
/// Hand-written; policies, functions and a trigger only, so the model snapshot does not change.
/// <c>item_unlock</c> and <c>workspace_unlock</c> stay bound to the tenant: changing a password or
/// removing a member must delete other people's unlocks.
/// </remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20270101100000_PersonalTableIsolation")]
public sealed class PersonalTableIsolation : Migration
{
    private const string Tenant = "tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid";
    private const string Owner = Tenant + " AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid";
    private static readonly string[] Tables = ["personal_access_token", "browser_session", "canvas_library"];

    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        Bind(migrationBuilder, Owner);
        // The optional statements own their leading newline so Down restores the exact prior function body.
        migrationBuilder.Sql(ResetFunction("\n" + """
                DELETE FROM push_subscription d WHERE d.tenant_id = v_tenant AND d.principal_id = v_principal;
                UPDATE calendar_feed f SET revoked_at = now()
                 WHERE f.tenant_id = v_tenant AND f.principal_id = v_principal AND f.revoked_at IS NULL;
                UPDATE pet_peer p SET revoked_at = now()
                 WHERE p.tenant_id = v_tenant AND p.owner_id = v_principal AND p.revoked_at IS NULL;
            """));
        migrationBuilder.Sql(PrivateGroupChatSecuritySql.PromoteHiddenChats);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        Bind(migrationBuilder, Tenant);
        // Forgotten devices, feeds and peers do not come back; each is set up again from Settings.
        migrationBuilder.Sql(ResetFunction(""));
        migrationBuilder.Sql("DROP TRIGGER promote_hidden_chats ON public.item; DROP FUNCTION public.nix_promote_hidden_chats();");
    }

    private static void Bind(MigrationBuilder migrationBuilder, string rule)
    {
        foreach (var table in Tables)
        {
            migrationBuilder.Sql($"ALTER POLICY {table}_tenant_isolation ON {table} USING ({rule}) WITH CHECK ({rule});");
        }
    }

    // The reset link is redeemed before sign-in. Only the recently consumed capability
    // supplies a tenant and principal. Replacing the RemoveNativeSync function retains its grants.
    private static string ResetFunction(string alsoClear) => $$"""
        CREATE OR REPLACE FUNCTION public.nix_local_apply_reset(p_link uuid, p_password_hash text, p_keep_passkey uuid)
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
             WHERE s.principal_id = v_principal AND s.revoked_at IS NULL AND s.expires_at > now();{{alsoClear}}
            DELETE FROM local_account_link l WHERE l.id = p_link;
            RETURN true;
        END $$;
        REVOKE ALL ON FUNCTION public.nix_local_apply_reset(uuid, text, uuid) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION public.nix_local_apply_reset(uuid, text, uuid) TO nix_app;
        """;
}
