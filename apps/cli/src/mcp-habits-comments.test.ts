import { afterEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWorkspaceMcpServer } from './mcp.ts';
import { openSession } from './session.ts';

const HABIT = '11111111-1111-4111-8111-111111111111';
const CHECK_IN = '22222222-2222-4222-8222-222222222222';
const DAY = '2027-01-04';

/** A Core that remembers one habit day, as the reads and writes of a live one would show it. */
async function connect() {
  let quantity: number | null = 25;
  let status = 'active';
  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === '/public/v1/auth/token')
      return Response.json({ accessToken: 'jwt', tokenType: 'Bearer', expiresInSeconds: 600 });
    if (request.method === 'DELETE') {
      quantity = null;
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'GET') {
      const body = (await request.json()) as { quantity?: number; status?: string };
      if (body.status !== undefined) {
        status = body.status;
        return Response.json({ habitId: HABIT, status });
      }
      quantity = body.quantity ?? null;
      return Response.json({ id: CHECK_IN, occurredOn: DAY, completed: true, quantity });
    }
    return Response.json({
      habitId: HABIT,
      frequency: 'daily',
      weekdays: [],
      timezone: 'UTC',
      startDate: DAY,
      target: 1,
      unit: 'pages',
      status,
      weeks: [],
      checkIns:
        quantity === null ? [] : [{ id: CHECK_IN, occurredOn: DAY, completed: true, quantity }],
    });
  };
  vi.stubGlobal('fetch', fetchImpl);
  // One session for the whole connection, as the local server keeps it.
  const session = openSession({
    profile: { apiUrl: 'http://nix.test', token: 'nixpat_x' },
    fetchImpl,
  });
  const server = await createWorkspaceMcpServer({ resolve: () => Promise.resolve(session) });
  const client = new Client({ name: 'habits-test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({
      name: 'run_nix_action',
      arguments: { tool: name, arguments: { habitId: HABIT, ...args } },
    });
    const [content] = result.content as { text: string }[];
    expect(result.isError, content?.text).not.toBe(true);
    return JSON.parse(content?.text ?? '') as {
      ok?: boolean;
      status?: string;
      checkIns?: { quantity: number }[];
    };
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const window = { from: DAY, to: DAY };

it('confirms an undo, and a repeated one, in a result a client accepts', async () => {
  const call = await connect();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    expect(await call('undo_habit_check_in', { occurredOn: DAY })).toEqual({ ok: true });
    expect((await call('read_habit', window)).checkIns).toEqual([]);
  }
});

it('reads what was just written, not the previous answer for the same window', async () => {
  const call = await connect();
  expect((await call('read_habit', window)).checkIns?.[0]?.quantity).toBe(25);
  for (const quantity of [31, 37]) {
    await call('check_in_habit', { occurredOn: DAY, quantity });
    expect((await call('read_habit', window)).checkIns?.[0]?.quantity).toBe(quantity);
  }
  for (const status of ['paused', 'active']) {
    await call('set_habit_status', { status });
    expect((await call('read_habit', window)).status).toBe(status);
  }
});
