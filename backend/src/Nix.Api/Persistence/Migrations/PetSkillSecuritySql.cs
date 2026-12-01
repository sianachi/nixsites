namespace Nix.Persistence.Migrations;

/// <summary>
/// Skills for pets: small folders of instructions kept in a workspace library or a person's own library,
/// and the per-item list of skills a chat enables. Outside the EF model, reachable only by the runtime
/// role and bounded to the tenant; a personal skill is visible only to its owner, so no query by anyone
/// else can read it. Workspace readability is checked by Core, like the other workspace content.
/// </summary>
public static class PetSkillSecuritySql
{
    /// <summary>Creates the tables.</summary>
    public static void Apply(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            CREATE TABLE pet_skill (
                id uuid PRIMARY KEY,
                tenant_id uuid NOT NULL,
                workspace_id uuid,
                owner_principal_id uuid,
                name text NOT NULL CHECK (name ~ '^[a-z0-9-]{1,64}$'),
                description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 1024),
                instructions text NOT NULL CHECK (octet_length(instructions) <= 65536),
                files jsonb NOT NULL DEFAULT '[]'::jsonb
                    CHECK (jsonb_typeof(files) = 'array' AND jsonb_array_length(files) <= 20 AND octet_length(files::text) <= 524288),
                created_by uuid NOT NULL,
                created_at timestamptz NOT NULL,
                updated_at timestamptz NOT NULL,
                CHECK ((workspace_id IS NULL) <> (owner_principal_id IS NULL))
            );
            CREATE UNIQUE INDEX "IX_pet_skill_workspace_name" ON pet_skill (tenant_id, workspace_id, name) WHERE workspace_id IS NOT NULL;
            CREATE UNIQUE INDEX "IX_pet_skill_owner_name" ON pet_skill (tenant_id, owner_principal_id, name) WHERE owner_principal_id IS NOT NULL;
            ALTER TABLE pet_skill ENABLE ROW LEVEL SECURITY;
            ALTER TABLE pet_skill FORCE ROW LEVEL SECURITY;
            CREATE POLICY pet_skill_isolation ON pet_skill
                USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                    AND (owner_principal_id IS NULL OR owner_principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid))
                WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                    AND (owner_principal_id IS NULL OR owner_principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid));
            REVOKE ALL ON pet_skill FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT, UPDATE, DELETE ON pet_skill TO nix_app;

            CREATE TABLE chat_skill (
                tenant_id uuid NOT NULL,
                chat_item_id uuid NOT NULL,
                skill_id uuid NOT NULL REFERENCES pet_skill (id) ON DELETE CASCADE,
                enabled_by uuid NOT NULL,
                created_at timestamptz NOT NULL,
                PRIMARY KEY (chat_item_id, skill_id),
                FOREIGN KEY (tenant_id, chat_item_id) REFERENCES item (tenant_id, id) ON DELETE CASCADE
            );
            ALTER TABLE chat_skill ENABLE ROW LEVEL SECURITY;
            ALTER TABLE chat_skill FORCE ROW LEVEL SECURITY;
            -- The skill must be visible too (pet_skill's own policy hides other people's personal skills), so their picks are hidden here by policy.
            CREATE POLICY chat_skill_tenant_isolation ON chat_skill
                USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                    AND EXISTS (SELECT 1 FROM pet_skill WHERE pet_skill.id = chat_skill.skill_id AND pet_skill.tenant_id = chat_skill.tenant_id))
                WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                    AND EXISTS (SELECT 1 FROM pet_skill WHERE pet_skill.id = chat_skill.skill_id AND pet_skill.tenant_id = chat_skill.tenant_id));
            REVOKE ALL ON chat_skill FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT, DELETE ON chat_skill TO nix_app;
            """);
    }

    /// <summary>Drops the tables.</summary>
    public static void Revert(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("DROP TABLE chat_skill; DROP TABLE pet_skill;");
    }
}
