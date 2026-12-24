import {
  createInMemoryTokenStore,
  createNixClient,
  viewConfigurationSchema,
} from '@nix/api-client';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { onItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { ViewSchema } from '@nix/web-collections/core/container-model';
import { applyRules } from '@nix/web-collections/core/filter-rules';
import { useContainer } from '@nix/web-collections/core/use-container';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { item, STUB_WORKSPACE } from '@nix/web-foundation/testing/api-stub';

const PARENT = item({
  id: 'a6000000-0000-4000-8000-000000000001',
  title: 'Projects',
  hasChildren: true,
});
const TODO = item({
  id: 'a6000000-0000-4000-8000-000000000002',
  title: 'Unfinished project',
  parentId: PARENT.id,
  properties: { status: 'Todo' },
});
const DONE = item({
  id: 'a6000000-0000-4000-8000-000000000003',
  title: 'Finished project',
  parentId: PARENT.id,
  properties: { status: 'Done' },
});
const FILTERED_LIST = viewConfigurationSchema.parse({
  id: 'projects',
  name: 'Projects',
  kind: 'list',
  filters: [{ property: 'status', operator: 'equals', value: 'Todo' }],
});
const UPDATED_FILTERED_LIST = ViewSchema.parse({
  ...FILTERED_LIST,
  filters: [{ property: 'status', operator: 'equals', value: 'Done' }],
});
const OTHER_VIEW = viewConfigurationSchema.parse({
  id: 'all',
  name: 'All projects',
  kind: 'list',
  columns: ['title', 'status'],
  sortBy: 'status',
  sortDescending: true,
});

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

describe('saved filters after a shared API write', () => {
  it('refreshes a list’s saved filters once through the coalesced workspace bridge', async () => {
    const client = createNixClient({
      baseUrl: window.location.origin,
      tokens: createInMemoryTokenStore({
        initialAccessToken: 'filter-refresh-test-token',
        refresh: () => Promise.resolve(null),
      }),
    });
    let storedViews = {
      views: [FILTERED_LIST, OTHER_VIEW],
      unrenderable: [],
      default: OTHER_VIEW.id,
    };
    const requests: Request[] = [];
    const viewsPath = `/api/v1/items/${PARENT.id}/views`;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        // Node Request cannot accept jsdom's AbortSignal; keep only the boundary request data.
        const request =
          input instanceof Request ? input : new Request(input, { ...init, signal: null });
        requests.push(request);
        const url = new URL(request.url);
        if (url.pathname === viewsPath) {
          if (request.method === 'PUT') {
            const configuration = z
              .object({ views: z.array(viewConfigurationSchema), default: z.string() })
              .parse(await request.json());
            storedViews = { ...configuration, unrenderable: [] };
          }
          return response(storedViews);
        }
        if (url.pathname === `/api/v1/items/${PARENT.id}/schema`)
          return response({ properties: [], declared: [], inherit: true });
        if (url.pathname === `/api/v1/workspaces/${STUB_WORKSPACE.id}/items`)
          return response({ items: [TODO, DONE], nextCursor: null });
        throw new Error(`Unexpected Core request: ${request.method} ${url.pathname}`);
      }),
    );

    function Wrapper({ children }: { readonly children: ReactNode }): ReactNode {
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

    const { result } = renderHook(() => useContainer(PARENT.id), { wrapper: Wrapper });
    const visibleIds = (): string[] =>
      applyRules(result.current.children, result.current.views?.views[0]?.filters ?? [], {
        today: '2026-12-24',
        principalId: null,
      }).map((child) => child.id);

    await waitFor(() => {
      expect(result.current.status).toBe('ready');
      expect(result.current.views?.views[0]?.filters).toEqual(
        ViewSchema.parse(FILTERED_LIST).filters,
      );
      expect(visibleIds()).toEqual([TODO.id]);
    });
    const getCount = (path: string): number =>
      requests.filter(
        (request) => request.method === 'GET' && new URL(request.url).pathname === path,
      ).length;
    const metadataReads = getCount(viewsPath);
    const changed = vi.fn();
    const stop = onItemChildrenChanged(changed);
    try {
      await act(async () => {
        expect(
          await result.current.setViews([UPDATED_FILTERED_LIST, ViewSchema.parse(OTHER_VIEW)]),
        ).toBeNull();
      });
      expect(storedViews.views[0]?.filters).toEqual(
        viewConfigurationSchema.parse(UPDATED_FILTERED_LIST).filters,
      );
      expect(storedViews.views[1]).toEqual(OTHER_VIEW);
      expect(storedViews.default).toBe(OTHER_VIEW.id);
      await waitFor(() => {
        expect(result.current.views?.views[0]?.filters).toEqual(UPDATED_FILTERED_LIST.filters);
        expect(visibleIds()).toEqual([DONE.id]);
        expect(result.current.refreshing).toBe(false);
        expect(result.current.refreshError).toBeNull();
      });
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 1_050));
      });

      expect(changed).toHaveBeenCalledTimes(1);
      expect(getCount(viewsPath) - metadataReads).toBe(1);
      expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
      expect(result.current.views?.views[0]?.filters).toEqual(UPDATED_FILTERED_LIST.filters);
      expect(result.current.views?.views[1]).toEqual(ViewSchema.parse(OTHER_VIEW));
      expect(result.current.views?.default).toBe(OTHER_VIEW.id);
    } finally {
      stop();
    }
  });
});
