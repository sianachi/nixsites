import { describe, expect, it } from 'vitest';
import { DEMO_WORKSPACE, createDemoFetch } from '../../demo/demo-core';

describe('demo view compatibility', () => {
  it('refuses an obsolete layout while still creating regular lists', async () => {
    const demo = createDemoFetch();
    const create = (kind: string) =>
      demo(`/api/v1/workspaces/${DEMO_WORKSPACE}/structured-items`, {
        method: 'POST',
        body: JSON.stringify({
          parentId: null,
          title: 'Tasks',
          type: 'note',
          views: { views: [{ id: 'results', kind, name: 'Results' }], default: 'results' },
        }),
      });
    expect((await create('query')).status).toBe(422);
    expect((await create('list')).status).toBe(201);
  });
});
