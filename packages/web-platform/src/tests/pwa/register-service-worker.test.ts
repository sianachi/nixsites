import { afterEach, describe, expect, it, vi } from 'vitest';

import { onNotice } from '@nix/web-foundation/lib/notices';
import {
  getOfflineAssetStatus,
  registerServiceWorker,
  subscribeToWorker,
} from '../../pwa/register-service-worker';

let unregister = (): void => undefined;

afterEach(() => {
  unregister();
  unregister = () => undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the installed app lifecycle', () => {
  it('registers the same-origin worker after the page has loaded', async () => {
    const register = vi.fn(() =>
      Promise.resolve({
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        update: vi.fn(() => Promise.resolve()),
      }),
    );
    vi.stubGlobal('navigator', { serviceWorker: { register } });

    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));

    await vi.waitFor(() => {
      expect(register).toHaveBeenCalledWith('/service-worker.js');
    });
  });

  it('uses the native store bridge to select and track the offline editors and viewers', async () => {
    const url = new URL('/service-worker.js?native-offline=1', location.origin).href;
    const candidate = Object.assign(new EventTarget(), { state: 'installing', scriptURL: url });
    const browserWorker = Object.assign(new EventTarget(), {
      state: 'activated',
      scriptURL: new URL('/service-worker.js', location.origin).href,
    });
    const value = new (class extends EventTarget {
      active = browserWorker;
      installing: typeof candidate | null = candidate;
      waiting: typeof candidate | null = null;
    })();
    const register = vi.fn(() => Promise.resolve(value));
    const container = Object.assign(new EventTarget(), { register, controller: browserWorker });
    vi.stubGlobal('navigator', { serviceWorker: container });
    vi.stubGlobal('webkit', { messageHandlers: { nixStore: { postMessage: vi.fn() } } });

    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(register).toHaveBeenCalledWith('/service-worker.js?native-offline=1');
    });
    await Promise.resolve();
    expect(getOfflineAssetStatus()).toBe('preparing');
    const statuses: string[] = [];
    const stop = subscribeToWorker(() => statuses.push(getOfflineAssetStatus()));
    value.installing = null;
    value.waiting = candidate;
    candidate.state = 'installed';
    candidate.dispatchEvent(new Event('statechange'));
    value.waiting = null;
    value.active = candidate;
    candidate.state = 'activated';
    candidate.dispatchEvent(new Event('statechange'));
    stop();
    expect(statuses).toEqual(['waiting', 'ready']);
  });

  it('recognizes a native worker that already controls an offline relaunch', async () => {
    const worker = {
      state: 'activated',
      scriptURL: new URL('/service-worker.js?native-offline=1', location.origin).href,
    };
    const container = Object.assign(new EventTarget(), {
      register: () => Promise.reject(new TypeError('No connection')),
      controller: worker,
    });
    vi.stubGlobal('navigator', { serviceWorker: container });
    vi.stubGlobal('webkit', { messageHandlers: { nixStore: { postMessage: vi.fn() } } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });
    expect(getOfflineAssetStatus()).toBe('ready');
  });

  it('retries a failed native install on reconnect and waits for activation', async () => {
    const candidate = Object.assign(new EventTarget(), {
      state: 'installing',
      scriptURL: new URL('/service-worker.js?native-offline=1', location.origin).href,
    });
    const value = Object.assign(new EventTarget(), { active: null, installing: candidate });
    const register = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('No connection'))
      .mockResolvedValue(value);
    vi.stubGlobal('navigator', { serviceWorker: Object.assign(new EventTarget(), { register }) });
    vi.stubGlobal('webkit', { messageHandlers: { nixStore: { postMessage: vi.fn() } } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });
    expect(getOfflineAssetStatus()).toBe('unavailable');
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => {
      expect(getOfflineAssetStatus()).toBe('preparing');
    });
    expect(register).toHaveBeenCalledTimes(2);
  });

  it('looks for a newer build when a lazily loaded chunk is missing', async () => {
    const update = vi.fn(() => Promise.resolve());
    const register = vi.fn(() =>
      Promise.resolve({ addEventListener: vi.fn(), removeEventListener: vi.fn(), update }),
    );
    vi.stubGlobal('navigator', { serviceWorker: { register } });

    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(register).toHaveBeenCalled();
    });
    await Promise.resolve();
    const notices: { message: string; action?: { label: string } }[] = [];
    const stop = onNotice((notice) => notices.push(notice));
    window.dispatchEvent(new Event('vite:preloadError'));
    stop();

    expect(update).toHaveBeenCalledOnce();
    expect(notices).toEqual([
      expect.objectContaining({
        message: 'Nix has been updated. Reload to open this.',
        action: expect.objectContaining({ label: 'Reload' }) as unknown,
      }),
    ]);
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
    vi.stubGlobal('navigator', { serviceWorker: { register } });

    unregister = registerServiceWorker();
    globalThis.dispatchEvent(new Event('load'));

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('The Nix app installer could not be registered.', refusal);
    });
  });
});
