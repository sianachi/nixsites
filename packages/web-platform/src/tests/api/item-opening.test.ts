import { beginItemSelection, cancelItemSelection } from '../../api/item-selection';
import { createNixClient, navigation, type NixClient } from '@nix/api-client';
import { item } from '@nix/web-foundation/testing/api-stub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createItemOpening } from '../../api/item-opening';

const id = '11111111-1111-4111-8111-111111111111';
const row = item({ id, title: 'Test' });
const snapshot = {
  item: row,
  lock: { locked: false, unlockedUntil: null, lockItemId: null, selfLocked: false },
  children: { items: [], nextCursor: null },
  schema: { properties: [], declared: [], inherit: true },
  views: { views: [], unrenderable: [], default: 'document' },
  backlinks: { count: 0, truncated: false },
  comments: { threads: [], revision: 4, canComment: false, enabled: true },
  commentsDeferred: false,
};

function testClient(): NixClient {
  return createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('test'),
      refreshAccessToken: () => Promise.resolve('test'),
    },
  });
}
afterEach(() => vi.unstubAllGlobals());
describe('opening a note', () => {
  it('shares a pending read across consumers, seeds comments once and never reuses a grant', async () => {
    const request = vi.fn(() => Promise.resolve(Response.json(snapshot)));
    vi.stubGlobal('fetch', request);
    const client = testClient();
    const opening = createItemOpening(client, id);
    const a = new AbortController();
    const b = new AbortController();
    const first = opening.read(a.signal);
    const second = opening.read(b.signal);
    a.abort();
    await expect(first).rejects.toBeDefined();
    expect((await second).item.id).toBe(id);
    expect(request).toHaveBeenCalledTimes(1);
    expect(opening.takeComments()?.revision).toBe(4);
    expect(opening.takeComments()).toBeNull();
    expect(client.cache.peek(['items', id, 'open'])).toBeUndefined();
    await createItemOpening(client, id).read(b.signal);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('rejects wrong parents, unexpected row identity, missing comments and partial protected data', () => {
    const schema = navigation.openItem(id).schema;
    expect(schema.safeParse(snapshot).success).toBe(true);
    expect(schema.safeParse({ ...snapshot, item: { ...row, id: row.workspaceId } }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({ ...snapshot, children: { items: [row], nextCursor: null } }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...snapshot, comments: null }).success).toBe(false);
    expect(schema.safeParse({ ...snapshot, comments: null, commentsDeferred: true }).success).toBe(
      true,
    );
    expect(
      schema.safeParse({ ...snapshot, lock: { ...snapshot.lock, locked: true, lockItemId: id } })
        .success,
    ).toBe(false);
  });
  it('keeps a masked refusal and makes no fallback read', async () => {
    const request = vi.fn(() =>
      Promise.resolve(
        Response.json(
          { code: 'items.not_found', status: 404 },
          { status: 404, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );
    vi.stubGlobal('fetch', request);
    const opening = createItemOpening(testClient(), id);
    await expect(opening.read(new AbortController().signal)).rejects.toMatchObject({
      status: 404,
      code: 'items.not_found',
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(opening.takeComments()).toBeNull();
  });

  it('hands an already resolved click to all initial consumers exactly once', async () => {
    const request = vi.fn(() => Promise.resolve(Response.json(snapshot)));
    vi.stubGlobal('fetch', request);
    const client = testClient();
    const signal = new AbortController().signal;
    beginItemSelection(client, id);
    beginItemSelection(client, id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const opening = createItemOpening(client, id);
    const [a, b] = await Promise.all([opening.read(signal), opening.read(signal)]);
    expect(a.item.id).toBe(id);
    expect(b.item.id).toBe(id);
    expect(request).toHaveBeenCalledTimes(1);
    await createItemOpening(client, id).read(signal);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('does not retry a refusal and drops a handoff when the item is invalidated', async () => {
    const request = vi.fn(() =>
      Promise.resolve(
        Response.json(
          { code: 'items.locked', status: 423 },
          { status: 423, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );
    vi.stubGlobal('fetch', request);
    const client = testClient();
    const signal = new AbortController().signal;
    beginItemSelection(client, id);
    await expect(createItemOpening(client, id).read(signal)).rejects.toMatchObject({
      status: 423,
    });
    expect(request).toHaveBeenCalledTimes(1);
    beginItemSelection(client, id);
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2);
    });
    client.cache.invalidatePrefix(['items', id]);
    await expect(createItemOpening(client, id).read(signal)).rejects.toMatchObject({
      status: 423,
    });
    expect(request).toHaveBeenCalledTimes(3);
    cancelItemSelection(client);
  });
});
