import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';

const CHECK_INTERVAL = 5 * 60_000;
const RETRY_INTERVAL = 10_000;

let registration: ServiceWorkerRegistration | undefined;

/** Push subscriptions use the same registration as the installed app. */
export function getServiceWorkerRegistration(): ServiceWorkerRegistration | undefined {
  return registration;
}

/** Run before the workspace mounts so even an incompatible cached client can recover. */
export function registerServiceWorker(): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  registration = undefined;
  const container = navigator.serviceWorker;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let controller = container.controller;
  let requested: ServiceWorker | null = null;
  let needsReload = false;
  let saving = false;
  let lastInput = -Infinity;
  let retry: number | undefined;
  let interval: number | undefined;

  const online = (): boolean =>
    !signal.aborted && document.visibilityState === 'visible' && navigator.onLine;

  function retryLater(): void {
    window.clearTimeout(retry);
    if (!signal.aborted) retry = window.setTimeout(resume, RETRY_INTERVAL);
  }

  // No reloads in public forms, sign-in or the in-memory demo. Recheck after saving
  // because the route or the draft may change while awaiting a server acknowledgement.
  function ready(inputAtStart = lastInput): boolean {
    if (!online() || !/^\/(?:$|(?:w|workspaces|launch)(?:\/|$))/.test(globalThis.location.pathname))
      return false;
    if (
      lastInput !== inputAtStart ||
      performance.now() - lastInput < RETRY_INTERVAL ||
      document.activeElement?.matches('input, textarea, select')
    ) {
      retryLater();
      return false;
    }
    return true;
  }
  window.addEventListener(
    'input',
    () => {
      lastInput = performance.now();
    },
    { capture: true, signal },
  );

  async function apply(): Promise<void> {
    const waiting = registration?.waiting;
    if (saving || (!needsReload && (!waiting || requested === waiting)) || !ready()) return;
    const inputAtStart = lastInput;
    saving = true;
    try {
      await flushPendingWork();
    } catch {
      // An editor can still be reconnecting or waiting for acknowledgement from Core.
      retryLater();
      return;
    } finally {
      saving = false;
    }
    if (!ready(inputAtStart)) return;
    if (needsReload) {
      needsReload = false;
      globalThis.location.reload();
    } else if (waiting && waiting === registration?.waiting) {
      requested = waiting;
      waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
    }
  }

  function resume(): void {
    void apply();
  }

  // The first claim only brings a new installation under control. A replacement can be
  // activated by any tab, so each tab must independently save again before reloading.
  container.addEventListener(
    'controllerchange',
    () => {
      const previous = controller;
      controller = container.controller;
      if (previous && controller && previous !== controller) {
        needsReload = true;
        resume();
      }
    },
    { signal },
  );

  function check(): void {
    if (!online() || !registration) return;
    if (needsReload || registration.waiting) resume();
    else if (!registration.installing) void registration.update().catch(() => undefined);
  }

  function register(): void {
    void container
      .register('/service-worker.js')
      .then((value) => {
        if (signal.aborted) return;
        registration = value;
        const watch = (): void => {
          value.installing?.addEventListener('statechange', resume, { signal });
        };
        value.addEventListener('updatefound', watch, { signal });
        watch();
        document.addEventListener('visibilitychange', check, { signal });
        window.addEventListener('online', check, { signal });
        window.addEventListener('vite:preloadError', check, { signal });
        interval = window.setInterval(check, CHECK_INTERVAL);
        check();
      })
      .catch((error: unknown) => {
        if (!signal.aborted) console.warn('The Nix app installer could not be registered.', error);
      });
  }
  if (document.readyState === 'complete') register();
  else globalThis.addEventListener('load', register, { once: true, signal });
  return () => {
    lifetime.abort();
    window.clearInterval(interval);
    window.clearTimeout(retry);
  };
}
