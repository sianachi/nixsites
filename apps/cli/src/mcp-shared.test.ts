import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWorkspaceMcpServer } from './mcp.ts';
import { browserOrigin, itemUrl } from './mcp-support.ts';
import { workspaceTools } from '@nix/companion/tool-catalog';
import { checkSharedReview } from './mcp-shared.ts';
import { openSession, type FetchImpl } from './session.ts';
import { z } from 'zod';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const credential = () =>
  openSession({ profile: { apiUrl: 'http://localhost', token: 'unused-test-only' } }).tokens;
describe('shared workspace tool review', () => {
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

  it('binds one confirmation to the session and expires it even without a change', () => {
    const first = credential(),
      second = credential();
    const preview = checkSharedReview(first, 'request A', false, undefined, 10);
    expect(preview).toBeTruthy();
    expect(() => checkSharedReview(second, 'request A', true, preview, 11)).toThrow(/preview/);
    expect(checkSharedReview(first, 'request A', true, preview, 12)).toBeUndefined();
    expect(() => checkSharedReview(first, 'request A', true, preview, 13)).toThrow(/preview/);
    const expired = checkSharedReview(first, 'request A', false, undefined, 20);
    expect(() => checkSharedReview(first, 'request A', true, expired, 300020)).toThrow(/expired/);
  });
  it('invalidates a replaced review and consumes mismatched attempts without applying', () => {
    const owner = credential();
    const original = checkSharedReview(owner, 'request A', false);
    const replacement = checkSharedReview(owner, 'request A', false);
    expect(() => checkSharedReview(owner, 'request A', true, original)).toThrow(/preview/);
    expect(() => checkSharedReview(owner, 'request B', true, replacement)).toThrow(/preview/);
    expect(() => checkSharedReview(owner, 'request A', true, replacement)).toThrow(/preview/);
    expect(() => checkSharedReview(owner, 'request B', true)).toThrow(/preview/);
  });
  it('withholds old values if the view container is protected when the row is reviewed', async () => {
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
        name: 'nix_set_properties',
        arguments: {
          workspaceId,
          itemId,
          view: { containerId, viewId: 'schedule' },
          properties: { due: '2099-10-09' },
        },
      });
      expect(result.isError).toBe(true);
      const [error] = z.array(z.object({ text: z.string() })).parse(result.content);
      expect(error?.text).toContain('Protected changes');
      expect(requests).toEqual([
        `/api/v1/items/${itemId}/lock`,
        `/api/v1/items/${containerId}/lock`,
      ]);
    } finally {
      vi.unstubAllGlobals();
      await client.close();
      await server.close();
    }
  });

  it('advertises exact shared tools on HTTP and refuses hidden host capabilities before opening a session', async () => {
    let sessions = 0;
    const server = await createWorkspaceMcpServer({
      transport: 'http',
      resolve: () => {
        sessions++;
        return Promise.reject(new Error('unexpected session'));
      },
    });
    const client = new Client({ name: 'shared-review-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      for (const query of [
        'nix_read_view',
        'nix_add_view',
        'nix_update_view',
        'nix_remove_view',
        'nix_set_properties',
        'nix_create_entries',
        'nix_run_action',
      ]) {
        const result = await client.callTool({
          name: 'find_nix_action',
          arguments: { query, limit: 1 },
        });
        const text = z.array(z.object({ text: z.string() })).parse(result.content)[0]?.text;
        const found = z
          .object({ tools: z.array(z.object({ tool: z.string(), description: z.string() })) })
          .parse(JSON.parse(text ?? '{}'));
        expect(found.tools[0]?.tool).toBe(query);
        const shared = workspaceTools().find((tool) => tool.name === query);
        expect(shared).toBeDefined();
        expect(found.tools[0]?.description.startsWith(shared?.description ?? '')).toBe(true);
      }
      for (const [name, input] of [
        ['nix_remember', { workspaceId, fact: 'private' }],
        ['nix_web_read', { workspaceId, url: 'https://example.org' }],
        ['nix_run_action', { workspaceId, actionId: 'SavePetProviderKey', body: {} }],
        ['nix_run_action', { workspaceId, actionId: 'CreateAccessToken', body: {} }],
        ['nix_run_action', { workspaceId, actionId: 'DeleteWorkspace', body: {} }],
        ['nix_run_action', { workspaceId, actionId: 'GetItem', path: { itemId: workspaceId } }],
        ['nix_run_action', { workspaceId, actionId: 'ListTrash' }],
        [
          'nix_run_action',
          { workspaceId, actionId: 'CreatePetRun', body: { brief: 'Unattended' } },
        ],
        ['nix_run_action', { workspaceId, actionId: 'ListWorkspacePetRuns' }],
        [
          'nix_run_action',
          { workspaceId, actionId: 'GetPetRun', path: { itemId: workspaceId, runId: workspaceId } },
        ],
        [
          'nix_set_properties',
          {
            workspaceId,
            itemId: workspaceId,
            properties: { stage: 'Done' },
            view: { containerId: workspaceId, viewId: 'x', other: true },
          },
        ],
        ['nix_read_view', { itemId: workspaceId, query: { viewId: 'one' } }],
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
