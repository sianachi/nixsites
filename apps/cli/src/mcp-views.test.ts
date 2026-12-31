import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWorkspaceMcpServer } from './mcp.ts';
import { openSession, type FetchImpl } from './session.ts';

const ITEM = '11111111-1111-4111-8111-111111111111';
const WORKSPACE = '33333333-3333-4333-8333-333333333333';
const view = (id: string) => ({ id, name: id, kind: 'table' });

async function connect(ids: string[], puts: unknown[]) {
  const fetchImpl: FetchImpl = (url, init) => {
    if (url.endsWith('/public/v1/auth/token'))
      return Promise.resolve(
        Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
      );
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as { views: { id: string }[] };
      puts.push(body);
      return Promise.resolve(
        Response.json({ views: body.views, unrenderable: [], default: 'a', hideDocument: false }),
      );
    }
    return Promise.resolve(
      Response.json({
        views: ids.map(view),
        unrenderable: [],
        default: ids[0],
        hideDocument: false,
        version: 'v1',
      }),
    );
  };
  vi.stubGlobal('fetch', fetchImpl);
  const server = await createWorkspaceMcpServer({
    resolve: () =>
      Promise.resolve(
        openSession({ profile: { apiUrl: 'http://nix.test', token: 'nixpat_owner' }, fetchImpl }),
      ),
  });
  const client = new Client({ name: 'views-test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const item = {
  id: ITEM,
  workspaceId: WORKSPACE,
  parentId: null,
  type: 'note',
  title: 'Tasks',
  hasChildren: false,
  seq: 1,
  lifecycleState: 'active',
  properties: {},
  createdAt: '2026-10-09T09:00:00.000Z',
  updatedAt: '2026-10-09T09:00:00.000Z',
};
const schema = {
  declared: [],
  inherit: true,
  properties: [
    { key: 'status', label: 'Status', type: 'select', options: ['New'], required: false },
  ],
};
const VERSION = 'a'.repeat(64);

/** A server with real view shapes and a schema, for the checked `patch` path. */
async function connectChecked(puts: unknown[], ids = ['a', 'b']) {
  const full = (id: string) => ({ id, name: id, kind: 'list', columns: ['title'] });
  const fetchImpl: FetchImpl = (url, init) => {
    if (url.endsWith('/public/v1/auth/token'))
      return Promise.resolve(
        Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
      );
    if (url.endsWith('/lock'))
      return Promise.resolve(
        Response.json({ locked: false, selfLocked: false, unlockedUntil: null, lockItemId: null }),
      );
    if (url.endsWith(`/items/${ITEM}`)) return Promise.resolve(Response.json(item));
    if (url.endsWith('/schema')) return Promise.resolve(Response.json(schema));
    if (url.endsWith('/view-setups')) {
      const body = JSON.parse(init?.body as string) as { views: unknown[] };
      if (JSON.stringify(body).includes('Refused'))
        return Promise.resolve(
          Response.json(
            { title: 'Refused', status: 403, code: 'auth.forbidden', detail: 'It requires write.' },
            { status: 403, headers: { 'content-type': 'application/problem+json' } },
          ),
        );
      if (JSON.stringify(body).includes('Broken'))
        return Promise.resolve(Response.json({}, { status: 500 }));
      puts.push(body);
      return Promise.resolve(Response.json({ item, publicForm: null }));
    }
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as { views: unknown[] };
      puts.push(body);
      return Promise.resolve(
        Response.json({ views: body.views, unrenderable: [], default: 'a', hideDocument: false }),
      );
    }
    return Promise.resolve(
      Response.json({
        views: ids.map(full),
        unrenderable: [],
        default: 'a',
        hideDocument: false,
        version: VERSION,
      }),
    );
  };
  vi.stubGlobal('fetch', fetchImpl);
  const server = await createWorkspaceMcpServer({
    resolve: () =>
      Promise.resolve(
        openSession({ profile: { apiUrl: 'http://nix.test', token: 'nixpat_owner' }, fetchImpl }),
      ),
  });
  const client = new Client({ name: 'views-test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

describe('view tools', () => {
  it('reorders a view and writes the set back at the version it read', async () => {
    const puts: { views: { id: string }[]; expectedVersion?: string }[] = [];
    const client = await connect(['a', 'b', 'c'], puts);
    const result = await client.callTool({
      name: 'update_view',
      arguments: { itemId: ITEM, viewId: 'c', position: 0, changes: { name: 'First' } },
    });
    expect(result.isError).toBeFalsy();
    expect(puts[0]?.views.map((v) => v.id)).toEqual(['c', 'a', 'b']);
    expect(puts[0]).toMatchObject({ expectedVersion: 'v1', default: 'a' });
    await client.close();
  });

  it('keeps the document visible when removing the default view through the shared compiler', async () => {
    const puts: unknown[] = [];
    const client = await connectChecked(puts);
    try {
      const result = await client.callTool({
        name: 'remove_view',
        arguments: { itemId: ITEM, viewId: 'a', confirm: true },
      });
      expect(result.isError).toBeFalsy();
      expect(puts).toMatchObject([
        {
          views: [{ id: 'b' }],
          default: 'document',
          hideDocument: false,
          expectedVersion: VERSION,
        },
      ]);
    } finally {
      await client.close();
    }
  });

  it('refuses to remove the last view and an unknown view without writing', async () => {
    const puts: unknown[] = [];
    const client = await connectChecked(puts, ['a']);
    const last = await client.callTool({
      name: 'remove_view',
      arguments: { itemId: ITEM, viewId: 'a', confirm: true },
    });
    const unknown = await client.callTool({
      name: 'remove_view',
      arguments: { itemId: ITEM, viewId: 'zzz', confirm: true },
    });
    expect(last.isError).toBe(true);
    expect(unknown.isError).toBe(true);
    expect(puts).toEqual([]);
    await client.close();
  });

  it('patches one view: adds a column and a filter, makes it the default, and keeps the other view', async () => {
    const puts: { views: { id: string; columns: string[]; filters: unknown[] }[] }[] = [];
    const client = await connectChecked(puts);
    const filter = { property: 'status', operator: 'equals', value: 'New' };
    const result = await client.callTool({
      name: 'update_view',
      arguments: {
        itemId: ITEM,
        viewId: 'b',
        patch: { addColumns: ['status'], addFilters: [filter], makeDefault: true },
      },
    });
    expect(result.isError).toBeFalsy();
    expect(puts[0]).toMatchObject({ default: 'b', expectedVersion: VERSION });
    expect(puts[0]?.views[0]).toMatchObject({ id: 'a', columns: ['title'], filters: [] });
    expect(puts[0]?.views[1]).toMatchObject({ columns: ['title', 'status'], filters: [filter] });
    await client.close();
  });

  it('refuses a patch that names what the view does not have, without writing', async () => {
    const puts: unknown[] = [];
    const client = await connectChecked(puts);
    const result = await client.callTool({
      name: 'update_view',
      arguments: { itemId: ITEM, viewId: 'b', patch: { removeColumns: ['status'] } },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('is not a column of this view');
    expect(puts).toEqual([]);
    await client.close();
  });

  it('adds a checked view in one call and refuses one that groups by a missing field', async () => {
    const puts: { views: { id: string; name: string }[] }[] = [];
    const client = await connectChecked(puts);
    const add = (groupBy: string, name = 'By status') =>
      client.callTool({
        name: 'add_view',
        arguments: {
          workspaceId: WORKSPACE,
          itemId: ITEM,
          spec: { views: [{ kind: 'board', name, groupBy }] },
        },
      });
    const refused = await add('missing');
    expect(refused.isError).toBe(true);
    expect(puts).toEqual([]);
    const added = await add('status');
    expect(added.isError, JSON.stringify(added.content)).toBeFalsy();
    expect(puts).toHaveLength(1);
    expect(puts[0]?.views.map((entry) => entry.name)).toEqual(['By status']);
    // Core's refusal keeps its words; a failure that may have saved says what to read first.
    expect(JSON.stringify((await add('status', 'Refused')).content)).toContain('requires write');
    expect(JSON.stringify((await add('status', 'Broken')).content)).toContain(
      `structure_read with itemId ${ITEM}`,
    );
    await client.close();
  });
});
