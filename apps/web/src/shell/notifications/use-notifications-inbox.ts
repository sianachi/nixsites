import { followChanges } from '@nix/web-platform/api/change-feed';
import { AppLaunchContext } from '@nix/web-platform/api/app-launch';
import {
  isCanceledError,
  notifications,
  type NotificationDto,
  type NotificationsPageResponse,
} from '@nix/api-client';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { isAborted } from '@nix/web-foundation/lib/guards';

export interface NotificationsInboxState {
  readonly items: readonly NotificationDto[];
  readonly unread: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => void;
  readonly markRead: (id: string) => void;
  /** Hides a notification until `until`; it comes back unread. Resolves false (and restores the row) when refused. */
  readonly snooze: (id: string, until: Date) => Promise<boolean>;
  /** Brings a read or snoozed notification back as unread: the undo of `markRead` and `snooze`. */
  readonly bringBack: (id: string) => Promise<void>;
  readonly markAllRead: () => void;
  readonly reload: () => void;
  /** Registers a listener called with newly-arrived notifications (never ones merely re-read as
   * read elsewhere). Returns the unsubscribe function. */
  readonly onArrived: (listener: (arrived: readonly NotificationDto[]) => void) => () => void;
}

/** The bell and inbox share the first page and the tab's live change feed. */
export function useNotificationsInbox(): NotificationsInboxState {
  const client = useApiClient();
  const launch = use(AppLaunchContext);
  const unreadRef = useRef(0);
  const [items, setItems] = useState<readonly NotificationDto[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const revisionRef = useRef(0);
  const visiblePages = useRef(1);
  const lifetime = useRef<AbortController | null>(null);
  // A live read may reach subscribers before React commits its queued list update.
  // Track delivery here so render retries can never repeat a toast or invalidate another view.
  const received = useRef(new Set<string>());
  const listeners = useRef(new Set<(arrived: readonly NotificationDto[]) => void>());

  const mergeArrivals = useCallback((page: NotificationsPageResponse): void => {
    if (page.revision < revisionRef.current) return;
    revisionRef.current = page.revision;
    unreadRef.current = page.unread;
    setUnread(page.unread);
    // A membership change can withdraw a preview, including the last row in an inbox.
    // Use the current server window for both additions and removals.
    const arrivals = page.items.filter((entry) => !received.current.has(entry.id) && !entry.readAt);
    for (const entry of page.items) received.current.add(entry.id);
    setItems(page.items);
    setNextCursor(page.nextCursor);
    if (arrivals.length > 0) {
      for (const listener of listeners.current) listener(arrivals);
    }
  }, []);

  const load = useCallback(
    async (signal: AbortSignal, initial = false, propagate = false) => {
      setLoading(true);
      setError(null);
      try {
        const page =
          (initial ? launch?.takeInbox() : null) ??
          (await client.query(
            { ...notifications.list(), retain: false },
            { signal, forceRefresh: true },
          ));
        if (isAborted(signal) || page.revision < revisionRef.current) return;
        visiblePages.current = 1;
        received.current = new Set(page.items.map((entry) => entry.id));
        setItems(page.items);
        setUnread(page.unread);
        setNextCursor(page.nextCursor);
        revisionRef.current = page.revision;
        unreadRef.current = page.unread;
      } catch (cause) {
        if (isAborted(signal) || isCanceledError(cause)) return;
        setError('The inbox could not be loaded. Check your connection and try again.');
        if (propagate) throw cause;
      } finally {
        if (!isAborted(signal)) setLoading(false);
      }
    },
    [client, launch],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    let stop: (() => void) | undefined;
    queueMicrotask(() => {
      if (isAborted(controller.signal)) return;
      let ready = false;
      const handle = followChanges(client, {
        itemId: null,
        applied: () =>
          ready ? { revision: revisionRef.current, unread: unreadRef.current } : null,
        read: async (signal) => {
          if (!ready) {
            await load(signal, true, true);
            ready = true;
            return;
          }
          let page = await client.query(
            { ...notifications.list(), retain: false },
            { signal, forceRefresh: true },
          );
          for (let index = 1; index < visiblePages.current && page.nextCursor; index++) {
            const older = await client.query(
              { ...notifications.list({ cursor: page.nextCursor }), retain: false },
              { signal, forceRefresh: true },
            );
            if (page.revision !== older.revision) break;
            page = {
              ...page,
              items: [...page.items, ...older.items],
              nextCursor: older.nextCursor,
            };
          }
          if (!isAborted(signal)) mergeArrivals(page);
        },
        denied: () => {
          controller.abort();
          ready = false;
          unreadRef.current = 0;
          revisionRef.current = 0;
          client.cache.evict(['me', 'notifications', '', 'false']);
          received.current.clear();
          setItems([]);
          setUnread(0);
          setNextCursor(null);
          setLoading(false);
          setError('The inbox is no longer available.');
        },
      });
      stop = handle.stop;
    });
    return () => {
      controller.abort();
      stop?.();
    };
  }, [client, load, mergeArrivals]);

  function markRead(id: string): void {
    const wasUnread = items.some((entry) => entry.id === id && entry.readAt === null);
    if (wasUnread) {
      setItems((current) =>
        current.map((entry) =>
          entry.id === id && entry.readAt === null
            ? { ...entry, readAt: new Date().toISOString() }
            : entry,
        ),
      );
      setUnread((current) => Math.max(0, current - 1));
    }
    const controller = lifetime.current;
    client
      .execute(notifications.markRead(id), controller ? { signal: controller.signal } : undefined)
      .then((response) => {
        setUnread(response.unread);
      })
      .catch((cause: unknown) => {
        if (isCanceledError(cause)) return;
        // Restore this row until the next inbox update.
        if (wasUnread) {
          setItems((current) =>
            current.map((entry) => (entry.id === id ? { ...entry, readAt: null } : entry)),
          );
          setUnread((current) => current + 1);
        }
      });
  }

  async function snooze(id: string, until: Date): Promise<boolean> {
    const entry = items.find((candidate) => candidate.id === id);
    if (entry === undefined) return false;
    setItems((current) => current.filter((candidate) => candidate.id !== id));
    if (entry.readAt === null) setUnread((current) => Math.max(0, current - 1));
    try {
      const response = await client.execute(notifications.snooze(id, until.toISOString()));
      received.current.delete(id);
      setUnread(response.unread);
      return true;
    } catch (cause) {
      if (isCanceledError(cause)) return false;
      setItems((current) =>
        [...current, entry].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      );
      if (entry.readAt === null) setUnread((current) => current + 1);
      return false;
    }
  }

  async function bringBack(id: string): Promise<void> {
    const wasRead = items.some((entry) => entry.id === id && entry.readAt !== null);
    if (wasRead) {
      setItems((current) =>
        current.map((entry) => (entry.id === id ? { ...entry, readAt: null } : entry)),
      );
      setUnread((current) => current + 1);
    }
    try {
      await client.execute(notifications.snooze(id, null));
    } catch (cause) {
      if (isCanceledError(cause)) return;
    }
    // Whatever happened, the server's list is the truth.
    if (lifetime.current && !lifetime.current.signal.aborted) await load(lifetime.current.signal);
  }

  function markAllRead(): void {
    setItems((current) =>
      current.map((entry) =>
        entry.readAt === null ? { ...entry, readAt: new Date().toISOString() } : entry,
      ),
    );
    setUnread(0);
    const controller = lifetime.current;
    client
      .execute(notifications.markAllRead(), controller ? { signal: controller.signal } : undefined)
      .then((response) => {
        setUnread(response.unread);
      })
      .catch((cause: unknown) => {
        if (!isCanceledError(cause)) return;
      });
  }

  function loadMore(): void {
    const controller = lifetime.current;
    if (nextCursor === null || loadingMore || !controller || controller.signal.aborted) return;
    setLoadingMore(true);
    client
      .query(
        { ...notifications.list({ cursor: nextCursor }), retain: false },
        {
          signal: controller.signal,
          forceRefresh: true,
        },
      )
      .then((page) => {
        if (controller.signal.aborted || page.revision < revisionRef.current) return;
        visiblePages.current++;
        for (const entry of page.items) received.current.add(entry.id);
        setItems((current) => {
          const known = new Set(current.map((entry) => entry.id));
          return [...current, ...page.items.filter((entry) => !known.has(entry.id))];
        });
        setNextCursor(page.nextCursor);
        if (page.revision >= revisionRef.current) setUnread(page.unread);
      })
      .catch((cause: unknown) => {
        if (isCanceledError(cause)) return;
        setError('More notifications could not be loaded.');
      })
      .finally(() => {
        setLoadingMore(false);
      });
  }

  return {
    items,
    unread,
    loading,
    error,
    hasMore: nextCursor !== null,
    loadingMore,
    loadMore,
    markRead,
    snooze,
    bringBack,
    markAllRead,
    reload: () => {
      if (lifetime.current && !lifetime.current.signal.aborted) void load(lifetime.current.signal);
    },
    onArrived: (listener) => {
      listeners.current.add(listener);
      return () => {
        listeners.current.delete(listener);
      };
    },
  };
}
