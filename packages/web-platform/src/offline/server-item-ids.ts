import { useEffect } from 'react';
import { useMatch, useSearchParams } from 'react-router';

import { PANE_LIMIT, selectedItemParam } from '../panes/pane-params';
import { getNativeMirror } from './native-mirror';
import { coalesced, useOfflineState } from './offline-state';

/**
 * The address with every pane that still names an item by the temporary id it was created under
 * offline moved to the id the server gave it, or null when no pane does. The editor's connection
 * and a relaunch both go by the address, and the server never knew the temporary id.
 */
export async function withServerItemIds(
  params: URLSearchParams,
  resolve: (itemId: string) => Promise<string>,
): Promise<URLSearchParams | null> {
  let next: URLSearchParams | null = null;
  for (let pane = 0; pane < PANE_LIMIT; pane += 1) {
    const key = selectedItemParam(pane);
    const itemId = params.get(key);
    if (itemId === null) continue;
    const serverId = await resolve(itemId);
    if (serverId === itemId) continue;
    next ??= new URLSearchParams(params);
    next.set(key, serverId);
  }
  return next;
}

/** In the shell, keeps the open panes on server ids as queued creates are taken. */
export function useServerItemIds(): void {
  const mirror = getNativeMirror();
  const workspaceId = useMatch('/w/:workspaceId/*')?.params.workspaceId;
  const [params, setParams] = useSearchParams();
  const { lastSyncedAt, bootOffline } = useOfflineState();
  useEffect(() => {
    const store = mirror?.current();
    if (store === null || store === undefined || workspaceId === undefined) return;
    let stale = false;
    const check = (): void => {
      void withServerItemIds(params, (itemId) => store.resolveItemId(workspaceId, itemId)).then(
        (next) => {
          if (next !== null && !stale) setParams(next, { replace: true });
        },
        () => undefined,
      );
    };
    check();
    const unsubscribe = store.subscribe(coalesced(check));
    return () => {
      stale = true;
      unsubscribe();
    };
  }, [mirror, workspaceId, params, setParams, lastSyncedAt, bootOffline]);
}
