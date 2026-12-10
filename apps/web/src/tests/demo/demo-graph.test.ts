import 'fake-indexeddb/auto';
import { createNixClient, workspaceGraph } from '@nix/api-client';
import { expect, it } from 'vitest';

import { createDemoFetch, DEMO_WORKSPACE } from '../../demo/demo-core';

// The client validates the response, so a demo graph that lags the schema fails here, not on the
// Graph page.
it('answers the workspace graph in the shape the client accepts', async () => {
  const nix = createNixClient({
    baseUrl: 'https://demo.test',
    tokens: {
      getAccessToken: () => Promise.resolve('demo'),
      refreshAccessToken: () => Promise.resolve('demo'),
    },
    fetch: createDemoFetch(),
  });
  const graph = await nix.query(workspaceGraph.workspaceGraph(DEMO_WORKSPACE), {
    forceRefresh: true,
  });
  expect(graph.links.length).toBeGreaterThan(0);
  expect(graph.links.every((link) => link.kind === 'link')).toBe(true);
});
