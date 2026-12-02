import * as bodies from '@nix/web-foundation/lib/body-cache';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '../../auth/auth-provider';
import { getNativeMirror, setNativeMirror, type NativeMirror } from '../../offline/native-mirror';
import { getOfflineState, setOfflineState } from '../../offline/offline-state';

// The iOS shell: the offline paths of the provider only exist there.
vi.mock('../../pwa/install-nix', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  inNativeShell: true,
}));

const MARKER = 'nix.logout-pending';
const stored = { profile: { subject: 'person-1', name: 'Stored Person', email: null } };

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
const signedIn = (name = 'Stored Person', mode = 'oidc'): Response =>
  json({
    authenticated: true,
    configured: true,
    profile: { subject: 'person-1', name },
    mode,
    accessToken: 'token',
    expiresAt: '2099-01-01T00:00:00+00:00',
  });

function fakeMirror(initial: typeof stored | null, wiped = true) {
  let session = initial;
  const wipe = vi.fn(() => {
    if (wiped) session = null;
    return Promise.resolve(wiped);
  });
  const mirror = {
    wipe,
    // Nothing unsent: an ended session wipes, as a sign-out does.
    expire: () => wipe().then((done) => (done ? 'wiped' : 'failed')),
    current: () => ({}),
    openStored: () => Promise.resolve(session === null ? null : {}),
    session: () => Promise.resolve(session),
  };
  setNativeMirror(mirror as unknown as NativeMirror);
  return wipe;
}

function Harness() {
  const status = useSessionStore((state) => state.status);
  const auth = useAuth();
  return (
    <div>
      <output>{status}</output>
      <span>{auth.mode}</span>
      <button type="button" onClick={() => void auth.signOut()}>
        Sign out
      </button>
    </div>
  );
}
const mount = () =>
  render(
    <AuthProvider>
      <Harness />
    </AuthProvider>,
  );
const urls = (fetch: ReturnType<typeof vi.fn>): string[] =>
  fetch.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  localStorage.clear();
  useSessionStore.setState({ status: 'unknown', profile: null, error: null });
  setOfflineState({ bootOffline: false, networkDown: false });
  vi.spyOn(bodies, 'sealAccountBodies').mockResolvedValue(undefined);
  vi.spyOn(bodies, 'openBodyCache').mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  setNativeMirror(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the shell without a network', () => {
  it.each([
    () =>
      new Response('<html>Connect to Wi-Fi</html>', { headers: { 'content-type': 'text/html' } }),
    () => Response.json({ portal: true }),
  ])('opens the synced copy when a gateway answers the initial session check', async (gateway) => {
    const wipe = fakeMirror(stored);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(gateway()));
    mount();
    await screen.findByText('authenticated');
    expect(getOfflineState().bootOffline).toBe(true);
    expect(wipe).not.toHaveBeenCalled();
  });

  it('opens signed in on the synced copy when Core cannot be reached and a profile is stored', async () => {
    fakeMirror(stored);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
    mount();
    await screen.findByText('authenticated');
    expect(getOfflineState().bootOffline).toBe(true);
    expect(useSessionStore.getState().profile?.subject).toBe('person-1');
  });

  it('shows the unreachable screen state when there is no stored profile', async () => {
    fakeMirror(null);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
    mount();
    await screen.findByText('unreachable');
    expect(getOfflineState().bootOffline).toBe(false);
  });

  it('never opens the copy on a 401, which closes the session instead', async () => {
    fakeMirror(stored);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({}, 401)));
    mount();
    await screen.findByText('failed');
    expect(getOfflineState().bootOffline).toBe(false);
    expect(useSessionStore.getState().profile).toBeNull();
  });
});

