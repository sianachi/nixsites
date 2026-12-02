import type { MirrorItem, OutboxOperation } from '@nix/sync-core/mirror';
import {
  createInMemoryTokenStore,
  createNixClient,
  files,
  structure,
  views,
} from '@nix/api-client';
import { describe, expect, it, vi } from 'vitest';

import {
  createMirrorFetch,
  PROTECTED_SETTING,
  rememberKey,
  WORKSPACES_SETTING,
  type MirrorReader,
} from '../../offline/mirror-fetch';

const WS = '0199a000-0000-7000-8000-000000000001';
const ROOT = '0199a000-0000-7000-8000-000000000010';
const CHILD = '0199a000-0000-7000-8000-000000000011';
const FILE = '0199a000-0000-7000-8000-000000000012';
const VERSION = '0199a000-0000-7000-8000-0000000000f1';

function item(id: string, over: Partial<MirrorItem> = {}): MirrorItem {
  return {
    id,
    workspaceId: WS,
    parentId: null,
    type: 'note',
    title: id.slice(-2),
    seq: 1,
    revision: '1',
    lifecycleState: 'active',
    properties: {},
    computedProperties: null,
    schema: null,
    views: null,
    recurrence: null,
    noDelete: false,
    noChildren: false,
    managedBy: null,
    createdAt: '2026-10-01T09:00:00+00:00',
    updatedAt: null,
    canWrite: true,
    locked: false,
    canPersistBody: true,
    metadataExpiresAt: null,
    bodyDocId: null,
    bodyHeadSeq: null,
    file: null,
    ...over,
  };
}

const items = [
  item(ROOT, {
    schema: { properties: [{ key: 'status', label: 'Status', type: 'text' }] },
    views: { views: [{ id: 'v1', name: 'List', kind: 'list' }], default: 'v1' },
  }),
  item(CHILD, { parentId: ROOT, seq: 2 }),
  item(FILE, {
    parentId: ROOT,
    seq: 1,
    type: 'file',
    file: {
      versionId: VERSION,
      fileName: 'a.txt',
      mediaType: 'text/plain',
      byteLength: 3,
      sha256: 'x',
    },
  }),
];

function fakeStore(
  settings: Record<string, string> = {},
  extra: { outbox?: OutboxOperation[]; aliases?: Record<string, string>; refuse?: string } = {},
): MirrorReader {
  const outbox = extra.outbox ?? [];
  return {
    resolveItemId: (_workspaceId, id) => Promise.resolve(extra.aliases?.[id] ?? id),
    enqueue: (_ws, operation) => {
      if (extra.refuse !== undefined) return Promise.reject(new Error(extra.refuse));
      if (outbox.some((entry) => entry.operationId === operation.operationId))
        return Promise.reject(new Error('Outbox operation id already exists'));
      outbox.push(operation);
      if (operation.kind === 'create')
        items.push(item(operation.itemId, { title: operation.payload.title, revision: '0' }));
      return Promise.resolve();
    },
    listOutbox: () => Promise.resolve([...outbox]),
    readItems: (ids) =>
      Promise.resolve(
        items.filter((entry) =>
          ids.some((id) => id === entry.id || extra.aliases?.[id] === entry.id),
        ),
      ),
    listItems: () => Promise.resolve(items),
    searchItems: (_ws, q) => Promise.resolve(items.filter((entry) => entry.title.includes(q))),
    readWorkspaceList: () => Promise.resolve([{ id: WS, name: 'Home' }]),
    getSetting: (key) => Promise.resolve(settings[key] ?? null),
    getCheckpoint: () => Promise.resolve({ cursor: null, snapshot: null, sealed: false }),
    setSetting: (key, value) => {
      if (value !== null) settings[key] = value;
      return Promise.resolve();
    },
    subscribe: () => () => undefined,
  };
}

function setup(
  over: { bootOffline?: boolean; store?: MirrorReader | null; inner?: typeof fetch } = {},
) {
  const onReachability = vi.fn();
  const onUnlocked = vi.fn();
  const onWritten = vi.fn();
  const inner = over.inner ?? vi.fn(() => Promise.reject(new TypeError('Load failed')));
  const store = over.store === undefined ? fakeStore() : over.store;
  const run = createMirrorFetch({
    inner,
    store: () => store,
    readFile: (id) => Promise.resolve(id === FILE ? new Uint8Array([1, 2, 3]) : null),
    isBootOffline: () => over.bootOffline ?? false,
    onReachability,
    createBlobUrl: () => `blob:${location.origin}/abc`,
    onUnlocked,
    onWritten,
  });
  const get = async (path: string, init?: RequestInit) => run(`${location.origin}${path}`, init);
  return { get, inner, onReachability, onUnlocked, onWritten };
}

