import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { createInMemoryTokenStore } from '../auth.js';
import { createNixClient, type NixClient } from '../client.js';
import { server, TEST_BASE_URL, testUrl } from '../testing/server.js';
import { itemGraph } from './item-graph.js';

const ITEM_ID = 'a1111111-1111-4111-8111-111111111111';
const NEIGHBOUR_ID = 'b2222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = 'c3333333-3333-4333-8333-333333333333';

let client: NixClient;

beforeEach(() => {
  client = createNixClient({
    baseUrl: TEST_BASE_URL,
    tokens: createInMemoryTokenStore({
      initialAccessToken: 'token',
      refresh: () => Promise.resolve(null),
    }),
  });
});

const node = (id: string, title: string) => ({
  id,
  parentId: null,
  type: 'note',
  title,
  createdAt: '2026-01-01T00:00:00+00:00',
  lastModifiedAt: null,
});

const body = (nodes: unknown[], links: unknown[], neighbourIds: string[]) => ({
  itemId: ITEM_ID,
  workspaceId: WORKSPACE_ID,
  nodes,
  links,
  neighbourIds,
  nodeLimit: 2000,
  linkLimit: 4000,
  nodesTruncated: false,
  linksTruncated: false,
});

describe('item graph', () => {
  it('sends depth and neighbours and parses the neighbour marker', async () => {
    let search = '';
    server.use(
      http.get(testUrl(`/api/v1/items/${ITEM_ID}/graph`), ({ request }) => {
        search = new URL(request.url).search;
        return HttpResponse.json(
          body(
            [node(ITEM_ID, 'Root'), node(NEIGHBOUR_ID, 'Outside')],
            [
              {
                sourceId: ITEM_ID,
                targetId: NEIGHBOUR_ID,
                occurrences: 1,
                kind: 'link',
                referenceId: null,
              },
            ],
            [NEIGHBOUR_ID],
          ),
        );
      }),
    );

    const graph = await client.query(itemGraph(ITEM_ID, { depth: 2, neighbours: true }));

    expect(search).toContain('depth=2');
    expect(search).toContain('neighbours=true');
    expect(graph.neighbourIds).toEqual([NEIGHBOUR_ID]);
    expect(graph.nodes).toHaveLength(2);
  });

  it('omits unset options from the request', async () => {
    let search = 'unset';
    server.use(
      http.get(testUrl(`/api/v1/items/${ITEM_ID}/graph`), ({ request }) => {
        search = new URL(request.url).search;
        return HttpResponse.json(body([], [], []));
      }),
    );

    await client.query(itemGraph(ITEM_ID));

    expect(search).toBe('');
  });
});
