import { createNixClient, type NixClient } from '@nix/api-client';
import { idleChanges } from '@nix/web-foundation/testing/api-stub';
import { act, renderHook } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { useNotificationsInbox } from '../../../shell/notifications/use-notifications-inbox';

/**
 * `@testing-library/react`'s `waitFor` polls with its own real timer under the hood, which never
 * fires once `vi.useFakeTimers()` is active. Every assertion in this file instead advances the
 * fake clock through `act`, which also flushes the promise microtasks a fetch mock resolves
 * through, then asserts directly rather than polling.
 */
async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function wrapper(client: NixClient) {
  return function Wrapper({ children }: { readonly children: ReactNode }): ReactElement {
    return <ApiClientOverrideProvider client={client}>{children}</ApiClientOverrideProvider>;
  };
}

function testClient(fetchMock: ReturnType<typeof vi.fn>): NixClient {
  vi.stubGlobal('fetch', fetchMock);
  return createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('token'),
      refreshAccessToken: () => Promise.resolve('token'),
    },
  });
}

function page(overrides: Partial<Record<string, unknown>> = {}): Response {
  return new Response(
    JSON.stringify({ items: [], nextCursor: null, unread: 0, revision: 0, ...overrides }),
    { status: 200 },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the live notifications inbox', () => {
  it('keeps the applied inbox when a change triggers a stale read', async () => {
    const pages = vi
      .fn()
      .mockResolvedValueOnce(page({ revision: 4, unread: 3 }))
      .mockResolvedValueOnce(page({ revision: 2, unread: 1 }));
    const client = testClient(pages);
    const stream = vi
      .spyOn(client, 'stream')
      .mockImplementation(({ signal }) => Promise.resolve(idleChanges(signal, 5)));
    const { result } = renderHook(() => useNotificationsInbox(), { wrapper: wrapper(client) });
    await tick(0);
    await tick(300);
    expect(stream).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { inbox: 4, unread: 3, comments: [] },
      }),
    );
    expect(pages).toHaveBeenCalledTimes(2);
    expect(result.current.unread).toBe(3);
  });

  it('honours Retry-After and announces each new notification once', async () => {
    const latest = {
      revision: 10,
      unread: 1,
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          kind: 'system',
          title: 'New notice',
          body: '',
          itemId: null,
          workspaceId: null,
          createdAt: '2026-09-29T09:00:00.000Z',
          readAt: null,
        },
      ],
    };
    const pages = vi
      .fn()
      .mockResolvedValueOnce(page())
      .mockImplementation(() => Promise.resolve(page(latest)));
    const client = testClient(pages);
    const stream = vi
      .spyOn(client, 'stream')
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '2' } }))
      .mockImplementation(({ signal }) => Promise.resolve(idleChanges(signal, 10)));
    const { result } = renderHook(() => useNotificationsInbox(), { wrapper: wrapper(client) });
    await tick(0);
    expect(result.current.loading).toBe(false);
    const arrived = vi.fn();
    act(() => {
      result.current.onArrived(arrived);
    });
    await tick(300);
    expect(stream).toHaveBeenCalledTimes(1);
    await tick(1700);
    expect(stream).toHaveBeenCalledTimes(1);
    await tick(800);
    expect(stream).toHaveBeenCalledTimes(2);
    expect(arrived).toHaveBeenCalledWith([
      expect.objectContaining({ id: '11111111-1111-4111-8111-111111111111' }),
    ]);
    expect(result.current.unread).toBe(1);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await tick(300);
    expect(pages).toHaveBeenCalledTimes(3);
    expect(arrived).toHaveBeenCalledTimes(1);
  });

  it('waits until the document is visible before subscribing', async () => {
    const client = testClient(vi.fn(() => Promise.resolve(page())));
    const stream = vi
      .spyOn(client, 'stream')
      .mockImplementation(({ signal }) => Promise.resolve(idleChanges(signal)));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { result } = renderHook(() => useNotificationsInbox(), { wrapper: wrapper(client) });
    await tick(0);
    expect(result.current.loading).toBe(false);
    await tick(2000);
    expect(stream).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await tick(300);
    expect(stream).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });
});
