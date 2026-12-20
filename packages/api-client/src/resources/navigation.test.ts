import { describe, expect, it } from 'vitest';
import { openItem, itemPage } from './navigation.js';
const id = '11111111-1111-4111-8111-111111111111';
const workspace = '22222222-2222-4222-8222-222222222222';

describe('interactive navigation reads', () => {
  it('shares a pending item open without saving a lock and continues with ListItems', () => {
    const read = openItem(id);
    expect(read).toMatchObject({
      kind: 'query',
      path: '/api/v1/items/' + id + '/open',
      cacheKey: ['items', id, 'open'],
      retain: false,
    });
    expect(read.schema.safeParse({ item: { id }, children: [] }).success).toBe(false);
    expect(itemPage(workspace, id, '200')).toMatchObject({
      path: '/api/v1/workspaces/' + workspace + '/items',
      query: { parentId: id, cursor: '200', limit: 200 },
      retain: false,
    });
  });
});
