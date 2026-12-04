import { isCanceledError, isNixApiError, type NixClient } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useEffect, useEffectEvent, useState } from 'react';

export type Load<T> =
  | { readonly status: 'loading' }
  | {
      readonly status: 'error';
      /** The offline mirror had nothing cached for this read. */
      readonly offline: boolean;
      /** Core answered 403 or 404: the person may not see this. */
      readonly forbidden: boolean;
    }
  | { readonly status: 'ready'; readonly data: T };

/** One read the page waits on, with its own loading and error state so one source failing leaves the rest. */
export function useLoad<T>(
  key: string,
  load: (client: NixClient, signal: AbortSignal) => Promise<T>,
): { readonly state: Load<T>; readonly reload: () => void; readonly set: (data: T) => void } {
  const client = useApiClient();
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
        if (!controller.signal.aborted) setSnapshot({ key, value: { status: 'ready', data } });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || isCanceledError(cause)) return;
        const api = isNixApiError(cause) ? cause : null;
        setSnapshot({
          key,
          value: {
            status: 'error',
            offline: api?.code === 'offline.unavailable',
            forbidden: api?.status === 403 || api?.status === 404,
          },
        });
      });
    return () => {
      controller.abort();
    };
  }, [client, key, reload]);
  return {
    state: snapshot?.key === key ? snapshot.value : { status: 'loading' },
    reload: () => {
      setReload((count) => count + 1);
    },
    set: (data) => {
      setSnapshot({ key, value: { status: 'ready', data } });
    },
  };
}
