namespace Nix.Persistence.Migrations;

/// <summary>Current membership controls visibility, even for the person who originally created the item.</summary>
internal static class GroupChatMembershipSql
{
    internal static void Apply(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            -- Historical pet groups and groups created before transfers have an implicit creator.
            -- An explicit handover replaces that grant. Closing the last membership revokes every grant.
            CREATE FUNCTION public.nix_group_chat_members(properties jsonb, creator uuid)
            RETURNS uuid[] LANGUAGE plpgsql IMMUTABLE
            SET search_path = pg_catalog, pg_temp
            AS $$
            DECLARE
                roster jsonb;
                current_owner uuid := creator;
            BEGIN
                IF jsonb_typeof(properties->'$chat') IS DISTINCT FROM 'string' THEN
                    RETURN ARRAY[creator];
                END IF;
                BEGIN
                    roster := (properties->>'$chat')::jsonb;
                EXCEPTION WHEN data_exception THEN
                    RETURN ARRAY[creator];
                END;
                IF roster ? 'closed' AND roster->'closed' IS DISTINCT FROM 'false'::jsonb THEN
                    RETURN ARRAY[]::uuid[];
                END IF;
                IF roster ? 'ownerId' THEN
                    current_owner := (roster->>'ownerId')::uuid;
                    IF current_owner IS NULL THEN
                        RETURN ARRAY[]::uuid[];
                    END IF;
                END IF;
                -- The first element is always the current owner, including for the downgrade guard.
                RETURN array_prepend(current_owner, public.nix_chat_people(properties));
            EXCEPTION WHEN data_exception THEN RETURN ARRAY[]::uuid[];
            END;
            $$;
            REVOKE ALL ON FUNCTION public.nix_group_chat_members(jsonb, uuid) FROM PUBLIC, nix_app, nix_collab;

            -- CREATE OR REPLACE preserves the original grants and the two policies using this function.
            CREATE OR REPLACE FUNCTION public.nix_hidden_group_chat_items()
            RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER
            SET search_path = pg_catalog, pg_temp
            AS $$
                WITH RECURSIVE actor AS (
                    SELECT NULLIF(current_setting('nix.tenant_id', true), '')::uuid AS tenant,
                           NULLIF(current_setting('nix.principal_id', true), '')::uuid AS person
                ), hidden(tenant_id, workspace_id, id) AS (
                    SELECT root.tenant_id, root.workspace_id, root.id
                    FROM public.item root JOIN actor ON actor.tenant = root.tenant_id
                    WHERE root.type = 'chat'
                      AND (root.lifecycle_state = 'purged' OR (actor.person = ANY(public.nix_group_chat_members(root.properties, root.created_by))
                           AND public.nix_is_direct_message_member(root.tenant_id, root.workspace_id, actor.person)) IS NOT TRUE)
                    UNION
                    SELECT child.tenant_id, child.workspace_id, child.id
                    FROM hidden
                    JOIN public.item child ON child.tenant_id = hidden.tenant_id
                         AND child.workspace_id = hidden.workspace_id AND child.parent_id = hidden.id
                )
                SELECT id FROM hidden;
            $$;

            CREATE OR REPLACE FUNCTION public.nix_group_inbox_changed() RETURNS trigger
            LANGUAGE plpgsql SECURITY DEFINER
            SET search_path = pg_catalog, pg_temp
            AS $$
            DECLARE
                previous uuid[] := public.nix_group_chat_members(OLD.properties, OLD.created_by);
                current_people uuid[] := public.nix_group_chat_members(NEW.properties, NEW.created_by);
            BEGIN
                UPDATE public.notification_inbox
                   SET revision = revision + 1
                 WHERE tenant_id = NEW.tenant_id
                   AND principal_id = ANY(previous || current_people)
                   AND (NEW.lifecycle_state = 'purged'
                        OR (principal_id = ANY(previous)) <> (principal_id = ANY(current_people)));
                RETURN NULL;
            END;
            $$;
            """);
    }

    internal static void Revert(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        // The earlier version cannot represent a transfer or a closed group. Do not silently
        // admit the original creator. Recovery after a handover requires the pre-upgrade backup.
        emit("""
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM public.item
                           WHERE type = 'chat' AND lifecycle_state <> 'purged'
                             AND (public.nix_group_chat_members(properties, created_by))[1] IS DISTINCT FROM created_by) THEN
                    RAISE EXCEPTION 'A group was transferred or closed. Restore the pre-upgrade backup to downgrade safely.';
                END IF;
            END;
            $$;

            CREATE OR REPLACE FUNCTION public.nix_hidden_group_chat_items()
            RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER
            SET search_path = pg_catalog, pg_temp
            AS $$
                WITH RECURSIVE actor AS (
                    SELECT NULLIF(current_setting('nix.tenant_id', true), '')::uuid AS tenant,
                           NULLIF(current_setting('nix.principal_id', true), '')::uuid AS person
                ), hidden(tenant_id, workspace_id, id) AS (
                    SELECT root.tenant_id, root.workspace_id, root.id
                    FROM public.item root JOIN actor ON actor.tenant = root.tenant_id
                    WHERE root.type = 'chat'
                      AND (root.lifecycle_state = 'purged' OR ((root.created_by = actor.person
                            OR actor.person = ANY(public.nix_chat_people(root.properties)))
                           AND public.nix_is_direct_message_member(root.tenant_id, root.workspace_id, actor.person)) IS NOT TRUE)
                    UNION
                    SELECT child.tenant_id, child.workspace_id, child.id
                    FROM hidden
                    JOIN public.item child ON child.tenant_id = hidden.tenant_id
                         AND child.workspace_id = hidden.workspace_id AND child.parent_id = hidden.id
                )
                SELECT id FROM hidden;
            $$;

            CREATE OR REPLACE FUNCTION public.nix_group_inbox_changed() RETURNS trigger
            LANGUAGE plpgsql SECURITY DEFINER
            SET search_path = pg_catalog, pg_temp
            AS $$
            DECLARE
                previous uuid[] := public.nix_chat_people(OLD.properties);
                current_people uuid[] := public.nix_chat_people(NEW.properties);
            BEGIN
                UPDATE public.notification_inbox
                   SET revision = revision + 1
                 WHERE tenant_id = NEW.tenant_id
                   AND principal_id = ANY(array_append(previous || current_people, NEW.created_by))
                   AND (NEW.lifecycle_state = 'purged'
                        OR (principal_id = ANY(previous)) <> (principal_id = ANY(current_people)));
                RETURN NULL;
            END;
            $$;
            DROP FUNCTION public.nix_group_chat_members(jsonb, uuid);
            """);
    }
}
