import { isCanceledError, isNixApiError, NixErrorKind, type NixClient } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useEffect, useEffectEvent, useState } from 'react';

export type Load<T> =
  | { readonly status: 'loading' }
  | {
      readonly status: 'error';
      /** Core answered 403 or 404: the person may not see this. */
      readonly forbidden: boolean;
    }
  | { readonly status: 'ready'; readonly data: T; readonly reconnecting?: boolean };

/** One read the page waits on, with its own loading and error state so one source failing leaves the rest. */
export function useLoad<T>(
  key: string,
  load: (client: NixClient, signal: AbortSignal) => Promise<T>,
  options?: {
    readonly merge?: (previous: T, incoming: T) => T;
    /** Only for views that keep polling and show when the connection is interrupted. */
    readonly keepOnDisconnect?: boolean;
  },
): {
  readonly state: Load<T>;
  readonly reload: () => void;
  readonly set: (data: T) => void;
  readonly update: (change: (current: T) => T) => void;
} {
  const client = useApiClient();
  const { merge, keepOnDisconnect } = options ?? {};
  const [snapshot, setSnapshot] = useState<{
    readonly key: string;
    readonly value: Load<T>;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const run = useEffectEvent(load);
  useEffect(() => {
    const controller = new AbortController();
    run(client, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setSnapshot((current) => {
          const next =
            merge && current?.key === key && current.value.status === 'ready'
              ? merge(current.value.data, data)
              : data;
          return { key, value: { status: 'ready', data: next } };
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || isCanceledError(cause)) return;
        const api = isNixApiError(cause) ? cause : null;
        const disconnected =
          api?.kind === NixErrorKind.Network || api?.kind === NixErrorKind.Timeout;
        setSnapshot((current) => {
          if (
            keepOnDisconnect &&
            disconnected &&
            current?.key === key &&
            current.value.status === 'ready'
          ) {
            return { key, value: { ...current.value, reconnecting: true } };
          }
          return {
            key,
            value: {
              status: 'error',
              forbidden: api?.status === 403 || api?.status === 404,
            },
          };
        });
      });
    return () => {
      controller.abort();
    };
  }, [client, key, reload, merge, keepOnDisconnect]);
  return {
    state: snapshot?.key === key ? snapshot.value : { status: 'loading' },
    reload: () => {
      setReload((count) => count + 1);
    },
    update: (change) => {
      setSnapshot((current) => {
        if (current?.key !== key || current.value.status !== 'ready') return current;
        return { key, value: { ...current.value, data: change(current.value.data) } };
      });
    },
    set: (data) => {
      setSnapshot({ key, value: { status: 'ready', data } });
    },
  };
}
