import { useDayReads } from './day-reads';
import { isCanceledError, type WorkspaceQueryResults } from '@nix/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { onItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';

/** Core filters the workspace before spending the result limit. */
export function useProductivityItems(kind: 'habits' | 'tasks' | 'upcoming'): {
  readonly results: WorkspaceQueryResults | null;
  readonly error: string | null;
  readonly pending: boolean;
  readonly reload: () => Promise<void>;
} {
  const { workspaceId } = useWorkspace();
  const shared = useDayReads();
  const [loaded, setLoaded] = useState<{ scope: string; results: WorkspaceQueryResults } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const active = useRef<AbortController | null>(null);
  const scope = `${workspaceId}:${kind}:${shared.day}:${shared.zone}`;

  const reload = useCallback(async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(null);
    try {
      const results = await shared.list(kind, controller.signal);
      if (!controller.signal.aborted) setLoaded({ scope, results });
    } catch (reason) {
      if (controller.signal.aborted || isCanceledError(reason)) return;
      setLoaded(null);
      setError(reason instanceof Error ? reason.message : 'These items could not be loaded.');
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }, [scope, kind, shared]);

  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) void reload();
    });
    const leave = shared.followTasks((changed) => {
      if (changed === kind) return reload();
    });
    const unsubscribe = onItemChildrenChanged((change) => {
      if (change.workspaceId === workspaceId && !shared.hasHandled(change.refreshId)) void reload();
    });
    return () => {
      live = false;
      active.current?.abort();
      unsubscribe();
      leave();
    };
  }, [kind, reload, workspaceId, shared]);

  const results = loaded?.scope === scope ? loaded.results : null;
  return { results, error, pending, reload };
}