describe('an online launch that the server refuses', () => {
  const anonymous = (): Response =>
    json({
      authenticated: false,
      configured: true,
      profile: null,
      accessToken: null,
      expiresAt: null,
    });

  it.each([401, 403])(
    'wipes the copy on a %i, and the next offline launch does not open it',
    async (status) => {
      const wipe = fakeMirror(stored);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({}, status)));
      mount();
      await screen.findByText('failed');
      expect(wipe).toHaveBeenCalledTimes(1);
      cleanup();
      useSessionStore.setState({ status: 'unknown', profile: null, error: null });
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
      mount();
      await screen.findByText('unreachable');
      expect(getOfflineState().bootOffline).toBe(false);
    },
  );

  it('keeps a copy with unsent changes locked on a refusal: no wipe, no offline launch', async () => {
    const wipe = fakeMirror(stored);
    let locked = false;
    const mirror = getNativeMirror() as unknown as Record<string, unknown>;
    mirror.expire = () => {
      locked = true;
      return Promise.resolve('kept');
    };
    mirror.openStored = () => Promise.resolve(locked ? null : {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({}, 401)));
    mount();
    await screen.findByText('failed');
    expect(wipe).not.toHaveBeenCalled();
    expect(useSessionStore.getState().error).toContain('kept');
    cleanup();
    useSessionStore.setState({ status: 'unknown', profile: null, error: null });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
    mount();
    await screen.findByText('unreachable');
    expect(getOfflineState().bootOffline).toBe(false);
  });

  it('wipes the copy when the session is anonymous', async () => {
    const wipe = fakeMirror(stored);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(anonymous()));
    mount();
    await screen.findByText('anonymous');
    expect(wipe).toHaveBeenCalledTimes(1);
    cleanup();
    useSessionStore.setState({ status: 'unknown', profile: null, error: null });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
    mount();
    await screen.findByText('unreachable');
  });

  it('reports a copy that could not be removed', async () => {
    fakeMirror(stored, false);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(anonymous()));
    mount();
    await screen.findByText('failed');
    expect(useSessionStore.getState().error).toMatch(/offline copy/i);
  });
});

describe('an owed logout the server refuses', () => {
  it('finishes an interrupted local wipe before clearing the logout marker', async () => {
    const wipe = fakeMirror(stored);
    localStorage.setItem(MARKER, '1');
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockRejectedValueOnce(new Error('disconnected again'));
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('unreachable');
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(MARKER)).toBeNull();
    expect(getOfflineState().bootOffline).toBe(false);
  });

  it.each([
    () => Promise.reject(new Error('offline')),
    () => Promise.resolve(new Response('<html>Connect to Wi-Fi</html>')),
  ])('keeps a leftover copy closed while a logout is pending', async (gateway) => {
    fakeMirror(stored);
    localStorage.setItem(MARKER, '1');
    const fetch = vi.fn(gateway);
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('unreachable');
    expect(urls(fetch)).toEqual(['/auth/logout']);
    expect(localStorage.getItem(MARKER)).toBe('1');
    expect(getOfflineState().bootOffline).toBe(false);
  });

  it('keeps the marker and does not sign in on a 403', async () => {
    fakeMirror(null);
    localStorage.setItem(MARKER, '1');
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('unreachable');
    expect(urls(fetch)).toEqual(['/auth/logout']);
    expect(localStorage.getItem(MARKER)).toBe('1');
  });
});

describe('the recheck after an offline launch', () => {
  it('restores the server account settings and profile when the copy reconnects', async () => {
    fakeMirror(stored);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(signedIn('Updated Person', 'local')),
    );
    mount();
    await screen.findByText('authenticated');
    window.dispatchEvent(new Event('online'));
    await screen.findByText('local');
    expect(useSessionStore.getState().profile?.name).toBe('Updated Person');
    expect(getOfflineState().bootOffline).toBe(false);
  });

  it('ignores a reconnect response that finishes after the provider unmounts', async () => {
    fakeMirror(stored);
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockReturnValue(pending);
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('authenticated');
    window.dispatchEvent(new Event('online'));
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
    });
    cleanup();
    await act(async () => {
      finish(signedIn());
      await pending;
    });
    expect(getOfflineState().bootOffline).toBe(true);
  });

  it('treats a 2xx that is not JSON (a captive portal) as still offline', async () => {
    fakeMirror(stored);
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValue(
        new Response('<html>log in</html>', { headers: { 'content-type': 'text/html' } }),
      );
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('authenticated');
    window.dispatchEvent(new Event('online'));
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getOfflineState().bootOffline).toBe(true);
    expect(screen.getByText('authenticated')).toBeTruthy();
  });

  it('treats JSON that is not a session as still offline, and keeps the copy', async () => {
    fakeMirror(stored);
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockImplementation(() => Promise.resolve(Response.json({ portal: true })));
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('authenticated');
    window.dispatchEvent(new Event('online'));
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getOfflineState().bootOffline).toBe(true);
    expect(screen.getByText('authenticated')).toBeTruthy();
  });
});

