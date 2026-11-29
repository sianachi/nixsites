import { isCanceledError, workspaceQuery, type WorkspaceQueryResults } from '@nix/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { onItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { dateText, shiftedDay } from '@nix/web-views/habit-tracker/habit-days';

/** Core filters the workspace before spending the result limit. */
export function useProductivityItems(kind: 'habits' | 'tasks' | 'upcoming'): {
  readonly results: WorkspaceQueryResults | null;
  readonly error: string | null;
  readonly pending: boolean;
  readonly reload: () => Promise<void>;
} {
  const client = useApiClient();
  const { workspaceId } = useWorkspace();
  const [day, setDay] = useState(() => dateText(new Date()));
  const [loaded, setLoaded] = useState<{ scope: string; results: WorkspaceQueryResults } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const active = useRef<AbortController | null>(null);
  const scope = `${workspaceId}:${kind}:${day}`;

  const reload = useCallback(async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(null);
    try {
      const results = await client.execute(
        workspaceQuery.runWorkspaceQuery(workspaceId, {
          today: day,
          limit: 500,
          filters:
            kind === 'habits'
              ? [{ property: '$habit', operator: 'equals', value: 'true' }]
              : kind === 'upcoming'
                ? [
                    { property: '$done', operator: 'equals', value: 'false' },
                    { property: 'due_date', operator: 'on-or-after', value: shiftedDay(day, 1) },
                    { property: 'due_date', operator: 'before', value: shiftedDay(day, 8) },
                  ]
                : [
                    { property: '$done', operator: 'equals', value: 'false' },
                    {
                      property: null,
                      operator: null,
                      value: null,
                      any: [
                        { property: 'due_date', operator: 'before', value: 'today' },
                        { property: 'due_date', operator: 'on', value: 'today' },
                      ],
                    },
                  ],
          ...(kind !== 'habits' ? { sort: { property: 'due_date' } } : {}),
        }),
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setLoaded({ scope, results });
    } catch (reason) {
      if (controller.signal.aborted || isCanceledError(reason)) return;
      setError(reason instanceof Error ? reason.message : 'These items could not be loaded.');
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }, [client, workspaceId, scope, kind, day]);

  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) void reload();
    });
    const unsubscribe = onItemChildrenChanged((change) => {
      if (change.workspaceId === workspaceId) void reload();
    });
    const timer = setInterval(() => {
      setDay(dateText(new Date()));
    }, 60_000);
    return () => {
      live = false;
      active.current?.abort();
      unsubscribe();
      clearInterval(timer);
    };
  }, [reload, workspaceId]);

  const results = loaded?.scope === scope ? loaded.results : null;
  return { results, error, pending, reload };
}
