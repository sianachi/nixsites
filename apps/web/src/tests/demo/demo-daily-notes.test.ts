import 'fake-indexeddb/auto';
import { createNixClient, items, workspaces } from '@nix/api-client';
import { expect, it } from 'vitest';

import { createDemoFetch, DEMO_WORKSPACE } from '../../demo/demo-core';

const client = () =>
  createNixClient({
    baseUrl: 'https://demo.test',
    tokens: {
      getAccessToken: () => Promise.resolve('demo'),
      refreshAccessToken: () => Promise.resolve('demo'),
    },
    fetch: createDemoFetch(),
  });

// The default sidebar lists Daily notes, so the demo has to open a day's note rather than fail.
it('opens today’s daily note in the demo, and the same note again the next time', async () => {
  const nix = client();
  const page = await nix.query(workspaces.listWorkspacesPage());
  expect(page.items[0]?.canUseDailyNotes).toBe(true);

  const first = await nix.execute(workspaces.openDailyNote(DEMO_WORKSPACE, '2026-12-20'));
  expect(first.created).toBe(true);
  const again = await nix.execute(workspaces.openDailyNote(DEMO_WORKSPACE, '2026-12-20'));
  expect(again).toMatchObject({ itemId: first.itemId, created: false });

  const roots: { id: string; title: string }[] = [];
  for await (const item of nix.paginate(items.listItems(DEMO_WORKSPACE, {}))) roots.push(item);
  expect(roots.filter((item) => item.title === '2026-12-20').map((item) => item.id)).toEqual([
    first.itemId,
  ]);
});
