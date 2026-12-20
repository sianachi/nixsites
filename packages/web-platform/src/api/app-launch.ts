import {
  bookmarks,
  navigation,
  pets,
  principal,
  uiSettings,
  workspaceArrangement,
  type AppBootstrap,
  type NixClient,
  type NotificationsPageResponse,
  type QueryEndpoint,
  type WorkspaceOpen,
} from '@nix/api-client';
import { createContext } from 'react';

export interface AppLaunch {
  readonly load: (signal: AbortSignal) => Promise<AppBootstrap['workspaces']>;
  readonly takeWorkspace: (id: string) => WorkspaceOpen | null;
  readonly takeInbox: () => NotificationsPageResponse | null;
  readonly clear: () => void;
}
export const AppLaunchContext = createContext<AppLaunch | null>(null);

// Populate only the existing authenticated cache entries, with their normal
// invalidations and lifetime. Never put the entire bootstrap in a shared cache.
export function createLaunch(client: NixClient, selected?: string): AppLaunch {
  let initial: WorkspaceOpen | null = null;
  let inbox: NotificationsPageResponse | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  function clear(): void {
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
    initial = null;
    inbox = null;
  }
  return {
    async load(signal) {
      clear();
      const value = await client.query(navigation.bootstrap(selected), {
        signal,
        forceRefresh: true,
      });
      signal.throwIfAborted();
      const hydrate = <T>(resource: QueryEndpoint<T>, data: T) => {
        if (!resource.cacheKey) throw new Error('Missing account cache key.');
        return client.cache.read(resource.cacheKey, () => Promise.resolve(data), {
          signal,
          forceRefresh: true,
        });
      };
      await Promise.all([
        hydrate(principal.currentPrincipal(), value.principal),
        hydrate(pets.settings(), value.petSettings),
        hydrate(uiSettings.settings(), value.uiSettings),
        hydrate(workspaceArrangement.arrangement(), value.arrangement),
        value.bookmarks ? hydrate(bookmarks.listBookmarks(), value.bookmarks) : undefined,
      ]);
      signal.throwIfAborted();
      const bookmarkKey = bookmarks.listBookmarks().cacheKey;
      if (!value.bookmarks && bookmarkKey) client.cache.evict(bookmarkKey);
      initial = value.initialWorkspace;
      inbox = value.inbox;
      // A redirect, sign-out or invitation flow can mean the shell never mounts.
      timer = setTimeout(clear, 5000);
      unsubscribe = client.cache.subscribeInvalidation((key) => {
        if (!key.length || key[0] === 'workspaces' || key[0] === 'items') clear();
      });
      return value.workspaces;
    },
    takeWorkspace(id) {
      const result = initial;
      initial = null;
      return result?.workspace.id === id ? result : null;
    },
    takeInbox() {
      const result = inbox;
      inbox = null;
      return result;
    },
    clear,
  };
}
