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
  const lifetime = useRef<AbortController | null>(null);
  const listeners = useRef(new Set<(arrived: readonly NotificationDto[]) => void>());

  const mergeArrivals = useCallback((page: NotificationsPageResponse): void => {
    if (page.revision < revisionRef.current) return;
    revisionRef.current = page.revision;
    unreadRef.current = page.unread;
    setUnread(page.unread);
    if (page.items.length === 0) return;
    setItems((current) => {
      const knownIds = new Set(current.map((entry) => entry.id));
      const arrivals = page.items.filter((entry) => !knownIds.has(entry.id));
      const byId = new Map(page.items.map((entry) => [entry.id, entry]));
      const reconciled = current.map((entry) => byId.get(entry.id) ?? entry);
      if (arrivals.length === 0) return reconciled;
      for (const listener of listeners.current) listener(arrivals);
      return [...arrivals, ...reconciled];
    });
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
          const page = await client.query(
            { ...notifications.list(), retain: false },
            { signal, forceRefresh: true },
          );
          if (!isAborted(signal)) mergeArrivals(page);
        },
        denied: () => {
          controller.abort();
          ready = false;
          unreadRef.current = 0;
          revisionRef.current = 0;
          client.cache.evict(['me', 'notifications', '', 'false']);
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
        if (controller.signal.aborted) return;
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