describe('mirror fetch router', () => {
  it('reads shared workspace rows from the current account after a store switch', async () => {
    const first = fakeStore();
    const second = { ...fakeStore(), listItems: () => Promise.resolve([]) };
    let active = first;
    const run = createMirrorFetch({
      inner: vi.fn(),
      store: () => active,
      readFile: vi.fn(),
      isBootOffline: () => true,
      onReachability: vi.fn(),
    });
    const url = `${location.origin}/api/v1/workspaces/${WS}/items`;
    expect(await (await run(url)).json()).toMatchObject({
      items: [expect.objectContaining({ id: ROOT })],
    });
    active = second;
    expect(await (await run(url)).json()).toMatchObject({ items: [] });
  });

  it('retries a workspace read after a temporary local storage error', async () => {
    const store = {
      ...fakeStore(),
      listItems: vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(items),
    };
    const { get } = setup({ store, bootOffline: true });
    const url = `/api/v1/workspaces/${WS}/items`;
    await get(url).catch(() => undefined);
    expect(await (await get(url)).json()).toMatchObject({
      items: [expect.objectContaining({ id: ROOT })],
    });
  });

  it.each([`/api/v1/workspaces/${WS}/items`, `/collab/documents/${ROOT}/updates`])(
    'sends a bound plan request to %s exactly once without consulting the mirror',
    async (path) => {
      const inner = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 409 })));
      const store = vi.fn(() => fakeStore());
      const run = createMirrorFetch({
        inner,
        store,
        readFile: () => Promise.resolve(null),
        isBootOffline: () => false,
        onReachability: vi.fn(),
      });
      const input = `${location.origin}${path}`;
      const init = {
        method: 'POST',
        headers: { 'X-Nix-Pet-Plan-Request': 'synthetic-exact-permit' },
        body: '{"type":"note","title":"Frozen exact title"}',
      };
      expect((await run(input, init)).status).toBe(409);
      expect(inner).toHaveBeenCalledExactlyOnceWith(input, init);
      expect(inner.mock.calls[0]?.[1]).toBe(init);
      expect(store).not.toHaveBeenCalled();
    },
  );

  it.each([`/api/v1/items/${ROOT}`, `/collab/documents/${ROOT}/updates`])(
    'refuses offline bound plan I/O to %s without a local answer or outbox write',
    async (path) => {
      const store = vi.fn(() => fakeStore());
      const inner = vi.fn<typeof fetch>();
      const run = createMirrorFetch({
        inner,
        store,
        readFile: () => Promise.resolve(null),
        isBootOffline: () => true,
        onReachability: vi.fn(),
      });
      const response = await run(`${location.origin}${path}`, {
        method: 'PATCH',
        headers: { 'X-Nix-Pet-Plan-Request': 'synthetic-exact-permit' },
        body: '{"title":"Frozen exact title"}',
      });
      expect(response.status).toBe(503);
      expect(inner).not.toHaveBeenCalled();
      expect(store).not.toHaveBeenCalled();
    },
  );

  it('retains a lost bound plan response as uncertainty without queuing or replaying', async () => {
    const outbox: OutboxOperation[] = [];
    const store = vi.fn(() => fakeStore({}, { outbox, aliases: { [CHILD]: ROOT } }));
    const inner = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('Response lost')));
    const run = createMirrorFetch({
      inner,
      store,
      readFile: () => Promise.resolve(null),
      isBootOffline: () => false,
      onReachability: vi.fn(),
    });
    const request = new Request(`${location.origin}/api/v1/items/${CHILD}`, {
      method: 'PATCH',
      headers: { 'X-Nix-Pet-Plan-Request': 'synthetic-exact-permit' },
      body: '{"title":"Frozen exact title"}',
    });
    await expect(run(request)).rejects.toThrow('Response lost');
    expect(inner).toHaveBeenCalledExactlyOnceWith(request, undefined);
    expect(store).not.toHaveBeenCalled();
    expect(outbox).toEqual([]);
  });

  it.each([400, 404, 409, 422])(
    'returns a bound plan response with status %s without rewriting IDs or retrying',
    async (status) => {
      const inner = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status })));
      const store = vi.fn(() => fakeStore({}, { aliases: { [CHILD]: ROOT } }));
      const run = createMirrorFetch({
        inner,
        store,
        readFile: () => Promise.resolve(null),
        isBootOffline: () => false,
        onReachability: vi.fn(),
      });
      const input = `${location.origin}/api/v1/items/${CHILD}`;
      const init = {
        method: 'PATCH',
        headers: { 'X-Nix-Pet-Plan-Request': 'synthetic-exact-permit' },
        body: `{"parentId":"${CHILD}"}`,
      };
      expect((await run(input, init)).status).toBe(status);
      expect(inner).toHaveBeenCalledExactlyOnceWith(input, init);
      expect(store).not.toHaveBeenCalled();
    },
  );

  it('passes through while connected and keeps the small boot reads', async () => {
    const settings: Record<string, string> = {};
    const inner = vi.fn(() => Promise.resolve(Response.json({ id: 'me' })));
    const { get, onReachability } = setup({
      inner: inner as unknown as typeof fetch,
      store: fakeStore(settings),
    });
    const response = await get('/api/v1/me');
    expect(await response.json()).toEqual({ id: 'me' });
    expect(onReachability).toHaveBeenCalledWith(true);
    await vi.waitFor(() => {
      expect(settings[rememberKey('/api/v1/me')]).toBe('{"id":"me"}');
    });
  });

  it('answers from the mirror when the network throws', async () => {
    const { get, onReachability } = setup();
    const response = await get(`/api/v1/workspaces/${WS}/items?parentId=${ROOT}`);
    expect(onReachability).toHaveBeenCalledWith(false);
    const body = (await response.json()) as {
      items: { id: string; hasChildren: boolean }[];
      nextCursor: null;
    };
    expect(body.items.map((entry) => entry.id)).toEqual([FILE, CHILD]);
    expect(body.nextCursor).toBeNull();
  });

  it('rethrows a network failure when there is no mirror, and never swallows an abort', async () => {
    await expect(setup({ store: null }).get('/api/v1/me')).rejects.toThrow('Load failed');
    const aborted = vi.fn(() => Promise.reject(new DOMException('x', 'AbortError')));
    await expect(
      setup({ inner: aborted as unknown as typeof fetch }).get('/api/v1/me'),
    ).rejects.toThrow();
  });

  it('serves roots with hasChildren, an item, its schema and views', async () => {
    const { get, inner } = setup({ bootOffline: true });
    const roots = (await (await get(`/api/v1/workspaces/${WS}/items`)).json()) as {
      items: { id: string; hasChildren: boolean }[];
    };
    expect(roots.items).toEqual([expect.objectContaining({ id: ROOT, hasChildren: true })]);
    expect(inner).not.toHaveBeenCalled();

    const one = (await (await get(`/api/v1/items/${CHILD}`)).json()) as { parentId: string };
    expect(one.parentId).toBe(ROOT);

    const schema = (await (await get(`/api/v1/items/${CHILD}/schema`)).json()) as {
      properties: { key: string }[];
      declared: unknown[];
      inherit: boolean;
    };
    expect(schema.properties.map((entry) => entry.key)).toEqual(['status']);
    expect(schema.declared).toEqual([]);

    const views = (await (await get(`/api/v1/items/${ROOT}/views`)).json()) as {
      views: unknown[];
      default: string;
    };
    expect(views).toMatchObject({ default: 'v1', hideDocument: false });
    expect(views.views).toHaveLength(1);
  });

  it('pages the item list', async () => {
    const { get } = setup({ bootOffline: true });
    const page = (await (
      await get(`/api/v1/workspaces/${WS}/items?parentId=${ROOT}&limit=1`)
    ).json()) as {
      items: { id: string }[];
      nextCursor: string;
    };
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBe('1');
    const rest = (await (
      await get(`/api/v1/workspaces/${WS}/items?parentId=${ROOT}&limit=1&cursor=1`)
    ).json()) as {
      items: { id: string }[];
      nextCursor: null;
    };
    expect(rest).toMatchObject({ items: [{ id: CHILD }], nextCursor: null });
  });

  it('resumes a partially downloaded list from Core’s last sibling sequence', async () => {
    const rows = [item(CHILD, { seq: 1000 }), item(FILE, { seq: 2000 })];
    const { get } = setup({ store: { ...fakeStore(), listItems: () => Promise.resolve(rows) } });
    const page = await get(`/api/v1/workspaces/${WS}/items?limit=50&cursor=1000`);
    expect(await page.json()).toMatchObject({ items: [{ id: FILE }], nextCursor: null });
  });

  it('preserves a full switcher and marks views whose inherited fields no longer fit', async () => {
    const configured = [
      { kind: 'list' },
      { kind: 'sheet' },
      { kind: 'gallery' },
      { kind: 'board', groupBy: 'gone' },
      { kind: 'timeline', dateProperty: 'status' },
      { kind: 'calendar', dateProperty: 'due' },
      { kind: 'matrix', groupBy: 'status', rowBy: 'missing' },
      { kind: 'chart', groupBy: 'status' },
      { kind: 'checklist' },
      { kind: 'outline' },
      { kind: 'query' },
      { kind: 'chat' },
    ].map((entry) => ({ ...entry, id: entry.kind, name: entry.kind }));
    const rows = [
      item(ROOT, {
        schema: {
          properties: [
            { key: 'status', type: 'select', options: ['Ready'] },
            { key: 'due', type: 'date' },
          ],
        },
      }),
      item(CHILD, {
        parentId: ROOT,
        views: { views: configured, default: 'sheet', hideDocument: true },
      }),
    ];
    const { get } = setup({
      store: {
        ...fakeStore(),
        readItems: (ids) => Promise.resolve(rows.filter((row) => ids.includes(row.id))),
      },
    });
    const response = await get(`/api/v1/items/${CHILD}/views`);
    expect(await response.json()).toMatchObject({
      views: configured,
      unrenderable: ['board', 'timeline', 'matrix', 'chat'],
      default: 'sheet',
      hideDocument: true,
    });
  });

  it('returns not found when a chart belongs to a trashed item', async () => {
    const removed = item(ROOT, { lifecycleState: 'deleted' });
    const { get } = setup({
      bootOffline: true,
      store: { ...fakeStore(), readItems: () => Promise.resolve([removed]) },
    });
    const response = await get(`/api/v1/items/${ROOT}/chart?view=removed`);
    expect(response.status).toBe(404);
  });

  it('keeps workspace query rows and aggregates available across a gateway outage', async () => {
    const { get, onReachability } = setup({
      inner: () => Promise.resolve(new Response(null, { status: 502 })),
    });
    const path = `/api/v1/workspaces/${WS}/query`;
    const rows = await get(path, { method: 'POST', body: '{}' });
    expect(rows.status).toBe(200);
    const count = await get(`${path}/aggregate`, {
      method: 'POST',
      body: JSON.stringify({ aggregate: { function: 'count' } }),
    });
    expect(await count.json()).toMatchObject({ count: items.length });
    expect(onReachability).toHaveBeenCalledWith(false);
  });

  it('lists workspaces from the kept list and searches the mirror', async () => {
    const kept = [{ id: WS, name: 'Home', kind: 'shared' }];
    const { get } = setup({
      bootOffline: true,
      store: fakeStore({ [WORKSPACES_SETTING]: JSON.stringify(kept) }),
    });
    expect(await (await get('/api/v1/workspaces')).json()).toEqual({
      items: kept,
      nextCursor: null,
    });
    expect(await (await get(`/api/v1/workspaces/${WS}`)).json()).toEqual(kept[0]);
    const found = (await (await get('/api/v1/search?q=10&limit=5')).json()) as {
      results: { id: string }[];
    };
    expect(found.results.map((hit) => hit.id)).toEqual([ROOT]);
  });

  it('honors a refreshed empty workspace list even when older display metadata remains', async () => {
    const store = {
      ...fakeStore({
        [WORKSPACES_SETTING]: JSON.stringify([{ id: WS, name: 'Archived workspace' }]),
      }),
      readWorkspaceList: () => Promise.resolve([]),
    };
    const { get } = setup({ bootOffline: true, store });
    expect(await (await get('/api/v1/workspaces')).json()).toEqual({ items: [], nextCursor: null });
    expect((await get(`/api/v1/workspaces/${WS}`)).status).toBe(404);
  });

  it('requires Core to search for pet sources', async () => {
    const { get, inner } = setup({ bootOffline: true });
    const response = await get(`/api/v1/search?q=10&petWorkspaceId=${WS}`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'offline.unavailable' });
    expect(inner).not.toHaveBeenCalled();
  });

  it('answers a file download with a capability for a blob of the stored bytes', async () => {
    const { get } = setup({ bootOffline: true });
    const capability = (await (await get(`/api/v1/items/${FILE}/file/download`)).json()) as {
      url: string;
      byteLength: number;
    };
    expect(capability.url).toBe(`blob:${location.origin}/abc`);
    expect(capability.byteLength).toBe(3);
    const missing = await get(`/api/v1/items/${FILE}/file/download?versionId=other`);
    expect(missing.status).toBe(404);
  });

  it('refuses a file read if its account closes while bytes are in flight', async () => {
    let admitted: MirrorReader | null = fakeStore();
    const createBlobUrl = vi.fn();
    const run = createMirrorFetch({
      inner: vi.fn(),
      store: () => admitted,
      readFile: () => {
        admitted = null;
        return Promise.resolve(new Uint8Array([1, 2, 3]));
      },
      isBootOffline: () => true,
      onReachability: () => undefined,
      createBlobUrl,
    });
    const reply = await run(`${location.origin}/api/v1/items/${FILE}/file/download`);
    expect(reply.status).toBe(404);
    expect(createBlobUrl).not.toHaveBeenCalled();
  });

  it('follows the download rule: html is an attachment, only a preview of a safe type is inline', async () => {
    const inline = (mediaType: string) =>
      item(FILE, {
        type: 'file',
        file: { versionId: VERSION, fileName: 'a', mediaType, byteLength: 3, sha256: 'x' },
      });
    const blobTypes: string[] = [];
    const ask = async (mediaType: string, query: string) => {
      const store = fakeStore();
      const real = store.readItems;
      store.readItems = (ids) =>
        ids.includes(FILE) ? Promise.resolve([inline(mediaType)]) : real(ids);
      const run = createMirrorFetch({
        inner: vi.fn(),
        store: () => store,
        readFile: () => Promise.resolve(new Uint8Array([1, 2, 3])),
        isBootOffline: () => true,
        onReachability: () => undefined,
        createBlobUrl: (_bytes, type) => {
          blobTypes.push(type);
          return 'blob:x';
        },
      });
      return (await (
        await run(`${location.origin}/api/v1/items/${FILE}/file/download${query}`)
      ).json()) as {
        mediaType: string;
        inline: boolean;
        unscanned: boolean;
      };
    };
    const html = await ask('text/html', '?preview=true');
    expect(html).toMatchObject({
      mediaType: 'application/octet-stream',
      inline: false,
      unscanned: true,
    });
    expect(await ask('image/png', '')).toMatchObject({
      mediaType: 'application/octet-stream',
      inline: false,
    });
    expect(await ask('image/png', '?preview=true')).toMatchObject({
      mediaType: 'image/png',
      inline: true,
      unscanned: true,
    });
    expect(await ask('image/svg+xml', '?preview=true')).toMatchObject({ inline: false });
    expect(blobTypes).toEqual([
      'application/octet-stream',
      'application/octet-stream',
      'image/png',
      'application/octet-stream',
    ]);
  });

  it('answers every other same-origin request locally while opened offline, never calling inner', async () => {
    const { get, inner } = setup({ bootOffline: true });
    const collab = await get('/collab/documents/abc/bundles');
    expect(collab.status).toBe(503);
    expect(((await collab.json()) as { code: string }).code).toBe('offline.unavailable');
    await get('/api/v1/pets');
    expect(inner).not.toHaveBeenCalled();
  });

  it('says plainly when something is not available offline or is a write', async () => {
    const { get } = setup({ bootOffline: true });
    const unknown = await get('/api/v1/pets');
    expect(unknown.status).toBe(503);
    expect(((await unknown.json()) as { code: string }).code).toBe('offline.unavailable');
    const write = await get(`/api/v1/items/${CHILD}`, { method: 'PATCH', body: '{}' });
    expect(write.status).toBe(503);
    expect(((await write.json()) as { code: string }).code).toBe('offline.read_only');
  });

  it('reports a successful online unlock so the workspace is rebuilt', async () => {
    const status = { value: 200 };
    const inner = vi.fn(() => Promise.resolve(new Response('{}', { status: status.value })));
    const { get, onUnlocked } = setup({ inner: inner as unknown as typeof fetch });
    await get('/api/v1/items/abc/unlock', { method: 'POST' });
    expect(onUnlocked).toHaveBeenCalledWith('abc');
    onUnlocked.mockClear();
    status.value = 403;
    await get('/api/v1/items/abc/unlock', { method: 'POST' });
    await get('/api/v1/items/abc/unlock');
    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it('reports an accepted item or workspace change, not reads, refusals or other routes', async () => {
    const status = { value: 200 };
    const inner = vi.fn(() => Promise.resolve(new Response('{}', { status: status.value })));
    const { get, onWritten } = setup({ inner: inner as unknown as typeof fetch });
    await get('/api/v1/items/abc', { method: 'PATCH', body: '{"title":"x"}' });
    await get('/api/v1/workspaces/w/items', { method: 'POST', body: '{}' });
    expect(onWritten).toHaveBeenCalledTimes(2);
    onWritten.mockClear();
    await get('/api/v1/items/abc');
    await get('/api/v1/workspaces/w/query', { method: 'POST', body: '{}' });
    await get('/api/v1/me/preferences', { method: 'PUT', body: '{}' });
    status.value = 409;
    await get('/api/v1/items/abc', { method: 'PATCH', body: '{"title":"x"}' });
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('reads the lock settings once across requests, and again after the store changes', async () => {
    const store = fakeStore();
    let changed: () => void = () => undefined;
    store.subscribe = (listener) => {
      changed = listener;
      return () => undefined;
    };
    const getSetting = vi.spyOn(store, 'getSetting');
    const { get } = setup({ store });
    await get(`/api/v1/items/${ROOT}`);
    await get(`/api/v1/items/${CHILD}`);
    const lockReads = (): number =>
      getSetting.mock.calls.filter(([key]) => key.startsWith('offline.') && !key.includes('cache'))
        .length;
    expect(lockReads()).toBe(2);
    changed();
    await get(`/api/v1/items/${ROOT}`);
    expect(lockReads()).toBe(4);
  });

  it('does not load a very large file into memory offline', async () => {
    const big = items.find((entry) => entry.id === FILE);
    const file = big?.file;
    if (big === undefined || file == null) throw new Error('fixture');
    big.file = { ...file, byteLength: 200 * 1024 * 1024 };
    try {
      const { get } = setup();
      const response = await get(`/api/v1/items/${FILE}/file/download`);
      expect(response.status).toBe(503);
      expect(((await response.json()) as { detail: string }).detail).toMatch(/too large/);
    } finally {
      big.file = file;
    }
  });

  it('does not intercept other origins', async () => {
    const inner = vi.fn(() => Promise.resolve(new Response('ok')));
    const run = createMirrorFetch({
      inner,
      store: () => null,
      readFile: () => Promise.resolve(null),
      isBootOffline: () => true,
      onReachability: () => undefined,
    });
    await run('https://files.example/x');
    expect(inner).toHaveBeenCalled();
  });

  describe('offline writes', () => {
    const post = (path: string, body: unknown, method = 'POST') =>
      ({ path, init: { method, body: JSON.stringify(body) } }) as const;

    it('queues a rename with the revision it saw and answers with the item', async () => {
      const outbox: OutboxOperation[] = [];
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      const { path, init } = post(`/api/v1/items/${CHILD}`, { title: 'Renamed' }, 'PATCH');
      const response = await get(path, init);
      expect(response.status).toBe(200);
      expect(((await response.json()) as { id: string }).id).toBe(CHILD);
      expect(outbox).toMatchObject([
        { kind: 'rename', itemId: CHILD, expectedRevision: '1', payload: { title: 'Renamed' } },
      ]);
    });

    it('queues a create under its idempotency key, once, and returns a local item', async () => {
      const outbox: OutboxOperation[] = [];
      const store = fakeStore({}, { outbox });
      const { get } = setup({ store });
      const key = '0199a000-0000-7000-8000-0000000000aa';
      const { path, init } = post(`/api/v1/workspaces/${WS}/items`, {
        type: 'note',
        title: 'New',
        parentId: ROOT,
        properties: null,
        idempotencyKey: key,
      });
      const first = await get(path, init);
      const second = await get(path, init);
      expect(first.status).toBe(201);
      const created = (await first.json()) as { id: string; title: string };
      expect(created.title).toBe('New');
      expect(((await second.json()) as { id: string }).id).toBe(created.id);
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({ kind: 'create', operationId: key, itemId: created.id });
    });

    it('keeps the same idempotency key when the answer to an online create is lost', async () => {
      const outbox: OutboxOperation[] = [];
      const sent: string[] = [];
      const inner = vi.fn((_input: unknown, init?: RequestInit) => {
        sent.push(typeof init?.body === 'string' ? init.body : '');
        return Promise.reject(new TypeError('Load failed'));
      });
      const { get } = setup({
        store: fakeStore({}, { outbox }),
        inner: inner as unknown as typeof fetch,
      });
      const { path, init } = post(`/api/v1/workspaces/${WS}/items`, { type: 'note', title: 'N' });
      expect((await get(path, init)).status).toBe(201);
      const key = (JSON.parse(sent[0] ?? '{}') as { idempotencyKey?: string }).idempotencyKey;
      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      expect(outbox[0]).toMatchObject({ kind: 'create', operationId: key });
    });

    it('refuses a reused offline create key when its original input differs', async () => {
      const outbox: OutboxOperation[] = [];
      const { get } = setup({ bootOffline: true, store: fakeStore({}, { outbox }) });
      const create = async (title: string, properties: Record<string, string>) => {
        const { path, init } = post(`/api/v1/workspaces/${WS}/items`, {
          type: 'note',
          title,
          properties,
          idempotencyKey: '0199a000-0000-7000-8000-0000000000ac',
        });
        return get(path, init);
      };
      const [first, retry] = await Promise.all([
        create('Original', { a: 'A', b: 'B' }),
        create('Original', { b: 'B', a: 'A' }),
      ]);
      expect(retry.status).toBe(201);
      expect(await retry.json()).toEqual(await first.json());
      expect((await create('Changed', { a: 'A', b: 'B' })).status).toBe(409);
      expect((await create('Original', { a: 'other', b: 'B' })).status).toBe(409);
      expect(outbox).toHaveLength(1);
    });

    it('queues trash as archive and property edits as changes', async () => {
      const outbox: OutboxOperation[] = [];
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      const trashed = await get(`/api/v1/items/${CHILD}`, { method: 'DELETE' });
      expect(trashed.status).toBe(204);
      const { path, init } = post(
        `/api/v1/items/${CHILD}/properties`,
        { properties: { status: 'done', old: null } },
        'PATCH',
      );
      await get(path, init);
      expect(outbox).toMatchObject([
        { kind: 'archive', itemId: CHILD },
        { kind: 'properties', itemId: CHILD, payload: { changes: { status: 'done', old: null } } },
      ]);
    });

    it('refuses writes the replay endpoint cannot carry, and cross-workspace moves', async () => {
      const outbox: OutboxOperation[] = [];
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      for (const [path, init] of [
        [`/api/v1/items/${CHILD}/restore`, { method: 'POST', body: '{}' }],
        [`/api/v1/items/${CHILD}/protection`, { method: 'PUT', body: '{}' }],
        [`/api/v1/workspaces/${WS}/structured-items`, { method: 'POST', body: '{}' }],
        [
          `/api/v1/items/${CHILD}/move`,
          { method: 'POST', body: JSON.stringify({ parentId: null, workspaceId: WS }) },
        ],
      ] as const) {
        const response = await get(path, init);
        expect(response.status).toBe(503);
        expect(((await response.json()) as { code: string }).code).toBe('offline.read_only');
      }
      expect(outbox).toEqual([]);
    });

    it('says why when the mirror will not take a change', async () => {
      const { get } = setup({
        store: fakeStore({}, { refuse: 'Item is not admitted for offline writes' }),
      });
      const { path, init } = post(`/api/v1/items/${CHILD}`, { title: 'x' }, 'PATCH');
      const response = await get(path, init);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { detail: string }).detail).toContain('not admitted');
    });

    it('re-asks the server with the real id once a temporary id has been replaced', async () => {
      const temp = '0199a000-0000-7000-8000-0000000000bb';
      const inner = vi.fn((input: RequestInfo | URL) => {
        const href = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
        return Promise.resolve(
          href.includes(temp) ? new Response('{}', { status: 404 }) : Response.json({ id: CHILD }),
        );
      });
      const { get } = setup({
        inner: inner as unknown as typeof fetch,
        store: fakeStore({}, { aliases: { [temp]: CHILD } }),
      });
      const response = await get(`/api/v1/items/${temp}`);
      expect(response.status).toBe(200);
      expect(inner).toHaveBeenLastCalledWith(
        expect.stringContaining(`/api/v1/items/${CHILD}`),
        undefined,
      );
    });

    it('preserves a title containing a temporary id when a rename needs the server id', async () => {
      const temp = '0199a000-0000-7000-8000-0000000000bb';
      const inner = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(Response.json({ id: CHILD }));
      const { get, onWritten } = setup({
        inner,
        store: fakeStore({}, { aliases: { [temp]: CHILD } }),
      });
      const { path, init } = post(`/api/v1/items/${temp}`, { title: `Reference ${temp}` }, 'PATCH');
      expect((await get(path, init)).status).toBe(200);
      expect(inner).toHaveBeenLastCalledWith(`${location.origin}/api/v1/items/${CHILD}`, init);
      expect(onWritten).toHaveBeenCalledOnce();
    });

    it('lists children under a remapped parent even when Core answers an unknown parent with an empty page', async () => {
      const temp = '0199a000-0000-7000-8000-0000000000bb';
      const inner = vi.fn<typeof fetch>((input) => {
        const href = input instanceof Request ? input.url : new URL(input).href;
        return Promise.resolve(Response.json({ items: href.includes(ROOT) ? [CHILD] : [] }));
      });
      const store = fakeStore({}, { aliases: { [temp]: ROOT } });
      const path = `/api/v1/workspaces/${WS}/items?parentId=${temp}`;
      expect(await (await setup({ inner, store }).get(path)).json()).toEqual({ items: [CHILD] });
      const local = await setup({ bootOffline: true, store }).get(path);
      const page = (await local.json()) as { items: { id: string }[] };
      expect(page.items.map((entry) => entry.id)).toContain(CHILD);
    });

    it('refuses strict create and property changes when replay cannot preserve strict validation', async () => {
      const outbox: OutboxOperation[] = [];
      const { get } = setup({ bootOffline: true, store: fakeStore({}, { outbox }) });
      for (const req of [
        post(`/api/v1/workspaces/${WS}/items`, { type: 'note', title: 'Strict', strict: true }),
        post(
          `/api/v1/items/${CHILD}/properties`,
          { properties: { memo: 'value' }, strict: true },
          'PATCH',
        ),
      ])
        expect((await get(req.path, req.init)).status).toBe(503);
      expect(outbox).toEqual([]);
    });
  });

  describe('responses parse with the real client schemas', () => {
    const HEX = 'a'.repeat(64);
    const stored = [
      item(ROOT, {
        schema: { properties: [{ key: 'status', type: 'select', options: ['A'] }] },
        views: {
          views: [
            { id: 'v1', name: 'List', kind: 'list' },
            { id: 'v1', name: 'Dupe', kind: 'list' },
          ],
          default: 'gone',
          hideDocument: true,
        },
      }),
      item(CHILD, {
        parentId: ROOT,
        schema: { inherit: true, properties: [{ key: 'due', label: 'Due', type: 'date' }] },
      }),
      item(FILE, {
        parentId: CHILD,
        type: 'file',
        file: {
          versionId: VERSION,
          fileName: 'p.png',
          mediaType: 'image/png',
          byteLength: 3,
          sha256: HEX,
        },
      }),
    ];
    const reader = {
      ...fakeStore(),
      readItems: (ids: string[]) => Promise.resolve(stored.filter((e) => ids.includes(e.id))),
    };
    const client = createNixClient({
      baseUrl: location.origin,
      tokens: createInMemoryTokenStore({
        initialAccessToken: 't',
        refresh: () => Promise.resolve(null),
      }),
      fetch: createMirrorFetch({
        inner: () => Promise.reject(new TypeError('Load failed')),
        store: () => reader,
        readFile: () => Promise.resolve(new Uint8Array([1, 2, 3])),
        isBootOffline: () => true,
        onReachability: () => undefined,
        createBlobUrl: () => `blob:${location.origin}/abc`,
      }),
    });

    it('merges the schema in Core order and fills the fields Core always sends', async () => {
      const schema = await client.query(structure.effectiveSchema(CHILD), { forceRefresh: true });
      expect(schema.properties.map((p) => p.key)).toEqual(['status', 'due']);
      expect(schema.properties[0]).toMatchObject({
        label: 'status',
        options: ['A'],
        required: false,
      });
      expect(schema.declared.map((p) => p.key)).toEqual(['due']);
    });

    it('resolves the views default like Core: dangling opens the document, hidden opens the first', async () => {
      const set = await client.query(views.containerViews(ROOT), { forceRefresh: true });
      expect(set.views.map((v) => v.id)).toEqual(['v1']);
      expect(set).toMatchObject({ default: 'v1', hideDocument: true, unrenderable: [] });
    });

    it('keeps an imported view with no name and ignores unknown kinds before resolving duplicate ids', async () => {
      const imported = item(ROOT, {
        views: {
          hideDocument: true,
          views: [
            { id: 'grid', kind: 'unknown', name: 'Unknown' },
            { id: 'grid', kind: 'sheet', sorts: [{ property: 'title', descending: true }] },
          ],
        },
      });
      const { get } = setup({
        store: { ...fakeStore(), readItems: () => Promise.resolve([imported]) },
      });
      const response = await get(`/api/v1/items/${ROOT}/views`);
      expect(await response.json()).toMatchObject({
        default: 'grid',
        views: [{ id: 'grid', name: 'grid', kind: 'sheet', sortBy: 'title', sortDescending: true }],
      });
    });

    it('answers the file record and the thumbnail capability', async () => {
      const record = await client.query(files.fileByItem(FILE), { forceRefresh: true });
      expect(record.current).toMatchObject({ fileName: 'p.png', previewable: true });
      const thumbnail = await client.query(files.thumbnailFile(FILE), { forceRefresh: true });
      expect(thumbnail.url).toBe(`blob:${location.origin}/abc`);
      expect(files.isOwnBlobUrl(thumbnail.url)).toBe(true);
    });
  });
});

