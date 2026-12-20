import { handledItemRefresh } from '@nix/web-foundation/lib/item-children-changed';
import {
  navigation,
  type MyDay,
  type NixClient,
  type WorkspaceCalendar,
  type WorkspaceQueryResults,
} from '@nix/api-client';
import { createContext, use, useEffect, useMemo, useState } from 'react';
import { readerZone } from '@nix/web-collections/core/timestamps';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { dateText } from '@nix/web-views/habit-tracker/habit-days';

type Section = MyDay['unavailable'][number]['widget'];
type ListSection = Exclude<Section, 'schedule'>;
type TaskGroup = 'tasks' | 'upcoming';
type FollowTasks = (kind: TaskGroup) => void | Promise<void>;
interface DayReads {
  readonly day: string;
  readonly zone: string;
  readonly list: (kind: ListSection, signal: AbortSignal) => Promise<WorkspaceQueryResults>;
  readonly calendar: (signal: AbortSignal) => Promise<WorkspaceCalendar>;
  readonly tasksChanged: (itemId: string, kind: TaskGroup) => Promise<void>;
  readonly hasHandled: (refreshId: number | undefined) => boolean;
  readonly followTasks: (refresh: FollowTasks) => () => void;
}

export const DayReadsContext = createContext<DayReads | null>(null);

export function useDayReads(): DayReads {
  const reads = use(DayReadsContext);
  if (!reads) throw new Error('Day widgets need a workspace day.');
  return reads;
}

export function useWorkspaceDay(workspaceId: string): { now: Date; reads: DayReads } {
  const client = useApiClient();
  const [now, setNow] = useState(() => new Date());
  const day = dateText(now);
  const zone = readerZone();
  // All widgets on this page must share a request and the same invalidation listeners.
  const reads = useMemo(
    () => createDayReads(client, workspaceId, day, zone),
    [client, workspaceId, day, zone],
  );
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 60_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return { now, reads };
}

interface Reader {
  readonly kind: Section;
  readonly resolve: (data: MyDay) => void;
  readonly reject: (cause: unknown) => void;
}

// Combine the current render's reads only. Once dispatched, a later retry or
// action can request its own section without reviving the rest of the page.
export function createDayReads(
  client: NixClient,
  workspaceId: string,
  day: string,
  zone: string,
): DayReads {
  const taskListeners = new Set<FollowTasks>();
  let covered: number | undefined;
  let pending: { controller: AbortController; readers: Set<Reader> } | null = null;
  const read = async (kind: Section, signal: AbortSignal): Promise<MyDay> => {
    signal.throwIfAborted();
    if (!pending) {
      const batch = { controller: new AbortController(), readers: new Set<Reader>() };
      pending = batch;
      queueMicrotask(() => {
        if (pending === batch) pending = null;
        if (batch.readers.size === 0) return;
        const kinds = [...batch.readers].map((reader) => reader.kind);
        void client
          .query(navigation.myDay(workspaceId, day, zone, kinds), {
            signal: batch.controller.signal,
            forceRefresh: true,
          })
          .then((result) => {
            for (const reader of batch.readers) reader.resolve(result);
          })
          .catch((cause: unknown) => {
            for (const reader of batch.readers) reader.reject(cause);
          });
      });
    }
    const batch = pending;
    let remove: (() => void) | undefined;
    try {
      const result = await new Promise<MyDay>((resolve, reject) => {
        const reader: Reader = { kind, resolve, reject };
        const cancel = (): void => {
          batch.readers.delete(reader);
          reject(new DOMException('Cancelled', 'AbortError'));
          if (batch.readers.size === 0) {
            if (pending === batch) pending = null;
            batch.controller.abort();
          }
        };
        batch.readers.add(reader);
        signal.addEventListener('abort', cancel, { once: true });
        remove = () => {
          signal.removeEventListener('abort', cancel);
          batch.readers.delete(reader);
        };
      });
      signal.throwIfAborted();
      const failure = result.unavailable.find((entry) => entry.widget === kind);
      if (failure) {
        throw new Error(
          failure.code === 'query.too_many_in_flight'
            ? 'Too many queries are running. Try again in a moment.'
            : 'This widget could not be loaded. Try again.',
        );
      }
      return result;
    } finally {
      remove?.();
    }
  };

  return {
    day,
    zone,
    async list(kind, signal) {
      const rows = (await read(kind, signal))[kind];
      if (!rows) throw new Error('Missing list.');
      return rows;
    },
    async calendar(signal) {
      const calendar = (await read('schedule', signal)).schedule;
      if (!calendar) throw new Error('Missing schedule.');
      return calendar;
    },
    async tasksChanged(itemId, kind) {
      covered = handledItemRefresh(workspaceId, itemId, covered);
      await Promise.all([...taskListeners].map((refresh) => Promise.resolve(refresh(kind))));
    },
    hasHandled: (refreshId) => refreshId !== undefined && refreshId === covered,
    followTasks: (refresh) => {
      taskListeners.add(refresh);
      return () => {
        taskListeners.delete(refresh);
      };
    },
  };
}
