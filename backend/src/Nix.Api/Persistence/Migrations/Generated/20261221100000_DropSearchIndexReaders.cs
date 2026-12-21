using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>
/// Drops <c>nix_read_search_index_metadata</c> and <c>nix_read_search_index_body</c>: two
/// <c>SECURITY DEFINER</c> readers granted to the application role that nothing calls and that
/// read any tenant's index rows.
/// </summary>
/// <remarks>
/// Hand-written; raw-SQL objects are not in the model, so the snapshot is unchanged. Down recreates
/// both as they stand today (subtree-lock bodies, owner <c>nix_migrator</c>, execute granted to
/// <c>nix_app</c> only, search path with <c>pg_temp</c> last).
/// </remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261221100000_DropSearchIndexReaders")]
public sealed class DropSearchIndexReaders : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            DROP FUNCTION IF EXISTS nix_read_search_index_body(uuid, uuid);
            DROP FUNCTION IF EXISTS nix_read_search_index_metadata(uuid, uuid);
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            CREATE FUNCTION nix_read_search_index_metadata(p_tenant_id uuid, p_item_id uuid)
            RETURNS TABLE (
                tenant_id uuid,
                workspace_id uuid,
                item_id uuid,
                parent_id uuid,
                item_type text,
                title text,
                property_text text,
                properties jsonb,
                ancestor_ids uuid[],
                links uuid[],
                authorization_keys text[],
                lifecycle_state text,
                indexable boolean,
                source_updated_at timestamptz)
            LANGUAGE sql
            STABLE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
                SELECT item.tenant_id,
                       item.workspace_id,
                       item.id,
                       item.parent_id,
                       item.type,
                       item.properties ->> 'title',
                       concat_ws(' ', item.properties::text, file.file_name, file.media_type),
                       COALESCE(item.properties, '{}'::jsonb),
                       COALESCE((
                           SELECT array_agg(edge.ancestor_id ORDER BY edge.depth DESC, edge.ancestor_id)
                             FROM item_closure edge
                            WHERE edge.tenant_id = item.tenant_id
                              AND edge.descendant_id = item.id
                              AND edge.depth > 0
                       ), ARRAY[]::uuid[]),
                       CASE WHEN locked.item_id IS NOT NULL THEN ARRAY[]::uuid[] ELSE COALESCE((
                           SELECT array_agg(link.target_item_id ORDER BY link.target_item_id)
                             FROM item_link link
                            WHERE link.tenant_id = item.tenant_id
                              AND link.source_item_id = item.id
                       ), ARRAY[]::uuid[]) END,
                       ARRAY['workspace:' || item.workspace_id::text],
                       item.lifecycle_state,
                       item.lifecycle_state = 'active'
                           AND item.template_id IS NULL
                           AND NOT EXISTS (
                               SELECT 1
                                 FROM item_closure visibility_edge
                                 JOIN item visibility_ancestor
                                   ON visibility_ancestor.tenant_id = visibility_edge.tenant_id
                                  AND visibility_ancestor.id = visibility_edge.ancestor_id
                                WHERE visibility_edge.tenant_id = item.tenant_id
                                  AND visibility_edge.descendant_id = item.id
                                  AND visibility_edge.depth > 0
                                  AND (visibility_ancestor.lifecycle_state IS DISTINCT FROM 'active'
                                       OR visibility_ancestor.template_id IS NOT NULL)
                           ),
                       GREATEST(item.last_modified_at, COALESCE(search.updated_at, item.last_modified_at))
                  FROM item
                  LEFT JOIN item_search search
                    ON search.tenant_id = item.tenant_id
                   AND search.item_id = item.id
                  LEFT JOIN LATERAL (
                      SELECT lock_edge.ancestor_id AS item_id
                        FROM item_closure lock_edge
                        JOIN item_lock
                          ON item_lock.tenant_id = lock_edge.tenant_id
                         AND item_lock.item_id = lock_edge.ancestor_id
                       WHERE lock_edge.tenant_id = item.tenant_id
                         AND lock_edge.descendant_id = item.id
                       LIMIT 1
                  ) AS locked ON TRUE
                  LEFT JOIN file_body body
                    ON body.tenant_id = item.tenant_id
                   AND body.item_id = item.id
                  LEFT JOIN file_version file
                    ON file.tenant_id = body.tenant_id
                   AND file.item_id = body.item_id
                   AND file.file_version_id = body.current_version_id
                 WHERE item.tenant_id = p_tenant_id
                   AND item.id = p_item_id
            $function$;

            CREATE FUNCTION nix_read_search_index_body(p_tenant_id uuid, p_item_id uuid)
            RETURNS TABLE (found boolean, body_text text)
            LANGUAGE sql
            STABLE
            SECURITY DEFINER
            SET search_path = pg_catalog, public, pg_temp
            AS $function$
                SELECT true, CASE WHEN locked.item_id IS NULL THEN search.body_text END
                  FROM item
                  LEFT JOIN item_search search
                    ON search.tenant_id = item.tenant_id
                   AND search.item_id = item.id
                  LEFT JOIN LATERAL (
                      SELECT lock_edge.ancestor_id AS item_id
                        FROM item_closure lock_edge
                        JOIN item_lock
                          ON item_lock.tenant_id = lock_edge.tenant_id
                         AND item_lock.item_id = lock_edge.ancestor_id
                       WHERE lock_edge.tenant_id = item.tenant_id
                         AND lock_edge.descendant_id = item.id
                       LIMIT 1
                  ) AS locked ON TRUE
                 WHERE item.tenant_id = p_tenant_id
                   AND item.id = p_item_id
            $function$;

            REVOKE ALL ON FUNCTION nix_read_search_index_metadata(uuid, uuid) FROM PUBLIC;
            REVOKE ALL ON FUNCTION nix_read_search_index_body(uuid, uuid) FROM PUBLIC;
            GRANT EXECUTE ON FUNCTION nix_read_search_index_metadata(uuid, uuid) TO nix_app;
            GRANT EXECUTE ON FUNCTION nix_read_search_index_body(uuid, uuid) TO nix_app;
            """);
    }
}
