import { publishNotice } from '@nix/web-foundation/lib/notices';
import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { findNixStorePost } from '@nix/sync-sqlite/webkit-driver';

const nativeWorkerUrl = '/service-worker.js?native-offline=1';
let registration: ServiceWorkerRegistration | undefined;
let registrationFailed = false;
const listeners = new Set<() => void>();
export function getWaitingWorker(): ServiceWorker | null {
  return registration?.waiting ?? null;
}
/** The current registration, once `registerServiceWorker` has resolved one - what push
 * subscribe/unsubscribe operate on rather than each re-deriving their own `navigator.serviceWorker`
 * lookup. */
export function getServiceWorkerRegistration(): ServiceWorkerRegistration | undefined {
  return registration;
}
export function subscribeToWorker(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function changed(): void {
  for (const listener of listeners) listener();
}

/** Only an activated native worker has installed the editors and viewers for offline use. */
export function getOfflineAssetStatus(): 'preparing' | 'waiting' | 'ready' | 'unavailable' {
  if (!('serviceWorker' in navigator)) return 'unavailable';
  const url = new URL(nativeWorkerUrl, globalThis.location.origin).href;
  const worker = registration?.active ?? navigator.serviceWorker.controller;
  if (worker?.scriptURL === url && worker.state === 'activated') return 'ready';
  if (registration?.waiting?.scriptURL === url) return 'waiting';
  if (
    registration?.installing?.scriptURL === url ||
    (worker?.scriptURL === url && worker.state === 'activating') ||
    (!registration && !registrationFailed)
  )
    return 'preparing';
  return 'unavailable';
}

/** Register without forcing an update into an editor that may have unsynced work. */
export function registerServiceWorker(): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  registration = undefined;
  registrationFailed = false;
  const native = findNixStorePost() !== undefined;
  const container = navigator.serviceWorker;
  let disposed = false;
  let registering = false;
  let cleanupRegistration = (): void => undefined;
  const register = (): void => {
    if (registering) return;
    registering = true;
    registrationFailed = false;
    void container
      .register(native ? nativeWorkerUrl : '/service-worker.js')
      .then((value) => {
        if (disposed) return;
        cleanupRegistration();
        registration = value;
        const watching = new AbortController();
        const found = (): void => {
          for (const worker of [value.installing, value.waiting, value.active]) {
            worker?.addEventListener('statechange', changed, { signal: watching.signal });
          }
          changed();
        };
        found();
        value.addEventListener('updatefound', found);
        const check = (): void => {
          if (document.visibilityState === 'visible' && navigator.onLine)
            void value.update().catch(() => undefined);
        };
        document.addEventListener('visibilitychange', check);
        // The installed shell keeps serving its own build until the person accepts an update, so a
        // chunk it never cached may be gone from a newer deploy. That failure is the clearest sign
        // one exists: look for it now, and the update prompt appears instead of a dead feature.
        const stale = (): void => {
          void value.update().catch(() => undefined);
          // The part that failed to load stays failed until the page runs the newer build, so
          // say so and offer the one fix, rather than leaving a dead screen to explain itself.
          publishNotice({
            key: 'build-updated',
            message: 'Nix has been updated. Reload to open this.',
            action: {
              label: 'Reload',
              onAction: () => {
                void flushPendingWork()
                  .catch(() => undefined)
                  .then(() => {
                    globalThis.location.reload();
                  });
              },
            },
          });
        };
        window.addEventListener('vite:preloadError', stale);
        cleanupRegistration = () => {
          watching.abort();
          value.removeEventListener('updatefound', found);
          document.removeEventListener('visibilitychange', check);
          window.removeEventListener('vite:preloadError', stale);
        };
      })
      .catch((error: unknown) => {
        if (disposed) return;
        registrationFailed = true;
        changed();
        console.warn('The Nix app installer could not be registered.', error);
      })
      .finally(() => {
        registering = false;
      });
  };
  // An interrupted first install can leave no registration to update on the next connection.
  const retry = (): void => {
    if (getOfflineAssetStatus() === 'unavailable') register();
  };
  if (native) {
    container.addEventListener('controllerchange', changed);
    window.addEventListener('online', retry);
  }
  if (document.readyState === 'complete') register();
  else globalThis.addEventListener('load', register, { once: true });
  return () => {
    disposed = true;
    cleanupRegistration();
    if (native) {
      container.removeEventListener('controllerchange', changed);
      window.removeEventListener('online', retry);
    }
    globalThis.removeEventListener('load', register);
  };
}
