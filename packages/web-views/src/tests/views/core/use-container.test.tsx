import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientProvider } from '@nix/web-platform/api/api-client-provider';
import { useContainer } from '@nix/web-collections/core/use-container';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { item, STUB_WORKSPACE } from '@nix/web-foundation/testing/api-stub';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useWorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { requestUrl } from '@nix/web-foundation/testing/request-url';

const getAccessToken = (): Promise<string> => Promise.resolve('token');

vi.mock('@nix/web-platform/auth/auth-provider', () => ({
  useAuth: () => ({ getAccessToken }),
}));

function Wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <MemoryRouter initialEntries={[`/w/${STUB_WORKSPACE.id}`]}>
      <ApiClientProvider>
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
      </ApiClientProvider>
    </MemoryRouter>
  );
}

describe('container loading', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.includes('cursor=')) return new Promise<Response>(() => undefined);
      if (url.endsWith('/schema')) {
        return Promise.resolve(
          new Response(JSON.stringify({ properties: [], declared: [], inherit: true })),
        );
      }
      if (url.endsWith('/views')) {
        return Promise.resolve(
          new Response(JSON.stringify({ views: [], unrenderable: [], default: 'document' })),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              item({
                id: 'a1000000-0000-4000-8000-000000000010',
                workspaceId: '00000000-0000-4000-8000-000000000001',
                parentId: 'a1000000-0000-4000-8000-000000000020',
                title: 'First page',
              }),
            ],
            nextCursor: 'next-page',
          }),
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refreshes shared view data after an external item change, scoped to the workspace', async () => {
    const parentId = 'a1000000-0000-4000-8000-000000000020';
    let title = 'Before companion update';
    let status = 'Todo';
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      const payload = url.endsWith('/schema')
        ? { properties: [], declared: [], inherit: true }
        : url.endsWith('/views')
          ? { views: [], unrenderable: [], default: 'document' }
          : {
              items: [
                item({
                  id: 'a1000000-0000-4000-8000-000000000010',
                  parentId,
                  title,
                  properties: { title, status },
                }),
              ],
              nextCursor: null,
            };
      return Promise.resolve(new Response(JSON.stringify(payload)));
    });
    const { result, unmount } = renderHook(() => useContainer(parentId), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    const calls = fetchMock.mock.calls.length;
    act(() => {
      notifyItemChildrenChanged('another-workspace', parentId);
    });
    expect(fetchMock.mock.calls).toHaveLength(calls);
    title = 'After companion update';
    status = 'Done';
    act(() => {
      notifyItemChildrenChanged(STUB_WORKSPACE.id, parentId);
    });
    await waitFor(() => {
      expect(result.current.children[0]?.title).toBe(title);
    });
    expect(result.current.children[0]?.properties.status).toBe('Done');
    unmount();
    const afterUnmount = fetchMock.mock.calls.length;
    act(() => {
      notifyItemChildrenChanged(STUB_WORKSPACE.id, parentId);
    });
    expect(fetchMock.mock.calls).toHaveLength(afterUnmount);
  });

  it.each([
    { bulk: false, whilePending: false, accepted: false },
    { bulk: true, whilePending: false, accepted: false },
    { bulk: false, whilePending: true, accepted: false },
    { bulk: true, whilePending: true, accepted: false },
    { bulk: false, whilePending: true, accepted: true },
    { bulk: true, whilePending: true, accepted: true },
  ])(
    'keeps the latest row after Undo (bulk $bulk, refresh while pending $whilePending, accepted $accepted)',
    async ({ bulk, whilePending, accepted }) => {
      const parentId = 'a1000000-0000-4000-8000-000000000020';
      const id = 'a1000000-0000-4000-8000-000000000010';
      let status = 'Open';
      const initial = item({ id, parentId, title: 'Alpha' });
      let updatedAt = initial.updatedAt;
      let finish: () => void = () => undefined;
      const pending = new Promise<Response>((resolve) => {
        finish = () => {
          if (accepted) {
            resolve(
              Response.json({
                ...initial,
                properties: { status: 'Open' },
                updatedAt: '2026-07-27T09:00:01+00:00',
              }),
            );
            return;
          }
          resolve(
            Response.json(
              { status: 409, code: 'conflict', detail: 'Edit refused' },
              { status: 409, headers: { 'content-type': 'application/problem+json' } },
            ),
          );
        };
      });
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.endsWith('/properties')) return pending;
        const payload = url.endsWith('/schema')
          ? { properties: [], declared: [], inherit: true }
          : url.endsWith('/views')
            ? { views: [], unrenderable: [], default: 'document' }
            : {
                items: [{ ...initial, updatedAt, properties: { status } }],
                nextCursor: null,
              };
        return Promise.resolve(Response.json(payload));
      });
      const { result } = renderHook(() => useContainer(parentId), { wrapper: Wrapper });
      await waitFor(() => {
        expect(result.current.status).toBe('ready');
      });
      const captured = result.current;
      status = 'Done';
      await act(async () => {
        await result.current.reload();
      });
      expect(result.current.children[0]?.properties.status).toBe('Done');
      const runUndo = async () => {
        const properties = { status: 'Open' };
        if (bulk) {
          const response = await captured.setPropertiesMany([
            { itemId: id, label: 'Alpha', properties },
          ]);
          expect(response.saved).toBe(accepted ? 1 : 0);
          expect(response.refused).toEqual(
            accepted ? [] : [{ itemId: id, label: 'Alpha', reason: 'Edit refused' }],
          );
        } else {
          expect(await captured.setProperties(id, properties)).toBe(
            accepted ? null : 'Edit refused',
          );
        }
      };
      let undo: Promise<void>;
      act(() => {
        undo = runUndo();
      });
      expect(result.current.children[0]?.properties.status).toBe('Open');
      if (whilePending) {
        status = 'Reopened by collaborator';
        updatedAt = '2026-07-27T09:00:02Z';
        await act(async () => {
          await result.current.reload();
        });
        expect(result.current.children[0]?.properties.status).toBe(status);
      }
      await act(async () => {
        finish();
        await undo;
      });
      expect(result.current.children[0]?.properties.status).toBe(status);
    },
  );

  it.each([
    { accepted: true, refreshed: false, positions: [2000, 3000, 4000] },
    { accepted: false, refreshed: false, positions: [1000, 2000, 3000] },
    { accepted: true, refreshed: true, positions: [2000, 2100, 3000] },
    { accepted: false, refreshed: true, positions: [2000, 2100, 3000] },
  ])(
    'reconciles a late move reply with the latest position (accepted $accepted, refreshed $refreshed)',
    async ({ accepted, refreshed, positions }) => {
      const parentId = 'a1000000-0000-4000-8000-000000000020';
      const alpha = item({ id: 'a1000000-0000-4000-8000-000000000010', parentId, title: 'Alpha' });
      const beta = item({
        id: 'a1000000-0000-4000-8000-000000000011',
        parentId,
        title: 'Beta',
        seq: 2000,
      });
      const gamma = item({
        id: 'a1000000-0000-4000-8000-000000000012',
        parentId,
        title: 'Gamma',
        seq: 3000,
      });
      let items = [alpha, beta, gamma];
      let finish!: (reply: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.endsWith('/move')) return pending;
        const data = url.endsWith('/schema')
          ? { properties: [], declared: [], inherit: true }
          : url.endsWith('/views')
            ? { views: [], unrenderable: [], default: 'document' }
            : { items, nextCursor: null };
        return Promise.resolve(Response.json(data));
      });
      const { result } = renderHook(() => useContainer(parentId), { wrapper: Wrapper });
      await waitFor(() => {
        expect(result.current.status).toBe('ready');
      });
      let moved: Promise<string | null>;
      act(() => {
        moved = result.current.placeAfter(alpha.id, gamma.id);
      });
      expect(result.current.children.map((row) => row.title)).toEqual(['Beta', 'Gamma', 'Alpha']);
      if (refreshed) {
        const newer = { ...alpha, seq: 2100, updatedAt: '2026-07-27T09:00:02.123457Z' };
        items = [beta, newer, gamma];
        await act(async () => {
          await result.current.reload();
        });
        expect(result.current.children.map((row) => row.seq)).toEqual([2000, 2100, 3000]);
      }
      await act(async () => {
        finish(
          accepted
            ? Response.json({ ...alpha, seq: 4000, updatedAt: '2026-07-27T09:00:02.123456+00:00' })
            : Response.json({}, { status: 409 }),
        );
        expect((await moved) === null).toBe(accepted);
      });
      expect(result.current.children.map((row) => row.seq)).toEqual(positions);
    },
  );

  it('keeps rollup coverage on both saved and refused rows of one batch', async () => {
    const parentId = 'a1000000-0000-4000-8000-000000000020';
    const alpha = item({ id: 'a1000000-0000-4000-8000-000000000010', parentId, title: 'Alpha' });
    const beta = item({ id: 'a1000000-0000-4000-8000-000000000011', parentId, title: 'Beta' });
    const computed = { total: 0, $coverage: { approved: { yes: 3, total: 4, pending: 1 } } };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith('/properties')) {
        return Promise.resolve(
          url.includes(beta.id)
            ? Response.json({}, { status: 409 })
            : Response.json({ ...alpha, properties: { priority: 1 }, computed: null }),
        );
      }
      const payload = url.endsWith('/schema')
        ? { properties: [], declared: [], inherit: true }
        : url.endsWith('/views')
          ? { views: [], unrenderable: [], default: 'document' }
          : {
              items: [
                { ...alpha, computed },
                { ...beta, computed },
              ],
              nextCursor: null,
            };
      return Promise.resolve(Response.json(payload));
    });
    const { result } = renderHook(() => useContainer(parentId), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    await act(async () => {
      const outcome = await result.current.setPropertiesMany(
        [alpha, beta].map((row) => ({
          itemId: row.id,
          label: row.title,
          properties: { priority: 1 },
        })),
      );
      expect(outcome.saved).toBe(1);
      expect(outcome.refused.map((row) => row.itemId)).toEqual([beta.id]);
    });
    expect(result.current.children.map((row) => row.properties.priority)).toEqual([1, undefined]);
    for (const row of result.current.children) {
      expect(row.properties.total).toBe(0);
      expect(row.properties.approved).toBe('3 of 4 approved · 1 pending');
    }
  });

  it('removes a confirmed deletion from the tree and view before refresh finishes, then restores both', async () => {
    const note = item({
      id: 'e1000000-0000-4000-8000-000000000001',
      workspaceId: STUB_WORKSPACE.id,
      title: 'Delete from both places',
    });
    let deleted = false;
    let holdRefresh = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
      if (method === 'DELETE') {
        deleted = true;
        holdRefresh = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (method === 'POST') {
        deleted = false;
        holdRefresh = false;
        return Promise.resolve(new Response(JSON.stringify(note)));
      }
      if (holdRefresh) return new Promise<Response>(() => undefined);
      return Promise.resolve(
        new Response(JSON.stringify({ items: deleted ? [] : [note], nextCursor: null })),
      );
    });
    const { result } = renderHook(() => ({ tree: useWorkspaceTree(), view: useContainer(null) }), {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      expect(result.current.tree.childrenOf(null)).toHaveLength(1);
      expect(result.current.view.children).toHaveLength(1);
    });
    await act(async () => {
      expect(await result.current.tree.remove(note.id)).toEqual({ refusal: null });
    });
    expect(result.current.tree.find(note.id)).toBeNull();
    expect(result.current.view.children).toHaveLength(0);
    expect(result.current.view.refreshing).toBe(true);
    await act(async () => {
      expect(await result.current.tree.restore(note.id)).toEqual({ refusal: null });
    });
    await waitFor(() => {
      expect(result.current.tree.find(note.id)?.title).toBe(note.title);
      expect(result.current.view.children[0]?.id).toBe(note.id);
    });
  });

  it('cancels an unfinished page walk when its consumer unmounts', async () => {
    const { unmount } = renderHook(() => useContainer('a1000000-0000-4000-8000-000000000020'), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('cursor='))).toBe(true);
    });
    const cursorCall = fetchMock.mock.calls.find(([url]) => String(url).includes('cursor='));
    const request = cursorCall?.[0] as RequestInfo | URL | undefined;
    const signal =
      request instanceof Request
        ? request.signal
        : (cursorCall?.[1] as RequestInit | undefined)?.signal;

    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('keeps its copy of the views current after a save, without reloading the children', async () => {
    const parentId = 'a1000000-0000-4000-8000-000000000020';
    const stored = { id: 'map', name: 'Map', kind: 'graph', graph: { depth: 2 } };
    let served: unknown = { views: [stored], unrenderable: [], default: 'map' };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith('/schema')) {
        return new Response(JSON.stringify({ properties: [], declared: [], inherit: true }));
      }
      if (url.endsWith('/views')) {
        if (input instanceof Request && input.method === 'PUT') {
          served = JSON.parse(await input.clone().text());
        }
        return new Response(JSON.stringify(served));
      }
      return new Response(JSON.stringify({ items: [], nextCursor: null }));
    });
    const { result } = renderHook(() => useContainer(parentId), { wrapper: Wrapper });
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    const first = result.current.views?.views[0];
    if (first === undefined) throw new Error('The views were not loaded.');
    const calls = fetchMock.mock.calls.length;

    // A pin save, then a settings save built from the container's own copy: neither may undo the other.
    let refusal: string | null = 'unset';
    await act(async () => {
      refusal = await result.current.setViews([
        { ...first, graph: { depth: 2, positions: [{ itemId: parentId, x: 1, y: 2 }] } },
      ]);
    });
    expect(refusal).toBeNull();
    expect(result.current.views?.views[0]?.graph?.positions).toHaveLength(1);

    await act(async () => {
      const current = result.current.views?.views ?? [];
      await result.current.setViews(
        current.map((view) => ({ ...view, graph: { ...view.graph, depth: 5 } })),
      );
    });
    expect(result.current.views?.views[0]?.graph).toMatchObject({ depth: 5 });
    expect(result.current.views?.views[0]?.graph?.positions).toHaveLength(1);
    expect(fetchMock.mock.calls.length).toBe(calls + 2);
  });

  it('reports a parsed API shape that fails the container boundary as partial telemetry', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith('/schema')) {
        return Promise.resolve(
          new Response(JSON.stringify({ properties: [], declared: [], inherit: true })),
        );
      }
      if (url.endsWith('/views')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              views: [{ id: 'list', name: 'List', kind: 'list', companionPlacement: 'above' }],
              unrenderable: [],
              default: 'list',
            }),
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ items: [], nextCursor: null })));
    });

    const { result } = renderHook(() => useContainer('a1000000-0000-4000-8000-000000000020'), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(result.current.status).toBe('partial');
    });
    expect(result.current.error).toMatch(/views could not be read/i);
    expect(warning).toHaveBeenCalledWith(
      'The container views did not match the contract:',
      expect.any(String),
    );
  });
});
