import { readFileSync } from 'node:fs';
import { compileCanvasPlan } from '@nix/companion/canvas-plan';
import { afterEach, describe, expect, it } from 'vitest';

import { readConfig } from '../core/config.ts';
import { jsonResponse, startServer, type FakeServer } from '../testing/testing.ts';
import { createServerCanvas } from './canvas-port.ts';
import { createServerTools } from './server-tools.ts';

const WS = '0192f0e0-0000-7000-8000-000000000001';
const ITEM = '0192f0e0-0000-7000-8000-000000000002';
const DOC = '0192f0e0-0000-7000-8000-000000000003';
const jwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor((Date.now() + 600_000) / 1000) })).toString('base64url')}.s`;
const plan = {
  elements: [
    { id: 'a', type: 'rectangle', x: 0, y: 0, width: 120, height: 60 },
    { id: 'b', type: 'ellipse', x: 240, y: 0, width: 120, height: 60 },
    { id: 'a-t', type: 'text', text: 'Start', containerId: 'a' },
    { id: 'ab', type: 'arrow', from: 'a', to: 'b' },
  ],
};

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** A Core that serves one canvas item and a collaboration service that keeps its update log. */
async function stack(item: object = { type: 'canvas', settings: {} }) {
  const updates: { seq: string; update: string }[] = [];
  server = await startServer((seen, res) => {
    if (seen.url.startsWith(`/api/v1/items/${ITEM}/lock`))
      return jsonResponse(res, 200, {
        locked: false,
        unlockedUntil: null,
        lockItemId: null,
        selfLocked: false,
      });
    if (seen.url.startsWith(`/api/v1/items/${ITEM}`))
      return jsonResponse(res, 200, {
        id: ITEM,
        workspaceId: WS,
        title: 'Graph',
        parentId: null,
        hasChildren: false,
        seq: 1,
        lifecycleState: 'active',
        properties: {},
        createdAt: '2026-11-10T00:00:00Z',
        updatedAt: '2026-11-10T00:00:00Z',
        isDeleted: false,
        ...item,
      });
    if (seen.method === 'GET' && seen.url.startsWith(`/documents/${ITEM}/updates`)) {
      const after = Number(new URL(seen.url, 'http://x').searchParams.get('after'));
      return jsonResponse(res, 200, {
        docId: DOC,
        headSeq: String(updates.length),
        updates: updates.slice(after),
      });
    }
    if (seen.method === 'POST' && seen.url.startsWith(`/documents/${ITEM}/updates`)) {
      const body = JSON.parse(seen.body) as { update: string };
      updates.push({ seq: String(updates.length + 1), update: body.update });
      return jsonResponse(res, 202, { docId: DOC, seq: String(updates.length) });
    }
    return jsonResponse(res, 404, { title: 'no', status: 404 });
  });
  const tools = createServerTools({
    ...readConfig({
      NIX_COMPANION_DATA_DIR: '/data',
      NIX_COMPANION_INTERNAL_SECRET: 's',
      NIX_COMPANION_API_URL: server.url,
      NIX_COMPANION_SERVER_TOOLS: 'all',
      NIX_COMPANION_COLLAB_URL: server.url,
    }),
  });
  if (tools === undefined) throw new Error('server tools are off');
  const call = (operation: string, extra: Record<string, string>, write = false) =>
    tools.run(
      {
        token: jwt,
        workspaceId: WS,
        timeZone: 'UTC',
        toolId: 't',
        claimId: 'c',
        args: JSON.stringify({
          operation,
          itemId: ITEM,
          parentId: '',
          title: '',
          markdown: '',
          query: '',
          propertiesJson: '',
          specJson: '',
          ...extra,
        }),
      },
      AbortSignal.timeout(5000),
      write,
    );
  return { call, updates };
}

describe('canvas tools through the server-side tools', () => {
  it('draws on an empty new canvas and reads the drawing back', async () => {
    const { call, updates } = await stack();
    const drawn = await call('edit_canvas', { specJson: JSON.stringify(plan) }, true);
    expect(drawn).toMatchObject({ kind: 'result', success: true });
    expect(drawn.kind === 'result' && drawn.text).toContain('Added 4, changed 0, removed 0');
    expect(updates).toHaveLength(1);

    const read = await call('read_canvas', { query: '{"limit":4}' });
    expect(read).toMatchObject({ kind: 'result', success: true, sourceItemIds: [ITEM] });
    const page = JSON.parse(read.kind === 'result' ? read.text : '{}') as {
      total: number;
      elements: { id: string }[];
    };
    expect(page.elements.length).toBeGreaterThan(0);
  });

  it('refuses a plan the canvas rules refuse, and writes nothing', async () => {
    const { call, updates } = await stack();
    const bad = await call(
      'edit_canvas',
      { specJson: JSON.stringify({ elements: [{ id: 'x', type: 'arrow', from: 'p', to: 'q' }] }) },
      true,
    );
    expect(bad).toMatchObject({ kind: 'result', success: false });
    expect(updates).toHaveLength(0);
  });

  it('answers a read of a note as a refusal, not a canvas read', async () => {
    const { call } = await stack({ type: 'note' });
    expect(await call('read_canvas', {})).toMatchObject({ kind: 'result', success: false });
  });
});

describe('createServerCanvas', () => {
  it('sends the acting token to the collaboration service only', async () => {
    const seen: string[] = [];
    const canvas = createServerCanvas('http://collab.test', 'turn-token', (input, init) => {
      const request = new Request(input, init);
      seen.push(`${request.url} ${request.headers.get('authorization') ?? ''}`);
      return Promise.resolve(Response.json({ docId: DOC, headSeq: '0', updates: [] }));
    });
    await canvas.read(ITEM, {}, AbortSignal.timeout(1000));
    expect(seen).toEqual([
      `http://collab.test/documents/${ITEM}/updates?after=0&fromCheckpoint=true Bearer turn-token`,
    ]);
  });
});

describe('the canvas skill', () => {
  it('ships a five-node graph plan that the real canvas schema compiles', () => {
    const text = readFileSync(new URL('../skills/canvas.txt', import.meta.url), 'utf8');
    const example = text.split('\n').find((line) => line.startsWith('  {"elements"'));
    const changes = compileCanvasPlan([], JSON.parse(example ?? '{}'), 1);
    const arrows = changes.filter(({ after }) => after.type === 'arrow');
    expect(changes.filter(({ after }) => after.type === 'ellipse')).toHaveLength(5);
    expect(changes.filter(({ after }) => after.type === 'text')).toHaveLength(5);
    expect(arrows).toHaveLength(5);
  });
});
