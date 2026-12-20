import { createNixClient } from '@nix/api-client';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { useWorkspaceTree } from '../../items/use-workspace-tree';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { stubCoreApi, item, STUB_WORKSPACE } from '@nix/web-foundation/testing/api-stub';

function setup() {
  const client = createNixClient({
    baseUrl: 'http://localhost',
    tokens: {
      getAccessToken: () => Promise.resolve('token'),
      refreshAccessToken: () => Promise.resolve('token'),
    },
  });
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[`/w/${STUB_WORKSPACE.id}`]}>
        <ApiClientOverrideProvider client={client}>
          <Routes>
            <Route
              path="/w/:workspaceId"
              element={
                <WorkspaceProvider
                  state={{
                    status: 'ready',
                    workspaces: [STUB_WORKSPACE],
                    error: null,
                    reload: () => undefined,
                    workspaceCreated: () => undefined,
                    workspaceUpdated: () => undefined,
                    workspaceRemoved: () => undefined,
                  }}
                >
                  {children}
                </WorkspaceProvider>
              }
            />
          </Routes>
        </ApiClientOverrideProvider>
      </MemoryRouter>
    );
  }
  return { client, ...renderHook(() => useWorkspaceTree(), { wrapper: Wrapper }) };
}

const CHAIN = Array.from({ length: 7 }, (_, index) =>
  item({
    id: `e2000000-0000-4000-8000-00000000000${String(index)}`,
    workspaceId: STUB_WORKSPACE.id,
    parentId: index === 0 ? null : `e2000000-0000-4000-8000-00000000000${String(index - 1)}`,
    title: `Level ${String(index)}`,
    hasChildren: index < 6,
  }),
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reveal of a deep item', () => {
  it('reveals seven levels with a single path read and shares concurrent requests', async () => {
    stubCoreApi({ items: CHAIN });
    const { result } = setup();
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    const target = CHAIN[6];
    if (!target) throw new Error('the chain fixture has seven items');
    const fetch = vi.mocked(globalThis.fetch);
    fetch.mockClear();
    await act(async () => {
      await Promise.all([result.current.reveal(target.id), result.current.reveal(target.id)]);
    });
    expect(result.current.revealOf(target.id)).toBe('found');
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = fetch.mock.calls[0]?.[0];
    expect(request instanceof Request ? request.url : String(request)).toContain(
      `/api/v1/items/${target.id}/path`,
    );
    for (const entry of CHAIN.slice(0, 6)) expect(result.current.isExpanded(entry.id)).toBe(true);
    expect(result.current.find(target.id)?.title).toBe('Level 6');
  });

  it('retries a failed path only on request and never reads ancestors individually', async () => {
    stubCoreApi({ items: CHAIN });
    const { result } = setup();
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    const target = CHAIN[6];
    if (!target) throw new Error('the chain fixture has seven items');
    const fetch = vi.mocked(globalThis.fetch);
    fetch.mockClear().mockRejectedValueOnce(new Error('Offline'));
    await act(() => result.current.reveal(target.id));
    expect(result.current.revealOf(target.id)).toBe('failed');
    await act(() => result.current.reveal(target.id));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(() => result.current.retryReveal(target.id));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.revealOf(target.id)).toBe('found');
  });
});