describe('signing out in the shell', () => {
  it('wipes the synced copy', async () => {
    const wipe = fakeMirror(stored);
    setOfflineState({ lastSyncedAt: 100, lastCompleteSyncAt: 100, onlineOnlyFiles: 4 });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(signedIn())
        .mockResolvedValue(new Response(null, { status: 204 })),
    );
    mount();
    await screen.findByText('authenticated');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('anonymous');
    expect(wipe).toHaveBeenCalled();
    expect(localStorage.getItem(MARKER)).toBeNull();
    expect(getOfflineState()).toMatchObject({
      lastSyncedAt: null,
      lastCompleteSyncAt: null,
      onlineOnlyFiles: 0,
    });
  });

  it('offline: wipes, signs out locally, and leaves a marker for the server logout', async () => {
    const wipe = fakeMirror(stored);
    const fetch = vi.fn((input: unknown) =>
      String(input) === '/auth/session'
        ? Promise.resolve(signedIn())
        : Promise.reject(new TypeError('Load failed')),
    );
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('authenticated');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('anonymous');
    expect(wipe).toHaveBeenCalled();
    expect(localStorage.getItem(MARKER)).toBe('1');
  });

  it('logs out on the server before believing any session at the next launch', async () => {
    fakeMirror(null);
    localStorage.setItem(MARKER, '1');
    const fetch = vi.fn((input: unknown) =>
      Promise.resolve(
        String(input) === '/auth/logout'
          ? new Response(null, { status: 204 })
          : json({
              authenticated: false,
              configured: true,
              profile: null,
              accessToken: null,
              expiresAt: null,
            }),
      ),
    );
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('anonymous');
    expect(urls(fetch)).toEqual(['/auth/logout', '/auth/session']);
    expect(localStorage.getItem(MARKER)).toBeNull();
  });

  it('does not ask for a session at all while the owed logout cannot reach the server', async () => {
    fakeMirror(null);
    localStorage.setItem(MARKER, '1');
    const fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('unreachable');
    expect(urls(fetch)).toEqual(['/auth/logout']);
    expect(localStorage.getItem(MARKER)).toBe('1');
  });

  it('finishes an owed logout before sending the person to sign in again', async () => {
    fakeMirror(null);
    localStorage.setItem(MARKER, '1');
    const order: string[] = [];
    const assign = vi.fn(() => order.push('login'));
    vi.stubGlobal('location', {
      assign,
      origin: window.location.origin,
      pathname: '/',
      search: '',
      hash: '',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown) => {
        order.push(String(input));
        return Promise.resolve(
          String(input) === '/auth/logout'
            ? new Response(null, { status: 204 })
            : json({
                authenticated: false,
                configured: true,
                profile: null,
                accessToken: null,
                expiresAt: null,
              }),
        );
      }),
    );
    function SignIn() {
      const auth = useAuth();
      return <button onClick={() => void auth.signIn()}>Sign in</button>;
    }
    render(
      <AuthProvider>
        <SignIn />
      </AuthProvider>,
    );
    await waitFor(() => {
      expect(order).toEqual(['/auth/logout', '/auth/session']);
    });
    order.length = 0;
    localStorage.setItem(MARKER, '1');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(order).toEqual(['/auth/logout', 'login']);
    });
  });
});
