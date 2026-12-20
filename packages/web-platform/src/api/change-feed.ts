import { isNixApiError, navigation, type ChangeRequest, type NixClient } from '@nix/api-client';
import { isAborted } from '@nix/web-foundation/lib/guards';

interface Cursor {
  readonly revision: number;
  readonly unread?: number;
}
interface Subscription {
  readonly itemId: string | null;
  readonly applied: () => Cursor | null;
  readonly read: (signal: AbortSignal) => Promise<void>;
  readonly denied: (reason?: unknown, snapshotRefused?: boolean) => void;
}

interface Handle {
  readonly stop: () => void;
  readonly refresh: (revision?: number) => void;
}

interface Active extends Handle {
  readonly source: Subscription;
  readonly refuse: Subscription['denied'];
}

// A client is created for one signed-in session. Only the last applied cursor
// survives reconnects, never a token, snapshot or permission decision.
const owners = new WeakMap<NixClient, ChangeFeed>();
const terminal = new Set([400, 401, 403, 404, 405, 409, 413, 422, 423, 501]);

function retry(failures: number, cause?: unknown): number {
  const floor = isNixApiError(cause) ? (cause.retryAfterSeconds ?? 0) * 1000 : 0;
  return Math.max(floor, Math.min(25_000, 500 * 2 ** Math.min(6, failures))) + Math.random() * 500;
}

class ChangeFeed {
  private readonly entries = new Map<string | null, Active>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private controller: AbortController | undefined;
  private connectBy: number | undefined;
  private failures = 0;

  constructor(private readonly client: NixClient) {
    document.addEventListener('visibilitychange', this.replace);
    window.addEventListener('online', this.replace);
    window.addEventListener('offline', this.replace);
  }

  subscribe(source: Subscription): Handle {
    const { itemId } = source;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let queued = false;
    // An invalidation may arrive during the awaited snapshot.
    const needsAnotherRead = (): boolean => queued;
    let reading = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let latest = -1;
    let failures = 0;

    // At most one snapshot in flight plus a dirty bit. A failed or stale read
    // cannot advance the cursor used on the next connection.
    const read = async (): Promise<void> => {
      if (isAborted(signal) || reading) return;
      const first = source.applied() === null;
      reading = true;
      queued = false;
      try {
        await source.read(signal);
        if (isAborted(signal)) return;
        const applied = source.applied();
        if (applied === null || (applied.revision < latest && !needsAnotherRead()))
          throw new Error('Snapshot has not caught up.');
        failures = 0;
        if (first) this.replace();
      } catch (cause) {
        if (isAborted(signal)) return;
        if (isNixApiError(cause) && cause.status !== undefined && terminal.has(cause.status)) {
          if (cause.status === 401) this.refuseAll(cause);
          else entry.refuse(cause, true);
          return;
        }
        retryTimer = setTimeout(
          () => {
            void read();
          },
          retry(failures++, cause),
        );
        return;
      } finally {
        reading = false;
      }
      if (needsAnotherRead()) void read();
    };

    const close = (): void => {
      clearTimeout(retryTimer);
      lifetime.abort();
      if (this.entries.get(itemId) === entry) {
        this.entries.delete(itemId);
        this.replace();
      }
    };

    const entry: Active = {
      source,
      refresh: (revision) => {
        if (isAborted(signal)) return;
        if (revision !== undefined) {
          if (itemId !== null && revision <= (source.applied()?.revision ?? -1)) return;
          latest = Math.max(latest, revision);
        }
        clearTimeout(retryTimer);
        if (reading) queued = true;
        else void read();
      },
      stop: close,
      refuse: (reason, snapshotRefused) => {
        close();
        source.denied(reason, snapshotRefused);
      },
    };
    this.entries.set(itemId, entry);
    if (source.applied() === null) entry.refresh();
    else this.replace();
    return entry;
  }

  private readonly replace = (event?: Event): void => {
    clearTimeout(this.timer);
    this.controller?.abort();
    if (this.entries.size === 0) {
      document.removeEventListener('visibilitychange', this.replace);
      window.removeEventListener('online', this.replace);
      window.removeEventListener('offline', this.replace);
      owners.delete(this.client);
      return;
    }
    if (document.visibilityState === 'hidden' || !navigator.onLine) {
      this.connectBy = undefined;
      return;
    }
    // Unsubscribe immediately. Let the reader move through several notes without
    // starting a transaction for each transient selection. Bound the gap even when
    // the user keeps moving. Resuming a tab or going online skips the longer delay.
    const now = Date.now();
    this.connectBy ??= now + 1000;
    const switching = !event && this.controller && this.request().comments.length > 0;
    this.schedule(Math.max(0, Math.min(switching ? 400 : 180, this.connectBy - now)));
  };

  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.connectBy = undefined;
      this.controller = new AbortController();
      void this.follow(this.controller.signal);
    }, ms);
  }

  private request(): ChangeRequest {
    const inbox = this.entries.get(null)?.source.applied();
    const comments: ChangeRequest['comments'] = [];
    for (const [itemId, entry] of this.entries) {
      const cursor = entry.source.applied();
      if (itemId !== null && cursor) comments.push({ itemId, revision: cursor.revision });
    }
    return { inbox: inbox?.revision ?? null, unread: inbox?.unread ?? null, comments };
  }

  private refuseAll(reason?: unknown): void {
    for (const entry of [...this.entries.values()]) entry.refuse(reason);
  }

  private async follow(signal: AbortSignal): Promise<void> {
    const request = this.request();
    if (request.inbox === null && request.comments.length === 0) return;
    let failure: unknown;
    try {
      for await (const frame of navigation.changeFrames(this.client, request, signal)) {
        if (isAborted(signal)) return;
        if (frame.state === 'renew') break;
        if (frame.state === 'ended') {
          this.refuseAll();
          return;
        }
        this.failures = 0;
        if (frame.inbox !== null) this.entries.get(null)?.refresh(frame.inbox);
        for (const change of frame.comments)
          this.entries.get(change.itemId)?.refresh(change.revision);
        for (const id of frame.denied) this.entries.get(id)?.refuse();
      }
    } catch (cause) {
      if (isAborted(signal)) return;
      if (isNixApiError(cause)) {
        if (cause.status !== undefined && terminal.has(cause.status)) {
          this.refuseAll(cause);
          return;
        }
      }
      failure = cause;
    }
    if (!isAborted(signal)) this.schedule(retry(this.failures++, failure));
  }
}

export function followChanges(client: NixClient, source: Subscription): Handle {
  const owner = owners.get(client) ?? new ChangeFeed(client);
  owners.set(client, owner);
  return owner.subscribe(source);
}
