import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { nixSchema } from '@nix/editor-schema';
import { createWorkspaceMcpServer } from './mcp.ts';
import { openSession, type FetchImpl } from './session.ts';

const ITEM = '11111111-1111-4111-8111-111111111111';
const WORKSPACE = '33333333-3333-4333-8333-333333333333';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('edit_note changes a passage, appends, and refuses in its own tool names without writing', async () => {
  const note = prosemirrorJSONToYDoc(
    nixSchema,
    {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Buy milk' }] }],
    },
    'default',
  );
  const posts: string[] = [];
  const fetchImpl: FetchImpl = (url, init) => {
    if (url.endsWith('/public/v1/auth/token'))
      return Promise.resolve(
        Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
      );
    if (url.includes('/api/v1/items/'))
      return Promise.resolve(
        Response.json({
          id: ITEM,
          workspaceId: WORKSPACE,
          parentId: null,
          type: 'note',
          title: 'Shopping',
          hasChildren: false,
          seq: 1,
          lifecycleState: 'active',
          properties: {},
          createdAt: '2026-10-09T09:00:00.000Z',
          updatedAt: '2026-10-09T09:00:00.000Z',
        }),
      );
    if (init?.method === 'POST') {
      const { update } = JSON.parse(init.body as string) as { update: string };
      Y.applyUpdate(note, new Uint8Array(Buffer.from(update, 'base64')));
      posts.push(update);
      return Promise.resolve(Response.json({ seq: String(posts.length + 1) }));
    }
    return Promise.resolve(
      Response.json({
        docId: 'd1',
        headSeq: 1,
        schemaVersion: 8,
        hasMore: false,
        updates: [{ seq: 1, update: Buffer.from(Y.encodeStateAsUpdate(note)).toString('base64') }],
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
  const client = new Client({ name: 'edit-note-test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  const edit = (value: object) =>
    client.callTool({ name: 'edit_note', arguments: { itemId: ITEM, edit: value } });

  const passage = await edit({ kind: 'passage', find: 'milk', replace: 'oat milk' });
  expect(passage.isError).toBeFalsy();
  expect(JSON.stringify(passage.content)).toContain('Buy oat milk');
  expect(JSON.stringify(passage.content)).toContain(`http://nix.test/w/${WORKSPACE}?item=${ITEM}`);
  expect((await edit({ kind: 'append', markdown: 'Call Sam' })).isError).toBeFalsy();
  expect(note.getXmlFragment('default').toJSON()).toBe(
    '<paragraph>Buy oat milk</paragraph><paragraph>Call Sam</paragraph>',
  );

  const refused = await edit({ kind: 'section', heading: 'Plans', markdown: 'x' });
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused.content)).toContain('edit_note with kind append');
  expect(JSON.stringify(refused.content)).not.toContain('nix_');
  expect(posts).toHaveLength(2);
  await client.close();
});
