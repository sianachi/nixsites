import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { readTrackerPages } from './read-tracker-pages';
import { habits, isNixApiError, type HabitTracker, type SetHabitInput } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type HabitLoadState = 'loading' | 'ready' | 'partial' | 'error';

export interface HabitsState {
  readonly status: HabitLoadState;
  readonly trackers: ReadonlyMap<string, HabitTracker>;
  readonly error: string | null;
  /** Bumped only by a full reload of every habit in range - never by {@link refetchHabit}. A
   * caller that must react to a whole-list reload (and not to a single habit's own refresh)
   * watches this instead of `trackers`' identity, which changes on both. */
  readonly version: number;
  /** Habit ids with a {@link refetchHabit} in flight. Totals derived from `trackers` for one of
   * these ids are stale until it clears, and a caller should say so rather than present them as
   * final. */
  readonly refreshingIds: ReadonlySet<string>;
  readonly reload: () => void;
  /** Re-reads one habit's tracker in this hook's own range and merges it in, without touching any
   * other habit or bumping {@link version}. The cheap alternative to `reload` for a write that
   * only changed one habit - a check-in's own totals, not the whole list. */
  readonly refetchHabit: (habitId: string) => Promise<string | null>;
  readonly saveHabit: (habitId: string, input: SetHabitInput) => Promise<string | null>;
  readonly saveCheckIn: (
    habitId: string,
    day: string,
    completed: boolean,
    quantity: number | null,
  ) => Promise<string | null>;
  readonly undoCheckIn: (habitId: string, day: string) => Promise<string | null>;
  readonly setStatus: (
    habitId: string,
    status: 'active' | 'paused' | 'archived',
  ) => Promise<string | null>;
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'Habit data could not be loaded.';
}

export function useHabits(habitIds: readonly string[], from: string, to: string): HabitsState {
  const client = useApiClient();
  const { workspaceId } = useWorkspace();
  const refreshes = useRef(new Map<string, number>());
  const activeRange = useRef<AbortController | null>(null);
  const writes = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    writes.current = controller;
    return () => {
      controller.abort();
    };
  }, [client]);
  const [generation, setGeneration] = useState(0);
  const [status, setLoadStatus] = useState<HabitLoadState>('loading');
  const [trackers, setTrackers] = useState<ReadonlyMap<string, HabitTracker>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [refreshingIds, setRefreshingIds] = useState<ReadonlySet<string>>(new Set());
  const ids = useMemo(() => [...new Set(habitIds)], [habitIds]);
  const reload = useCallback(() => {
    setGeneration((value) => value + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    activeRange.current = controller;
    const started = new Map(refreshes.current);
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoadStatus('loading');
      setRefreshingIds(new Set());
      setError(null);
    });
    void readTrackerPages(client, workspaceId, ids, from, to, controller.signal).then((results) => {
      if (controller.signal.aborted) return;
      const next = new Map<string, HabitTracker>();
      const failures: unknown[] = [];
      results.forEach((result, index) => {
        const id = ids[index];
        if (id === undefined || controller.signal.aborted) return;
        if (result.status === 'fulfilled') next.set(id, result.value);
        else if (!(isNixApiError(result.reason) && result.reason.code === 'habits.not_configured'))
          failures.push(result.reason);
      });
      // An individual check-in can finish while a full range read is in flight.
      // Keep that more recent result (including a removal) for the changed id.
      const changed = ids.filter((id) => started.get(id) !== refreshes.current.get(id));
      setTrackers((current) => {
        const merged = new Map(next);
        for (const id of changed) {
          const latest = current.get(id);
          if (latest) merged.set(id, latest);
          else merged.delete(id);
        }
        return merged;
      });
      setLoadStatus(failures.length === 0 ? 'ready' : next.size > 0 ? 'partial' : 'error');
      setError(failures.length === 0 ? null : messageFor(failures[0]));
    });
    return () => {
      controller.abort();
    };
  }, [client, from, generation, ids, to, workspaceId]);

  // The item's cache invalidation refreshes that tracker in each active range.
  const write = useCallback(
    async (request: Parameters<typeof client.execute>[0]) => {
      try {
        await client.execute(request, { signal: writes.current?.signal });
        return null;
      } catch (reason) {
        return messageFor(reason);
      }
    },
    [client],
  );

  const saveCheckIn = useCallback(
    (habitId: string, day: string, completed: boolean, quantity: number | null) =>
      write(habits.checkIn(habitId, day, { completed, quantity })),
    [write],
  );

  const saveHabit = useCallback(
    (habitId: string, input: SetHabitInput) => write(habits.setHabit(habitId, input)),
    [write],
  );

  const undoCheckIn = useCallback(
    (habitId: string, day: string) => write(habits.undoCheckIn(habitId, day)),
    [write],
  );

  const refetchHabit = useCallback(
    async (habitId: string): Promise<string | null> => {
      const index = (refreshes.current.get(habitId) ?? 0) + 1;
      refreshes.current.set(habitId, index);
      const signal = activeRange.current?.signal;
      const stale = () => signal?.aborted === true || refreshes.current.get(habitId) !== index;
      setRefreshingIds((current) => new Set(current).add(habitId));
      try {
        const tracker = await client.query(habits.readHabit(habitId, from, to), {
          signal,
          forceRefresh: true,
        });
        if (stale()) return null;
        setTrackers((current) => new Map(current).set(habitId, tracker));
        return null;
      } catch (reason) {
        if (stale()) return null;
        if (isNixApiError(reason) && reason.code === 'habits.not_configured') {
          setTrackers((current) => {
            const next = new Map(current);
            next.delete(habitId);
            return next;
          });
          return null;
        }
        if (isNixApiError(reason) && [401, 403, 404, 423].includes(reason.status ?? 0)) {
          setTrackers((current) => {
            const next = new Map(current);
            next.delete(habitId);
            return next;
          });
        }
        const detail = `Updated habit data could not be loaded: ${messageFor(reason)} Reload to verify the latest totals.`;
        setError(detail);
        setLoadStatus('partial');
        return detail;
      } finally {
        if (!stale())
          setRefreshingIds((current) => {
            const next = new Set(current);
            next.delete(habitId);
            return next;
          });
      }
    },
    [client, from, to],
  );

  useEffect(() => {
    return client.cache.subscribeInvalidation((prefix) => {
      const id = prefix[1];
      if (
        prefix[0] === 'items' &&
        prefix.length === 2 &&
        typeof id === 'string' &&
        ids.includes(id)
      )
        void refetchHabit(id);
    });
  }, [client, ids, refetchHabit]);

  const setStatus = useCallback(
    (habitId: string, status: 'active' | 'paused' | 'archived') =>
      write(habits.setStatus(habitId, { status })),
    [write],
  );

  return {
    status,
    trackers,
    error,
    version: generation,
    refreshingIds,
    reload,
    refetchHabit,
    saveHabit,
    saveCheckIn,
    undoCheckIn,
    setStatus,
  };
}