describe('a workspace a password has closed', () => {
  const later = new Date(Date.now() + 60_000).toISOString();
  const entry = (over: Record<string, unknown>) => ({
    id: WS,
    name: 'Home',
    kind: 'personal',
    lifecycleState: 'active',
    ...over,
  });
  const status = async (settings: Record<string, string>, path: string) =>
    (await setup({ bootOffline: true, store: fakeStore(settings) }).get(path)).status;

  it('serves no items, search hits, files or writes, and lists only its name', async () => {
    const settings = {
      [WORKSPACES_SETTING]: JSON.stringify([
        entry({ passwordProtected: true, unlockedUntil: null }),
      ]),
    };
    expect(await status(settings, `/api/v1/workspaces/${WS}/items`)).toBe(404);
    expect(await status(settings, `/api/v1/items/${CHILD}`)).toBe(404);
    expect(await status(settings, `/api/v1/items/${FILE}/file`)).toBe(404);
    const { get } = setup({ bootOffline: true, store: fakeStore(settings) });
    const hits = (await (await get('/api/v1/search?q=11')).json()) as { results: unknown[] };
    expect(hits.results).toEqual([]);
    const listed = (await (await get(`/api/v1/workspaces/${WS}`)).json()) as Record<
      string,
      unknown
    >;
    expect(listed).toMatchObject({
      name: 'Home',
      passwordProtected: true,
      unlockedUntil: null,
      canRename: false,
    });
    const write = await get(`/api/v1/items/${CHILD}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'x' }),
    });
    expect(write.status).toBe(423);
  });

  it('serves a workspace whose unlock is still running, and closes one whose unlock ran out', async () => {
    const open = {
      [WORKSPACES_SETTING]: JSON.stringify([
        entry({ passwordProtected: true, unlockedUntil: later }),
      ]),
    };
    expect(await status(open, `/api/v1/items/${CHILD}`)).toBe(200);
    const ended = {
      [WORKSPACES_SETTING]: JSON.stringify([
        entry({ passwordProtected: true, unlockedUntil: '2000-01-01T00:00:00Z' }),
      ]),
    };
    expect(await status(ended, `/api/v1/items/${CHILD}`)).toBe(404);
  });

  it('keeps a recorded protected workspace closed when the cached list is unreadable, and ordinary ones open', async () => {
    const path = `/api/v1/items/${CHILD}`;
    const unreadable = {
      ...fakeStore(),
      getSetting: (key: string) =>
        key === PROTECTED_SETTING ? Promise.reject(new Error('disk busy')) : Promise.resolve(null),
    };
    expect((await setup({ store: unreadable, bootOffline: true }).get(path)).status).toBe(404);
    expect(await status({ [PROTECTED_SETTING]: '{}' }, path)).toBe(404);
    expect(
      await status(
        {
          [WORKSPACES_SETTING]: JSON.stringify([
            entry({ passwordProtected: true, unlockedUntil: 'invalid date' }),
          ]),
        },
        path,
      ),
    ).toBe(404);
    expect(
      await status(
        { [WORKSPACES_SETTING]: '{not json', [PROTECTED_SETTING]: JSON.stringify([WS]) },
        path,
      ),
    ).toBe(404);
    expect(
      await status(
        { [WORKSPACES_SETTING]: '{not json', [PROTECTED_SETTING]: JSON.stringify([]) },
        path,
      ),
    ).toBe(200);
    expect(await status({ [WORKSPACES_SETTING]: '{not json' }, path)).toBe(200);
    expect(
      await status({ [WORKSPACES_SETTING]: '{not json', [PROTECTED_SETTING]: '{not json' }, path),
    ).toBe(404);
  });
});

describe('habit and recurrence writes offline', () => {
  const HABIT = '0199a000-0000-7000-8000-0000000000a1';
  const TASK = '0199a000-0000-7000-8000-0000000000a2';
  const send = (method: string, body?: unknown): RequestInit => ({
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { 'Content-Type': 'application/json' },
  });
  const withItems = async (run: (outbox: OutboxOperation[]) => Promise<void>) => {
    const added = [
      item(HABIT, {
        type: 'page',
        revision: '5',
        properties: {
          $habit_frequency: 'daily',
          $habit_weekdays: [],
          $habit_timezone: 'UTC',
          $habit_start_date: '2020-01-01',
          $habit_target: 8,
          $habit_unit: 'glasses',
          $habit_reminder_time: null,
        },
      }),
      item(TASK, {
        revision: '6',
        properties: { due_date: '2026-03-01' },
        recurrence: { freq: 'daily', interval: 1 },
      }),
    ];
    items.push(...added);
    try {
      await run([]);
    } finally {
      for (const entry of added) items.splice(items.indexOf(entry), 1);
    }
  };

  it('queues a check-in as a request and shows it in the habit view at once', async () => {
    await withItems(async (outbox) => {
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      const day = '/api/v1/items/' + HABIT + '/habit/check-ins/2026-03-01';
      const put = await get(day, send('PUT', { completed: true, quantity: null }));
      expect(put.status).toBe(200);
      expect(outbox).toEqual([
        expect.objectContaining({
          kind: 'request',
          itemId: HABIT,
          expectedRevision: null,
          payload: { method: 'PUT', path: day, body: { completed: true, quantity: null } },
        }),
      ]);
      const read = async () =>
        (await (
          await get(`/api/v1/items/${HABIT}/habit?from=2026-03-01&to=2026-03-01`)
        ).json()) as {
          checkIns: { occurredOn: string; completed: boolean }[];
        };
      expect((await read()).checkIns).toEqual([
        expect.objectContaining({ occurredOn: '2026-03-01', completed: true }),
      ]);
      expect((await get(day, send('DELETE'))).status).toBe(204);
      expect((await read()).checkIns).toEqual([]);
    });
  });

  it('queues a completion and still refuses the habit settings and the rule itself', async () => {
    await withItems(async (outbox) => {
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      const done = await get(
        `/api/v1/items/${TASK}/recurrence/completions`,
        send('POST', { occurredOn: '2026-03-02' }),
      );
      expect(((await done.json()) as { occurredOn: string }).occurredOn).toBe('2026-03-02');
      expect(outbox).toEqual([expect.objectContaining({ kind: 'request', itemId: TASK })]);
      for (const refused of [
        get(`/api/v1/items/${HABIT}/habit`, send('PUT', { frequency: 'daily' })),
        get(`/api/v1/items/${TASK}/recurrence`, send('PUT', { freq: 'daily', interval: 1 })),
      ])
        expect(((await (await refused).json()) as { code: string }).code).toBe('offline.read_only');
      expect(outbox).toHaveLength(1);
    });
  });

  it('queues a protection change with what the device saw, and answers with the item', async () => {
    await withItems(async (outbox) => {
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      const response = await get(
        `/api/v1/items/${TASK}/protection`,
        send('PUT', { noDelete: true }),
      );
      expect(response.status).toBe(200);
      expect(outbox).toEqual([
        expect.objectContaining({
          kind: 'request',
          itemId: TASK,
          expectedRevision: null,
          payload: {
            method: 'PUT',
            path: `/api/v1/items/${TASK}/protection`,
            body: { noDelete: true, base: { noDelete: false, noChildren: false } },
          },
        }),
      ]);
    });
  });

  it('says plainly that pet protection, view setups, structured create and restore need a connection', async () => {
    await withItems(async (outbox) => {
      const { get } = setup({ store: fakeStore({}, { outbox }) });
      const refused: [string, string][] = [
        ['PUT', `/api/v1/items/${TASK}/pet-protection`],
        ['POST', `/api/v1/items/${TASK}/view-setups`],
        ['PUT', `/api/v1/items/${TASK}/view-setups/v1`],
        ['POST', `/api/v1/items/${TASK}/restore`],
        ['POST', `/api/v1/workspaces/${WS}/structured-items`],
        // A views write without the version the person saw is not queued either.
        ['PUT', `/api/v1/items/${TASK}/views`],
      ];
      for (const [method, path] of refused) {
        const response = await get(path, send(method, { views: [] }));
        expect(response.status).toBe(503);
        const problem = (await response.json()) as { code: string; detail: string };
        expect(problem.code).toBe('offline.read_only');
        expect(problem.detail).toMatch(/needs a connection/);
      }
      expect(outbox).toEqual([]);
    });
  });
});
