import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setNativeMirror, type NativeMirror } from '../../offline/native-mirror';
import { NativeSync } from '../../offline/native-sync';
import { getOfflineState, resetOfflineState, setOfflineState } from '../../offline/offline-state';
import type * as Sync from '../../offline/sync';
import type { SyncReport } from '../../offline/sync';

const client = vi.hoisted(() => ({ paginate: vi.fn() }));
const getAccessToken = vi.hoisted(() => vi.fn(() => Promise.resolve('fixture')));
const runFullSync = vi.hoisted(() => vi.fn<typeof Sync.runFullSync>());
vi.mock('../../api/api-client-provider', () => ({ useApiClient: () => client }));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => ({ getAccessToken }) }));
vi.mock('../../offline/shell-fetch', () => ({ getShellFetch: () => undefined }));
vi.mock('../../offline/sync', async (original) => ({
  ...(await original<typeof Sync>()),
  runFullSync,
}));

const complete = {
  complete: true,
  failedWorkspaces: [],
  failedFiles: 0,
  onlineOnlyFiles: 0,
  unreachable: false,
  more: false,
};

describe('native sync lifecycle', () => {
  const store = { setSetting: vi.fn() };
  const mirror = {
    current: () => store,
    open: vi.fn(() => Promise.resolve(store)),
    saveSession: vi.fn(),
    notify: vi.fn(),
    keepAwake: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (path !== '/api/v1/me') return Promise.reject(new TypeError('network unavailable'));
        return Promise.resolve(
          Response.json({
            id: '0b0b0b0b-1111-4111-8111-0b0b0b0b0b0b',
            tenantId: '0c0c0c0c-1111-4111-8111-0c0c0c0c0c0c',
            displayName: 'Test',
            email: null,
            isTenantAdministrator: false,
          }),
        );
      }),
    );
    runFullSync.mockResolvedValue(complete);
    setNativeMirror(mirror as unknown as NativeMirror);
    useSessionStore.getState().signInSucceeded({ subject: 'person', name: 'Test', email: null });
    resetOfflineState();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    setNativeMirror(null);
    useSessionStore.getState().signedOut();
  });

  it('enumerates workspaces from Core even when the UI has a cached listing', async () => {
    client.paginate.mockReturnValue([{ id: 'stale' }]);
    runFullSync.mockImplementationOnce(async (deps) => {
      await deps.listWorkspaces();
      return complete;
    });
    render(<NativeSync />);
    await waitFor(() => {
      expect(mirror.keepAwake).toHaveBeenCalledWith(false);
    });
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([url]) =>
            new URL(url instanceof Request ? url.url : url).pathname === '/api/v1/workspaces',
        ),
    ).toBe(true);
    expect(client.paginate).not.toHaveBeenCalled();
    expect(getOfflineState().lastSyncedAt).toBeNull();
  });

  it('reopens the copy when Retry is pressed after the first setup failed', async () => {
    mirror.open.mockRejectedValueOnce(new Error('temporarily unavailable'));
    render(<NativeSync />);
    await waitFor(() => {
      expect(getOfflineState().syncProblem).toContain('could not be opened');
    });
    act(() => {
      setOfflineState({ resyncRequestedAt: Date.now() });
    });
    await waitFor(() => {
      expect(runFullSync).toHaveBeenCalledOnce();
    });
    expect(mirror.open).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(getOfflineState().lastCompleteSyncAt).toEqual(expect.any(Number));
    });
    expect(getOfflineState().syncProblem).toBeNull();
  });

  it.each([
    { ...complete, complete: false, failedWorkspaces: ['Work'] },
    { ...complete, complete: false, failedFiles: 1 },
    { ...complete, complete: false, unreachable: true },
  ])('keeps the last successful sync time after an incomplete pass', async (result) => {
    runFullSync.mockResolvedValue(result);
    setOfflineState({ lastCompleteSyncAt: 12345 });
    render(<NativeSync />);
    await waitFor(() => {
      expect(mirror.keepAwake).toHaveBeenCalledWith(false);
    });
    expect(getOfflineState().lastCompleteSyncAt).toBe(12345);
    expect(getOfflineState().lastSyncedAt).toEqual(expect.any(Number));
  });

  it('ignores a late success after the syncing component closes', async () => {
    let finish: (report: SyncReport) => void = () => undefined;
    runFullSync.mockReturnValueOnce(
      new Promise<SyncReport>((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(<NativeSync />);
    await waitFor(() => {
      expect(runFullSync).toHaveBeenCalledOnce();
    });
    view.unmount();
    finish(complete);
    await waitFor(() => {
      expect(mirror.keepAwake).toHaveBeenCalledWith(false);
    });
    expect(getOfflineState().lastSyncedAt).toBeNull();
  });
});
