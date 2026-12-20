import { createNixClient, pets } from '@nix/api-client';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readAccountSetting } from '../../api/account-settings';
import { ApiClientOverrideProvider } from '../../api/api-client-provider';
import { usePetSettings } from '../../api/use-pet-settings';

function clientForAccount() {
  return createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
}

function response(revision: number): Response {
  return Response.json({
    revision,
    settings: { enabled: false, activePetId: null, profiles: [], inlineWriting: false },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('account settings during navigation', () => {
  it('shares recently read preferences only on the same client and waits for expired revisions', async () => {
    vi.useFakeTimers();
    let revision = 0;
    const request = vi.fn(() => Promise.resolve(response(++revision)));
    vi.stubGlobal('fetch', request);
    const client = clientForAccount();
    const signal = new AbortController().signal;
    const read = () => readAccountSetting(client, pets.settings(), signal, true);
    const [left, right] = await Promise.all([read(), read()]);
    expect(left.revision).toBe(1);
    expect(right).toEqual(left);
    expect((await read()).revision).toBe(1);
    expect(
      (await readAccountSetting(clientForAccount(), pets.settings(), signal, true)).revision,
    ).toBe(2);
    client.invalidate(['me', 'pets', 'settings']);
    expect((await read()).revision).toBe(3);
    vi.advanceTimersByTime(30001);
    expect((await read()).revision).toBe(4);
    expect((await readAccountSetting(client, pets.settings(), signal, false)).revision).toBe(5);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('reuses settings on editor remount while honoring reloads and other tabs', async () => {
    let revision = 0;
    const request = vi.fn(() => Promise.resolve(response(++revision)));
    vi.stubGlobal('fetch', request);
    const client = clientForAccount();
    function wrapper({ children }: { readonly children: ReactNode }) {
      return <ApiClientOverrideProvider client={client}>{children}</ApiClientOverrideProvider>;
    }
    const first = renderHook(usePetSettings, { wrapper });
    await waitFor(() => {
      expect(first.result.current.saved?.revision).toBe(1);
    });
    first.unmount();
    const second = renderHook(usePetSettings, { wrapper });
    await waitFor(() => {
      expect(second.result.current.saved?.revision).toBe(1);
    });
    act(() => {
      client.invalidate(['me', 'pets', 'settings']);
    });
    await waitFor(() => {
      expect(second.result.current.saved?.revision).toBe(2);
    });
    act(() => {
      second.result.current.reload();
    });
    await waitFor(() => {
      expect(second.result.current.saved?.revision).toBe(3);
    });
    second.unmount();
    client.invalidate(['me', 'pets', 'settings']);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
