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

  const arrival = (type: string) => ({
    item: {
      id,
      workspaceId: workspace,
      parentId: null,
      type,
      title: 'Proposal',
      hasChildren: false,
      seq: 1,
      lifecycleState: 'active',
      properties: {},
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    lock: { locked: false, unlockedUntil: null, lockItemId: null, selfLocked: false },
    children: { items: [], nextCursor: null },
    schema: { properties: [], declared: [], inherit: true },
    views: {
      views: [],
      unrenderable: [],
      default: 'document',
      hideDocument: false,
      version: 'a'.repeat(64),
    },
    backlinks: { count: 0, truncated: false },
    comments: null,
    commentsDeferred: type === 'note',
    activity: { through: 42, after: 0, count: 2, more: false, contributors: ['Ada'] },
  });

  it.each(['note', 'folder', 'spreadsheet', 'canvas'])(
    'opens a %s when another person contributed since the last visit',
    (type) => {
      const response = arrival(type);
      expect(openItem(id).schema.parse(response).activity).toEqual(response.activity);
    },
  );

  it('keeps the comment snapshot exclusive to notes and rejects activity on a file', () => {
    const { schema } = openItem(id);
    expect(schema.safeParse({ ...arrival('canvas'), commentsDeferred: true }).success).toBe(false);
    expect(schema.safeParse(arrival('file')).success).toBe(false);
  });

  it('rejects activity on an otherwise valid closed page', () => {
    const locked = {
      ...arrival('canvas'),
      lock: { locked: true, unlockedUntil: null, lockItemId: id, selfLocked: true },
      children: null,
      schema: null,
      views: null,
      backlinks: null,
    };
    const { schema } = openItem(id);
    expect(schema.safeParse({ ...locked, activity: null }).success).toBe(true);
    expect(schema.safeParse(locked).success).toBe(false);
  });
});
