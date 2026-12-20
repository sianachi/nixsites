import { useItemOpening } from '@nix/web-platform/api/item-opening';
import {
  isCanceledError,
  isNixApiError,
  references,
  type Backlink,
  type NixClient,
} from '@nix/api-client';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';

/**
 * What points at an item.
 *
 * Uses the configured `NixClient` so the panel shares the application's authentication,
 * cancellation, error mapping and response parsing path.
 *
 * **Every state the panel renders is represented separately**, because the panel renders them
 * separately. Loading is not empty, and a failed request is not an item nothing points at -
 * collapsing them is how somebody concludes their links are broken when the network hiccupped.
 */

export type BacklinksStatus = 'loading' | 'ready' | 'error';

export interface Backlinks {
  readonly status: BacklinksStatus;
  readonly backlinks: readonly Backlink[];

  /**
   * Whether the server's ceiling was reached, so the panel can say "the first twenty-five" rather
   * than implying it has shown everything.
   */
  readonly truncated: boolean;

  /** Whether `backlinks` is the last list fetched, shown because the fresh read failed. */
  readonly stale: boolean;

  /** Asks again, for the control a failed read offers. */
  readonly retry: () => void;
}

/** One completed read, tagged with the request it answers. */
interface BacklinksAnswer {
  readonly request: string;
  readonly backlinks: readonly Backlink[];
  readonly truncated: boolean;
  readonly failed: boolean;
  readonly stale: boolean;
}

/** The last list fetched per item, so an offline panel shows it instead of an error. */
const lastRead = new Map<string, { backlinks: readonly Backlink[]; truncated: boolean }>();

/** One empty array, so "nothing points here" does not change identity on every render. */
const NONE: readonly Backlink[] = [];

/** For tests: the cache outlives a render by design. */
export function resetBacklinksCache(): void {
  lastRead.clear();
}

export function useBacklinks(itemId: string | null): Backlinks {
  const client = useApiClient();
  const [answer, setAnswer] = useState<BacklinksAnswer | null>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setAttempt((previous) => previous + 1);
  }, []);

  // Which read the state below would have to be an answer to. Anything else is stale, which is
  // what makes "loading" a derived fact rather than a flag an effect has to set - and setting one
  // synchronously in an effect is a cascading render for something the render already knew.
  const request = `${itemId ?? ''}:${String(attempt)}`;
  const current = answer !== null && answer.request === request ? answer : null;

  useEffect(() => {
    if (itemId === null) {
      return;
    }

    const controller = new AbortController();

    // A box rather than a bare flag: narrowing would let the second read of a plain boolean be
    // elided, which is the bug `use-item-properties.ts` documents at length.
    const live = { current: true };

    void (async () => {
      try {
        const parsed = await client.query(references.listBacklinks(itemId), {
          signal: controller.signal,
        });
        if (!live.current) {
          return;
        }

        publish(client, itemId, parsed.backlinks.length);
        lastRead.set(itemId, { backlinks: parsed.backlinks, truncated: parsed.truncated });
        setAnswer({
          request,
          backlinks: parsed.backlinks,
          truncated: parsed.truncated,
          failed: false,
          stale: false,
        });
      } catch (cause) {
        if (controller.signal.aborted || !live.current || isCanceledError(cause)) {
          return;
        }

        console.warn('The backlinks read failed.', cause);
        if (isNixApiError(cause) && [401, 403, 404, 423].includes(cause.status ?? 0)) {
          lastRead.delete(itemId);
          publish(client, itemId, 0);
        }
        const last = lastRead.get(itemId);
        setAnswer({
          request,
          backlinks: last?.backlinks ?? NONE,
          truncated: last?.truncated ?? false,
          failed: last === undefined,
          stale: last !== undefined,
        });
      }
    })();

    return () => {
      live.current = false;
      controller.abort();
    };
  }, [client, itemId, request]);

  return {
    status: current === null ? 'loading' : current.failed ? 'error' : 'ready',
    backlinks: current?.backlinks ?? NONE,
    truncated: current?.truncated ?? false,
    stale: current?.stale ?? false,
    retry,
  };
}

// The status bar is outside the pane. Keep just the count while the pane
// is open, even if focus moves between two panes showing the same item.
interface VisibleCounts {
  readonly counts: Map<string, { count: number; owners: number }>;
  readonly listeners: Set<() => void>;
}

const active = new WeakMap<NixClient, VisibleCounts>();
function publish(client: NixClient, id: string, count: number): void {
  const current = active.get(client);
  const entry = current?.counts.get(id);
  if (!current || !entry || entry.count === count) return;
  entry.count = count;
  current.listeners.forEach((listener) => {
    listener();
  });
}

function countsFor(client: NixClient): VisibleCounts {
  const current = active.get(client) ?? {
    counts: new Map<string, { count: number; owners: number }>(),
    listeners: new Set<() => void>(),
  };
  active.set(client, current);
  return current;
}

export function useVisibleBacklinks(itemId: string, state: 'loading' | 'open' | 'closed'): void {
  const client = useApiClient();
  const opening = useItemOpening(itemId);
  useEffect(() => {
    if (!opening || state === 'loading') return;
    if (state === 'closed') {
      opening.discard();
      return;
    }
    const { counts, listeners } = countsFor(client);
    const entry = counts.get(itemId) ?? { count: 0, owners: 0 };
    entry.owners++;
    counts.set(itemId, entry);
    const initial = opening.takeBacklinks();
    const controller = new AbortController();
    if (initial !== null) publish(client, itemId, initial);
    else {
      // A successful unlock can make a previously withheld count available.
      void client
        .query(references.listBacklinks(itemId), { signal: controller.signal, forceRefresh: true })
        .then((result) => {
          if (!controller.signal.aborted) publish(client, itemId, result.backlinks.length);
        })
        .catch(() => undefined);
    }
    return () => {
      controller.abort();
      if (--entry.owners === 0) {
        counts.delete(itemId);
        listeners.forEach((listener) => {
          listener();
        });
      }
    };
  }, [client, itemId, opening, state]);
}

export function useBacklinkCount(itemId: string | null, visible: boolean): number {
  const client = useApiClient();
  const subscribe = useCallback(
    (listener: () => void) => {
      const { listeners } = countsFor(client);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    [client],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!visible || itemId === null) return 0;
      return active.get(client)?.counts.get(itemId)?.count ?? 0;
    },
    () => 0,
  );
}
