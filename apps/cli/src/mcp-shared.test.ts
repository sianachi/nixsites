import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWorkspaceMcpServer } from './mcp.ts';
import { browserOrigin, itemUrl } from './mcp-support.ts';
import { openSession, type FetchImpl } from './session.ts';
import { z } from 'zod';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const row = (id: string) => ({
  id,
  workspaceId,
  parentId: null,
  type: 'note',
  title: 'Row',
  hasChildren: false,
  seq: 1,
  lifecycleState: 'active',
  properties: {},
  createdAt: '2026-10-09T09:00:00.000Z',
  updatedAt: '2026-10-09T09:00:00.000Z',
});

describe('shared workspace tools', () => {
  it('keeps host addresses private on HTTP and supports split web and API origins on stdio', () => {
    const session = openSession({
      profile: { apiUrl: 'https://core.private.test/api', token: 'unused-test-only' },
    });
    const item = '11111111-1111-4111-8111-111111111112';
    const path = '/w/' + workspaceId + '?item=' + item;
    expect(itemUrl(session, workspaceId, item, {})).toBe('https://core.private.test' + path);
    expect(itemUrl(session, workspaceId, item, { transport: 'http' })).toBe(path);
    expect(itemUrl(session, workspaceId, item, { publicOrigin: 'https://app.example/mcp' })).toBe(
      'https://app.example' + path,
    );
    for (const publicOrigin of [
      'file:///etc',
      'https://name:pw@app.example',
      'wrong',
      'javascript:alert(1)',
    ]) {
      expect(browserOrigin(session, { transport: 'http', publicOrigin })).toBe('');
    }
  });

  it('writes nothing if the view container is protected when a row is edited through it', async () => {
    const containerId = '11111111-1111-4111-8111-111111111112';
    const itemId = '11111111-1111-4111-8111-111111111113';
    const requests: string[] = [];
    const fetchImpl: FetchImpl = (url) => {
      if (url.endsWith('/public/v1/auth/token'))
        return Promise.resolve(
          Response.json({ accessToken: 'test', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      const path = new URL(url).pathname;
      requests.push(path);
      if (path === `/api/v1/items/${itemId}`) return Promise.resolve(Response.json(row(itemId)));
      const locked = path.endsWith('/' + containerId + '/lock');
      return Promise.resolve(
        Response.json({
          locked,
          selfLocked: locked,
          unlockedUntil: null,
          lockItemId: locked ? containerId : null,
        }),
      );
    };
    const server = await createWorkspaceMcpServer({
      transport: 'http',
      resolve: () =>
        Promise.resolve(
          openSession({ profile: { apiUrl: 'http://nix.test', token: 'nixpat_test' }, fetchImpl }),
        ),
    });
    const client = new Client({ name: 'protected-preview-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    vi.stubGlobal('fetch', fetchImpl);
    try {
      await Promise.all([server.connect(b), client.connect(a)]);
      const result = await client.callTool({
        name: 'set_item_properties',
        arguments: {
          itemId,
          view: { containerId, viewId: 'schedule' },
          properties: { due: '2099-10-09' },
        },
      });
      expect(result.isError).toBe(true);
      const [error] = z.array(z.object({ text: z.string() })).parse(result.content);
      expect(error?.text).toContain(`Item ${containerId} is locked. Nothing was changed`);
      expect(requests).toEqual([
        `/api/v1/items/${itemId}`,
        `/api/v1/items/${itemId}/lock`,
        `/api/v1/items/${containerId}/lock`,
      ]);
    } finally {
      vi.unstubAllGlobals();
      await client.close();
      await server.close();
    }
  });

  it('keeps one name for each action, without companion names or an approval step', async () => {
    let sessions = 0;
    const server = await createWorkspaceMcpServer({
      transport: 'http',
      resolve: () => {
        sessions++;
        return Promise.reject(new Error('unexpected session'));
      },
    });
    const client = new Client({ name: 'shared-names-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      for (const query of [
        'read_view',
        'add_view',
        'create_entries',
        'edit_fields',
        'complete_task',
      ]) {
        const result = await client.callTool({
          name: 'find_nix_action',
          arguments: { query, limit: 1 },
        });
        const text = z.array(z.object({ text: z.string() })).parse(result.content)[0]?.text ?? '';
        expect(text).toContain(`"tool":"${query}"`);
        expect(text).not.toMatch(/\bnix_|previewId|approval/);
      }
      for (const [name, input] of [
        ['nix_read_item', { workspaceId, itemId: workspaceId }],
        ['nix_run_action', { workspaceId, actionId: 'CreateAutomation', body: {} }],
        ['remember', { workspaceId, fact: 'private' }],
        ['web_read', { workspaceId, url: 'https://example.org' }],
        ['read_view', { itemId: workspaceId, query: { viewId: 'one' } }],
        [
          'set_item_properties',
          {
            itemId: workspaceId,
            properties: { stage: 'Done' },
            view: { containerId: workspaceId, viewId: 'x', other: true },
          },
        ],
      ] as const) {
        const result = await client.callTool({ name, arguments: input });
        expect(result.isError, name).toBe(true);
      }
      expect(sessions).toBe(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
