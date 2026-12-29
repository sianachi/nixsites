using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Uses one personal OpenAI key for text and calls, with separate usage labels.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261228135000_RestoreOpenAiProvider")]
public sealed class RestoreOpenAiProvider : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // The migrator has BYPASSRLS. The preceding check forbids a canonical key, so each
        // owner keeps the same protected bytes, hint and revision under the new provider name.
        migrationBuilder.Sql("""
            ALTER TABLE pet_provider_credential DROP CONSTRAINT pet_provider_credential_bounded;
            UPDATE pet_provider_credential SET provider = 'openai' WHERE provider = 'openai-live';
            ALTER TABLE pet_provider_credential ADD CONSTRAINT pet_provider_credential_bounded CHECK (
                provider IN ('anthropic', 'openrouter', 'openai') AND octet_length(protected_key) <= 4096 AND char_length(key_hint) <= 8);
            ALTER TABLE pet_usage DROP CONSTRAINT pet_usage_provider_check,
                ADD CONSTRAINT pet_usage_provider_check CHECK (provider IN ('anthropic', 'openrouter', 'openai-live', 'openai'));
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // The previous release can use the original call key, but cannot represent OpenAI chat.
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pet_usage WHERE provider = 'openai')
                    OR EXISTS (SELECT 1 FROM pet_preferences WHERE settings @> '{"profiles":[{"provider":"openai"}]}'::jsonb) THEN
                    RAISE EXCEPTION 'Cannot downgrade while OpenAI chat profiles or usage exist';
                END IF;
            END $$;
            ALTER TABLE pet_provider_credential DROP CONSTRAINT pet_provider_credential_bounded;
            UPDATE pet_provider_credential SET provider = 'openai-live' WHERE provider = 'openai';
            ALTER TABLE pet_provider_credential ADD CONSTRAINT pet_provider_credential_bounded CHECK (
                provider IN ('anthropic', 'openrouter', 'openai-live') AND octet_length(protected_key) <= 4096 AND char_length(key_hint) <= 8);
            ALTER TABLE pet_usage DROP CONSTRAINT pet_usage_provider_check,
                ADD CONSTRAINT pet_usage_provider_check CHECK (provider IN ('anthropic', 'openrouter', 'openai-live'));
            """);
    }
}
