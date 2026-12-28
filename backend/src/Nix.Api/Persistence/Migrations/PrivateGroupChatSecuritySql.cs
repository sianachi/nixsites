namespace Nix.Persistence.Migrations;

/// <summary>Frozen access rules for group holders, their entire branches and delivered message notices.</summary>
internal static class PrivateGroupChatSecuritySql
{
    internal static void Apply(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        emit("""
            CREATE INDEX ix_private_chat_roots ON public.item (tenant_id, id) WHERE type = 'chat';

            -- Only server-owned $chat JSON can name a person. Old pet-only and malformed rosters
            -- never admit another reader. A pet id, display name or old message author is no grant.
            CREATE FUNCTION public.nix_chat_people(properties jsonb)
            RETURNS uuid[] LANGUAGE plpgsql IMMUTABLE
            SET search_path = pg_catalog, pg_temp
            AS $$
            DECLARE roster jsonb;
            BEGIN
                IF jsonb_typeof(properties->'$chat') IS DISTINCT FROM 'string' THEN
                    RETURN ARRAY[]::uuid[];
                END IF;
                roster := (properties->>'$chat')::jsonb;
                IF jsonb_typeof(roster->'pets') IS DISTINCT FROM 'array'
                   OR jsonb_typeof(roster->'people') IS DISTINCT FROM 'array' THEN
                    RETURN ARRAY[]::uuid[];
                END IF;
                IF jsonb_array_length(roster->'pets') > 5
                   OR jsonb_array_length(roster->'people') + jsonb_array_length(roster->'pets') > 20
                   OR EXISTS (SELECT 1 FROM jsonb_array_elements((roster->'people') || (roster->'pets')) AS entry
                              WHERE jsonb_typeof(entry->'id') IS DISTINCT FROM 'string'
                                 OR jsonb_typeof(entry->'name') IS DISTINCT FROM 'string') THEN
                    RETURN ARRAY[]::uuid[];
                END IF;
                RETURN ARRAY(SELECT (person->>'id')::uuid FROM jsonb_array_elements(roster->'people') AS person);
            EXCEPTION WHEN data_exception THEN RETURN ARRAY[]::uuid[];
            END;
            $$;
            REVOKE ALL ON FUNCTION public.nix_chat_people(jsonb) FROM PUBLIC, nix_app;

            -- The policy must be able to follow a parent that it is about to hide. The
            -- migrator-owned function does that without recursively evaluating item RLS.
            -- There are no caller-supplied ids. Both roles read items through the same policy.
            -- Exclusion keys carry no names, membership lists or content. Build the set once per scan,
            -- starting at chat roots rather than probing ancestors for every ordinary item.
            CREATE FUNCTION public.nix_hidden_group_chat_items()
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
            REVOKE ALL ON FUNCTION public.nix_hidden_group_chat_items() FROM PUBLIC;
            -- Collab has only SELECT (tenant_id, id) for backlink extraction. It needs the
            -- policy check, but no access to the roster parser or any additional columns.
            GRANT EXECUTE ON FUNCTION public.nix_hidden_group_chat_items() TO nix_app, nix_collab;

            -- Retain the existing tenant and owner checks in both halves of each policy.
            -- The parent check also covers an insert before its own id exists in the tree.
            ALTER POLICY item_tenant_isolation ON public.item
            USING (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND id NOT IN (SELECT public.nix_hidden_group_chat_items())
            ) WITH CHECK (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND id NOT IN (SELECT public.nix_hidden_group_chat_items())
                AND (parent_id IS NULL OR parent_id NOT IN (SELECT public.nix_hidden_group_chat_items()))
            );

            -- Reading a notice does not make it public. A removal can hide an already-read
            -- preview without changing the unread count, so wake that person's existing inbox.
            CREATE FUNCTION public.nix_group_inbox_changed() RETURNS trigger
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
            REVOKE ALL ON FUNCTION public.nix_group_inbox_changed() FROM PUBLIC, nix_app;
            CREATE TRIGGER group_inbox_changed AFTER UPDATE OF properties, lifecycle_state ON public.item
                FOR EACH ROW WHEN (OLD.type = 'chat' AND
                    (OLD.properties->'$chat' IS DISTINCT FROM NEW.properties->'$chat' OR NEW.lifecycle_state = 'purged'))
                EXECUTE FUNCTION public.nix_group_inbox_changed();

            -- Already delivered previews, unread counts and push work lose visibility with the
            -- message, including after deletion. Direct messages have no workspace item id.
            ALTER POLICY notification_owner ON public.notification
            USING (
                tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid
                AND (item_id IS NULL OR EXISTS (
                    SELECT 1 FROM public.item i WHERE i.tenant_id = notification.tenant_id AND i.id = notification.item_id))
            );
            """);
    }

    internal static void Revert(Action<string> emit)
    {
        ArgumentNullException.ThrowIfNull(emit);
        // Restoring the earlier policies returns group history to workspace-wide visibility.
        emit("""
            ALTER POLICY notification_owner ON public.notification
            USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid
                AND principal_id = NULLIF(current_setting('nix.principal_id', true), '')::uuid);
            ALTER POLICY item_tenant_isolation ON public.item
            USING (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('nix.tenant_id', true), '')::uuid);
            DROP FUNCTION public.nix_hidden_group_chat_items();
            DROP TRIGGER group_inbox_changed ON public.item;
            DROP FUNCTION public.nix_group_inbox_changed();
            DROP FUNCTION public.nix_chat_people(jsonb);
            DROP INDEX public.ix_private_chat_roots;
            """);
    }
}
