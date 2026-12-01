namespace Nix.Persistence.Migrations;

/// <summary>
/// Where a link item points. Outside the EF model and reachable only by the runtime role, bounded to
/// the tenant; the target has no foreign key, so a purged target leaves the link "unavailable"
/// rather than deleting it. Deleting the link item removes its row.
/// </summary>
public static class ItemLinkSecuritySql
{
    /// <summary>Creates the table.</summary>
    public static void Apply(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            CREATE TABLE item_link_target (
                tenant_id uuid NOT NULL,
                item_id uuid NOT NULL,
                target_item_id uuid NOT NULL,
                created_by uuid NOT NULL,
                created_at timestamptz NOT NULL,
                PRIMARY KEY (tenant_id, item_id),
                FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE CASCADE
            );
            ALTER TABLE item_link_target ENABLE ROW LEVEL SECURITY;
            ALTER TABLE item_link_target FORCE ROW LEVEL SECURITY;
            CREATE POLICY item_link_target_tenant_isolation ON item_link_target
                USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid)
                WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid);
            REVOKE ALL ON item_link_target FROM PUBLIC, nix_app;
            GRANT SELECT, INSERT, DELETE ON item_link_target TO nix_app;
            """);
    }

    /// <summary>Drops the table.</summary>
    public static void Revert(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("DROP TABLE item_link_target;");
    }
}
