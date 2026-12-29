using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Personal call keys, private reservations and optional, owner-only call history.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261228110000_CompanionCalls")]
public sealed class CompanionCalls : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            ALTER TABLE pet_provider_credential DROP CONSTRAINT pet_provider_credential_bounded,
                ADD CONSTRAINT pet_provider_credential_bounded CHECK (
                    provider IN ('anthropic', 'openrouter', 'openai-live') AND octet_length(protected_key) <= 4096 AND char_length(key_hint) <= 8);
            ALTER TABLE pet_usage DROP CONSTRAINT pet_usage_provider_check,
                ADD CONSTRAINT pet_usage_provider_check CHECK (provider IN ('anthropic', 'openrouter', 'openai-live'));

            CREATE TABLE pet_call (
                id uuid PRIMARY KEY,
                tenant_id uuid NOT NULL,
                principal_id uuid NOT NULL,
                workspace_id uuid NOT NULL,
                pet_id uuid NOT NULL,
                consumer_id uuid NOT NULL,
                request_id uuid NOT NULL,
                shared boolean NOT NULL,
                credential_revision text NOT NULL,
                created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
                expires_at timestamptz NOT NULL,
                lease_until timestamptz NOT NULL,
                state text NOT NULL CHECK (state IN ('reserved','connecting','active','closed','unconfirmed')),
                seconds integer NOT NULL CHECK (seconds BETWEEN 0 AND 7200),
                budget_usd numeric(14, 6) NOT NULL CHECK (budget_usd > 0),
                history_kind text CHECK (history_kind IN ('summary','transcript')),
                history text CHECK (octet_length(history) <= 262144),
                history_forgotten boolean NOT NULL DEFAULT false,
                CHECK (NOT history_forgotten OR history IS NULL),
                CHECK ((history IS NULL) = (history_kind IS NULL)),
                UNIQUE (tenant_id, principal_id, request_id),
                FOREIGN KEY (tenant_id, principal_id) REFERENCES principal(tenant_id, principal_id) ON DELETE CASCADE
            );
            CREATE INDEX ix_pet_call_person ON pet_call(tenant_id, principal_id, created_at DESC);
            CREATE INDEX ix_pet_call_shared ON pet_call(created_at) WHERE shared;
            ALTER TABLE pet_call ENABLE ROW LEVEL SECURITY;
            ALTER TABLE pet_call FORCE ROW LEVEL SECURITY;
            CREATE POLICY pet_call_owner ON pet_call USING (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid
            ) WITH CHECK (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid
            );
            REVOKE ALL ON pet_call FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT, UPDATE ON pet_call TO nix_app;

            -- The deployment's single shared allowance spans tenants. No row, key or identity
            -- is returned. The caller cannot supply a tenant or arbitrary reporting interval.
            CREATE FUNCTION nix_shared_call_seconds() RETURNS bigint
            LANGUAGE sql STABLE SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
                SELECT COALESCE(sum(seconds), 0) FROM public.pet_call
                 WHERE shared AND created_at >= date_trunc('month', now(), 'UTC')
                   AND (state <> 'reserved' OR expires_at > now())
                   AND NULLIF(current_setting('nix.tenant_id', true), '') IS NOT NULL
                   AND NULLIF(current_setting('nix.principal_id', true), '') IS NOT NULL
            $function$;
            REVOKE ALL ON FUNCTION nix_shared_call_seconds() FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_shared_call_seconds() TO nix_app;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // Older builds have no representation for calls. Never silently discard owner data.
        migrationBuilder.Sql("""
            LOCK TABLE pet_call IN ACCESS EXCLUSIVE MODE;
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pet_call)
                    OR EXISTS (SELECT 1 FROM pet_provider_credential WHERE provider = 'openai-live')
                    OR EXISTS (SELECT 1 FROM pet_usage WHERE provider = 'openai-live') THEN
                    RAISE EXCEPTION 'Cannot downgrade while companion calls, OpenAI keys or call usage exist';
                END IF;
            END $$;
            DROP FUNCTION nix_shared_call_seconds();
            DROP TABLE pet_call;
            ALTER TABLE pet_provider_credential DROP CONSTRAINT pet_provider_credential_bounded,
                ADD CONSTRAINT pet_provider_credential_bounded CHECK (
                    provider IN ('anthropic', 'openrouter') AND octet_length(protected_key) <= 4096 AND char_length(key_hint) <= 8);
            ALTER TABLE pet_usage DROP CONSTRAINT pet_usage_provider_check,
                ADD CONSTRAINT pet_usage_provider_check CHECK (provider IN ('anthropic', 'openrouter'));
            """);
    }
}
