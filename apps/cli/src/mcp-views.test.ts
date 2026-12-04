import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWorkspaceMcpServer } from './mcp.ts';
import { openSession, type FetchImpl } from './session.ts';

const ITEM = '11111111-1111-4111-8111-111111111111';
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

  it('refuses to remove the last view and an unknown view without writing', async () => {
    const puts: unknown[] = [];
    const client = await connect(['a'], puts);
    const last = await client.callTool({
      name: 'remove_view',
      arguments: { itemId: ITEM, viewId: 'a' },
    });
    const unknown = await client.callTool({
      name: 'remove_view',
      arguments: { itemId: ITEM, viewId: 'zzz' },
    });
    expect(last.isError).toBe(true);
    expect(unknown.isError).toBe(true);
    expect(puts).toEqual([]);
    await client.close();
  });
});
