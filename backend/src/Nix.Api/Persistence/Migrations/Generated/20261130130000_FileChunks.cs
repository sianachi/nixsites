using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>[SEC] Lets Core write retrieval chunks for uploaded files, through definer functions only.</summary>
/// <remarks>
/// <para>
/// File passages live in <c>item_chunk</c> beside note passages, so the passage search applies the
/// same visibility to both. Core never gets table DML: it finds the shown version of each file that
/// differs from the one its passages came from, and replaces one file's chunks, only through the
/// functions below. <c>file_body.indexed_version_id</c> is the marker, so a revoke, a restore or a new
/// upload changes the shown version and the file is picked up; existing files start null and are
/// backfilled by the same query. The replace function locks the file row and writes only when the
/// version it was given is still the shown one, and it cannot touch a note's chunks.
/// </para>
/// </remarks>
[DbContext(typeof(NixDbContext))]
[Migration("20261130130000_FileChunks")]
public sealed class FileChunks : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        ALTER TABLE file_body ADD COLUMN indexed_version_id uuid;

        CREATE FUNCTION nix_find_unindexed_files(p_limit integer)
        RETURNS TABLE (tenant_id uuid, item_id uuid, file_version_id uuid, object_key text,
                       file_name text, media_type text, byte_length bigint, sha256 text)
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path = pg_catalog, public, pg_temp
        AS $function$
            -- Active files whose shown version (FileStore.ShownFirst order; never revoked) is not the one indexed.
            -- shortcut: one lateral lookup per file each pass, fine to tens of thousands of files; keep a dirty flag beyond that.
            SELECT s.tenant_id, s.item_id, s.file_version_id, s.object_key, s.file_name, s.media_type, s.byte_length, s.sha256
              FROM public.file_body b
              JOIN public.item i ON i.tenant_id = b.tenant_id AND i.id = b.item_id AND i.lifecycle_state = 'active'
              CROSS JOIN LATERAL (
                  SELECT v.tenant_id, v.item_id, v.file_version_id, v.object_key, v.file_name, v.media_type, v.byte_length, v.sha256
                    FROM public.file_version v
                   WHERE v.tenant_id = b.tenant_id AND v.item_id = b.item_id AND v.object_ready AND v.state <> 'revoked'
                   ORDER BY (v.state = 'approved') DESC,
                            CASE WHEN v.state = 'approved' THEN v.version ELSE 0 END DESC,
                            (v.file_version_id = b.current_version_id) DESC,
                            v.version DESC
                   LIMIT 1
              ) s
             WHERE s.file_version_id IS DISTINCT FROM b.indexed_version_id
             LIMIT least(greatest(coalesce(p_limit, 1), 1), 100);
        $function$;
        REVOKE ALL ON FUNCTION nix_find_unindexed_files(integer) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_find_unindexed_files(integer) TO nix_app;

        CREATE FUNCTION nix_replace_file_chunks(
            p_tenant_id uuid, p_item_id uuid, p_file_version_id uuid,
            p_headings text[], p_bodies text[], p_hashes text[])
        RETURNS void
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER
        SET search_path = pg_catalog, public, pg_temp
        AS $function$
        DECLARE
            v_current uuid;
            v_shown uuid;
        BEGIN
            IF cardinality(p_headings) IS DISTINCT FROM cardinality(p_bodies)
               OR cardinality(p_headings) IS DISTINCT FROM cardinality(p_hashes) THEN
                RAISE EXCEPTION 'nix_replace_file_chunks: the arrays differ in length';
            END IF;
            -- The row lock serialises Core instances; the shown version is read after it is held.
            SELECT current_version_id INTO v_current FROM public.file_body
             WHERE tenant_id = p_tenant_id AND item_id = p_item_id FOR UPDATE;
            IF NOT FOUND THEN
                RETURN;
            END IF;
            SELECT v.file_version_id INTO v_shown
              FROM public.file_version v
             WHERE v.tenant_id = p_tenant_id AND v.item_id = p_item_id AND v.object_ready AND v.state <> 'revoked'
             ORDER BY (v.state = 'approved') DESC,
                      CASE WHEN v.state = 'approved' THEN v.version ELSE 0 END DESC,
                      (v.file_version_id = v_current) DESC,
                      v.version DESC
             LIMIT 1;
            -- The text read is of a version that is no longer shown (revoked, restored over, replaced): write nothing.
            IF v_shown IS DISTINCT FROM p_file_version_id THEN
                RETURN;
            END IF;
            DELETE FROM public.item_chunk WHERE tenant_id = p_tenant_id AND item_id = p_item_id;
            INSERT INTO public.item_chunk (tenant_id, item_id, ord, seq, heading, body, content_hash, body_vector)
            SELECT p_tenant_id, p_item_id, (t.n - 1)::integer, 1, t.heading, t.body, t.hash,
                   to_tsvector('english', t.heading || E'\n' || t.body)
              FROM unnest(p_headings, p_bodies, p_hashes) WITH ORDINALITY AS t(heading, body, hash, n);
            UPDATE public.file_body SET indexed_version_id = p_file_version_id
             WHERE tenant_id = p_tenant_id AND item_id = p_item_id;
        END
        $function$;
        REVOKE ALL ON FUNCTION nix_replace_file_chunks(uuid, uuid, uuid, text[], text[], text[]) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_replace_file_chunks(uuid, uuid, uuid, text[], text[], text[]) TO nix_app;

        -- A file with no shown version (every version revoked) keeps nothing retrievable.
        CREATE FUNCTION nix_drop_stale_file_chunks()
        RETURNS void
        LANGUAGE sql VOLATILE SECURITY DEFINER
        SET search_path = pg_catalog, public, pg_temp
        AS $function$
            WITH dropped AS (
                DELETE FROM public.item_chunk c
                 USING public.file_body b
                 WHERE b.tenant_id = c.tenant_id AND b.item_id = c.item_id
                   AND NOT EXISTS (SELECT 1 FROM public.file_version v
                                    WHERE v.tenant_id = c.tenant_id AND v.item_id = c.item_id
                                      AND v.object_ready AND v.state <> 'revoked')
                RETURNING b.tenant_id, b.item_id
            )
            UPDATE public.file_body b SET indexed_version_id = NULL
              FROM dropped d WHERE b.tenant_id = d.tenant_id AND b.item_id = d.item_id;
        $function$;
        REVOKE ALL ON FUNCTION nix_drop_stale_file_chunks() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION nix_drop_stale_file_chunks() TO nix_app;
        """);

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        DROP FUNCTION IF EXISTS nix_drop_stale_file_chunks();
        DROP FUNCTION IF EXISTS nix_replace_file_chunks(uuid, uuid, uuid, text[], text[], text[]);
        DROP FUNCTION IF EXISTS nix_find_unindexed_files(integer);
        ALTER TABLE file_body DROP COLUMN IF EXISTS indexed_version_id;
        """);
}
