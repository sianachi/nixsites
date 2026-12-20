import type { NixClient, QueryEndpoint } from '@nix/api-client';

interface Selection<T> {
  readonly id: string;
  readonly transfer: (signal: AbortSignal) => Promise<T>;
  readonly cancel: () => void;
}

// Hand one confirmed click, including a refusal, to the matching destination.
// The destination takes ownership of cancellation when its first reader mounts.
export function createSelection<T>(resource: (id: string) => QueryEndpoint<T>): {
  readonly begin: (client: NixClient, id: string) => void;
  readonly cancel: (client: NixClient) => void;
  readonly read: (client: NixClient, id: string, signal: AbortSignal) => Promise<T>;
} {
  const selections = new WeakMap<NixClient, Selection<T>>();

  function cancelSelection(client: NixClient): void {
    selections.get(client)?.cancel();
  }

  function begin(client: NixClient, id: string): void {
    if (selections.get(client)?.id === id) return;
    cancelSelection(client);
    const controller = new AbortController();
    const abort = (): void => {
      controller.abort();
    };
    const promise = client.query(resource(id), {
      signal: controller.signal,
      forceRefresh: true,
    });
    // A failed response also belongs to the destination. A cancelled transition may
    // have no consumer left to observe it.
    void promise.catch(() => undefined);
    const release = (): void => {
      clearTimeout(timer);
      unsubscribe();
      selections.delete(client);
    };
    const cancel = (): void => {
      release();
      abort();
    };
    const timer = setTimeout(cancel, 1000);
    const unsubscribe = client.cache.subscribeInvalidation((prefix) => {
      if (
        !prefix.length ||
        prefix[0] === 'workspaces' ||
        prefix[0] === 'items' ||
        prefix.includes(id)
      )
        cancel();
    });
    selections.set(client, {
      id,
      cancel,
      transfer(signal) {
        release();
        signal.addEventListener('abort', abort, { once: true });
        return promise.finally(() => {
          signal.removeEventListener('abort', abort);
        });
      },
    });
  }

  function read(client: NixClient, id: string, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const current = selections.get(client);
    if (current?.id === id) return current.transfer(signal);
    return client.query(resource(id), { signal, forceRefresh: true });
  }
  return { begin, cancel: cancelSelection, read };
}
