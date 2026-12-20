import { createNixClient, navigation } from '@nix/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadItemPath, replacePath } from '../../items/item-path';

const id = (n: number) => 'aacd0000-0000-4000-8000-' + String(n).padStart(12, '0');
const ws = id(1);
const node = (n: number, parentId: string | null) => ({
  id: id(n),
  parentId,
  title: 'Title ' + String(n),
  type: 'note',
  seq: n,
  hasChildren: n === 2,
  lifecycleState: 'active',
  noDelete: false,
  noChildren: false,
  collaboration: true,
  managedBy: null,
  defaultViewKind: null,
  hideChildren: null,
});
const root = node(2, null);
const target = node(3, root.id);
const response = {
  workspaceId: ws,
  path: [root, target],
  truncated: false,
  siblings: [target],
  nextCursor: null,
};
const client = () =>
  createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
afterEach(() => vi.unstubAllGlobals());

describe('revealing a linked tree item', () => {
  it('rejects an unexpected parent or target and a cross-workspace response', () => {
    const schema = navigation.itemPath(ws, target.id).schema;
    expect(schema.safeParse(response).success).toBe(true);
    for (const bad of [
      { ...response, workspaceId: id(6) },
      { ...response, path: [root, node(9, root.id)] },
      { ...response, path: [root, { ...target, parentId: id(7) }] },
      { ...response, siblings: [node(9, id(10))] },
    ])
      expect(schema.safeParse(bad).success).toBe(false);
  });

  it('restores complete pages and replaces only the revealed neighborhood', async () => {
    const first = Array.from({ length: 400 }, (_, i) => node(3 + i, root.id));
    const more = node(403, root.id);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...response, siblings: first, nextCursor: 'next' }))
      .mockResolvedValueOnce(Response.json({ ...response, siblings: [more] }));
    vi.stubGlobal('fetch', fetch);
    const result = await loadItemPath(client(), ws, target.id, new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    const other = node(501, null);
    const stale = node(505, root.id);
    const rows = replacePath([root, other, stale, node(506, stale.id)], result);
    expect(rows).toContainEqual(other);
    expect(rows.some((row) => row.id === stale.id || row.parentId === stale.id)).toBe(false);
    expect(rows.filter((row) => row.parentId === root.id)).toEqual([...first, more]);
    expect([...result.parents]).toEqual([root.id]);
  });

  it('discards a partial page after a relock and never requests individual ancestors', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...response,
          siblings: Array.from({ length: 400 }, (_, i) => node(3 + i, root.id)),
          nextCursor: 'next',
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { code: 'items.locked', status: 423 },
          { status: 423, headers: { 'content-type': 'application/problem+json' } },
        ),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(
      loadItemPath(client(), ws, target.id, new AbortController().signal),
    ).rejects.toMatchObject({ status: 423 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('drops an in-flight reveal on a workspace switch', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json(response))),
    );
    const read = loadItemPath(client(), ws, target.id, controller.signal);
    controller.abort();
    await expect(read).rejects.toBeDefined();
  });
});
