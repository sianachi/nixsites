import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { registerPendingWork } from '@nix/web-foundation/lib/pending-work';
import { registerServiceWorker } from '../../pwa/register-service-worker';

let unregister = (): void => undefined;

afterEach(() => {
  unregister();
  unregister = () => undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function newWorker() {
  return Object.assign(new EventTarget(), { postMessage: vi.fn() });
}

type WorkerStub = ReturnType<typeof newWorker>;

function browser({
  waiting = null,
  controller = newWorker(),
}: {
  readonly waiting?: WorkerStub | null;
  readonly controller?: WorkerStub | null;
} = {}) {
  const registration = Object.assign(new EventTarget(), {
    installing: null as WorkerStub | null,
    waiting,
    update: vi.fn(() => Promise.resolve()),
  });
  const container = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn(() => Promise.resolve(registration)),
  });
  const reload = vi.fn();
  vi.stubGlobal('location', { pathname: '/w/notes', reload });
  vi.stubGlobal('navigator', {
    serviceWorker: container,
    get onLine() {
      return true;
    },
  });
  return { container, registration, reload };
}

async function start(): Promise<void> {
  vi.useFakeTimers();
  unregister = registerServiceWorker();
  globalThis.dispatchEvent(new Event('load'));
  await vi.advanceTimersByTimeAsync(0);
}

describe('the installed app lifecycle', () => {
  it('automatically applies an already waiting release after saving, even without a mounted workspace', async () => {
    const waiting = newWorker();
    const { container, reload } = browser({ waiting });
    let saved!: () => void;
    const saving = new Promise<void>((resolve) => {
      saved = resolve;
    });
    const flush = vi.fn(() => saving);
    onTestFinished(registerPendingWork(flush));

    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(flush).toHaveBeenCalledOnce();
    });
    expect(waiting.postMessage).not.toHaveBeenCalled();
    saved();
    await vi.waitFor(() => {
      expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'ACTIVATE_UPDATE' });
    });
    expect(reload).not.toHaveBeenCalled();
    container.controller = waiting;
    container.dispatchEvent(new Event('controllerchange'));
    await vi.waitFor(() => {
      expect(reload).toHaveBeenCalledOnce();
    });
  });

  it('registers the same-origin worker after the page has loaded', () => {
    const { container } = browser();
    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    expect(container.register).toHaveBeenCalledWith('/service-worker.js');
  });

  it('checks at startup and again when a lazily loaded chunk is missing', async () => {
    const { registration } = browser();
    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(registration.update).toHaveBeenCalledOnce();
    });
    window.dispatchEvent(new Event('vite:preloadError'));
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  it('finds releases while the app stays open and activates each waiting worker once', async () => {
    const { registration } = browser();
    await start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(registration.update).toHaveBeenCalledTimes(2);

    const next = newWorker();
    registration.installing = next;
    registration.dispatchEvent(new Event('updatefound'));
    expect(next.postMessage).not.toHaveBeenCalled();
    registration.installing = null;
    registration.waiting = next;
    next.dispatchEvent(new Event('statechange'));
    await vi.advanceTimersByTimeAsync(0);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(next.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'ACTIVATE_UPDATE' });
  });

  it('defers a waiting release while offline or unsynced and automatically retries', async () => {
    const waiting = newWorker();
    browser({ waiting });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const flush = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error('pending edit'));
    onTestFinished(registerPendingWork(flush));
    await start();
    expect(flush).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(flush).toHaveBeenCalledOnce();
    expect(waiting.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(waiting.postMessage).toHaveBeenCalledOnce();
  });

  it('ignores first install and waits for this tab to sync if another tab updates', async () => {
    const { container, reload } = browser({ controller: null });
    const flush = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error('pending edit'));
    onTestFinished(registerPendingWork(flush));
    await start();
    container.controller = newWorker();
    container.dispatchEvent(new Event('controllerchange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(flush).not.toHaveBeenCalled();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    container.controller = newWorker();
    container.dispatchEvent(new Event('controllerchange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(flush).not.toHaveBeenCalled();
    visible.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(flush).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).toHaveBeenCalledOnce();
    container.dispatchEvent(new Event('controllerchange'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([0, 15_000])('saves again if someone types during a %i ms save', async (delay) => {
    const { container, reload } = browser();
    const flush = vi
      .fn(() => Promise.resolve())
      .mockImplementationOnce(() => {
        window.dispatchEvent(new Event('input'));
        return new Promise<void>((resolve) => {
          window.setTimeout(resolve, delay);
        });
      });
    onTestFinished(registerPendingWork(flush));
    await start();
    container.controller = newWorker();
    container.dispatchEvent(new Event('controllerchange'));
    await vi.advanceTimersByTimeAsync(delay);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not interrupt a public form or continue checking after cleanup', async () => {
    const { container, registration, reload } = browser();
    vi.stubGlobal('location', { pathname: '/forms/public', reload });
    await start();
    container.controller = newWorker();
    container.dispatchEvent(new Event('controllerchange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    unregister();
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(registration.update).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does nothing when the browser has no service-worker support', () => {
    vi.stubGlobal('navigator', {});

    expect(() => {
      unregister = registerServiceWorker();
      globalThis.dispatchEvent(new Event('load'));
    }).not.toThrow();
  });

  it('leaves the web app usable and reports a refused registration', async () => {
    const refusal = new Error('blocked by policy');
    const register = vi.fn(() => Promise.reject(refusal));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('navigator', { serviceWorker: Object.assign(new EventTarget(), { register }) });

    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('The Nix app installer could not be registered.', refusal);
    });
  });
});
