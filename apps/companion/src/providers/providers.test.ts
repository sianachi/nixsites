import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { Account } from '../core/account.ts';
import {
  HttpTransport,
  MAX_THREAD_BYTES,
  MAX_THREAD_TURNS,
  trimThread,
} from '../server/http-transport.ts';
import { providerFailureMessage, providerResponseError } from './provider-errors.ts';
import {
  eventually,
  IDS,
  jsonResponse,
  keyOf,
  request,
  sse,
  startServer,
  tempDir,
  type FakeServer,
} from '../testing/testing.ts';
import {
  MAX_TOOL_CALLS_PER_TURN,
  type Notify,
  type UsageReport,
  type ValidateSharing,
} from '../shared/types.ts';
import type { HttpThread, ProviderMessage } from '../server/wire.ts';

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
const track = async (server: Promise<FakeServer>): Promise<FakeServer> => {
  const s = await server;
  servers.push(s);
  return s;
};

const anthropicTurn = (text: string, extra: object[] = []): object[] => [
  {
    type: 'message_start',
    message: {
      usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 2 },
    },
  },
  { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index: 0 },
  ...extra,
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
  { type: 'message_stop' },
];

const anthropicTool = (id: string, name: string, args: string, text = ''): object[] => [
  ...(text === ''
    ? []
    : [
        { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
      ]),
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id, name } },
  {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: args.slice(0, 5) },
  },
  {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: args.slice(5) },
  },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  { type: 'message_stop' },
];

function keyAccount(
  kind: 'anthropic' | 'openrouter',
  server: FakeServer,
  home = tempDir(),
  apiKey = 'sk-test',
  authorizeSharing: boolean | ValidateSharing = true,
  reportUsage?: (report: UsageReport) => void,
) {
  const events: { method: string; params: Record<string, unknown> }[] = [];
  const ref: { account?: Account } = {};
  const notify: Notify = (method, params) => {
    events.push({ method, params: params as Record<string, unknown> });
    ref.account?.notify(method, params);
  };
  const transport = new HttpTransport({ kind, apiKey, home, notify, baseUrl: server.url });
  const account = new Account({
    home,
    provider: kind,
    transport,
    chatEffort: 'low',
    logger: undefined,
    trace: false,
    ...(reportUsage === undefined ? {} : { reportUsage }),
    ...(authorizeSharing
      ? {
          validateSharing:
            typeof authorizeSharing === 'function'
              ? authorizeSharing
              : () =>
                  Promise.resolve({
                    allowed: true,
                    recipientRevision: 'synthetic-recipient',
                    sourceScope: { kind: 'workspace', itemIds: [], readOnlyWorkspaceIds: [] },
                  }),
        }
      : {}),
  });
  ref.account = account;
  const signal = new AbortController().signal;
  return {
    account,
    transport,
    events,
    home,
    signal,
    send: (o = {}) => account.handle(signal, request({ operation: 'send', ...o })),
  };
}

const key = keyOf(request());
/** The failure message the provider reported on the turn, which the account keeps out of the owner's view. */
const failure = (events: { method: string; params: Record<string, unknown> }[]): string =>
  (
    events.find((e) => e.method === 'turn/completed')?.params.turn as
      { error?: { message: string } } | undefined
  )?.error?.message ?? '';

describe('Anthropic', () => {
  it('answers with an existing pet and a new automatic pet on the same Claude key', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models')) {
          return jsonResponse(res, 200, {
            data: [
              {
                id: 'claude-haiku-5-5',
                max_tokens: 4096,
                capabilities: { thinking: { types: { disabled: { supported: false } } } },
              },
              { id: 'claude-established', max_tokens: 64000 },
            ],
          });
        }
        const {
          model,
          max_tokens: outputLimit,
          thinking,
        } = JSON.parse(seen.body) as {
          model: string;
          max_tokens: number;
          thinking?: unknown;
        };
        if (model === 'claude-haiku-5-5' && (outputLimit > 4096 || thinking !== undefined)) {
          return jsonResponse(res, 400, {
            error: { type: 'invalid_request_error', message: 'max_tokens exceeds the model limit' },
          });
        }
        sse(res, anthropicTurn(model));
      }),
    );
    const shared = keyAccount('anthropic', server, tempDir(), 'sk-shared-test');
    const existing = request({ model: 'claude-established' });
    const added = request({ petId: IDS.other, requestId: IDS.item });
    for (const pet of [existing, added]) {
      await shared.send(pet);
      await eventually(() => shared.account.snapshot(keyOf(pet)).state !== 'thinking');
    }
    expect(shared.account.snapshot(keyOf(existing)).messages.at(-1)?.text).toBe(
      'claude-established',
    );
    expect(shared.account.snapshot(keyOf(added)).messages.at(-1)?.text).toBe('claude-haiku-5-5');
    const posts = server.seen.filter((entry) => entry.method === 'POST');
    expect(posts.map((entry) => entry.headers['x-api-key'])).toEqual([
      'sk-shared-test',
      'sk-shared-test',
    ]);
    const addedRequest: unknown = JSON.parse(posts[1]?.body ?? '{}');
    expect(addedRequest).toMatchObject({ max_tokens: 4096 });
    expect(addedRequest).not.toHaveProperty('thinking');
  });

  it('reports the finished turn to Core with its source and an estimated price, and sends the budget line', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x', display_name: 'Claude X' }] });
        sse(res, anthropicTurn('Hello there'));
      }),
    );
    const reports: UsageReport[] = [];
    const k = keyAccount('anthropic', server, tempDir(), 'sk-test', true, (r) => reports.push(r));
    await k.send({ usageTicket: 'plan', budgetLine: 'Budget: $1 of $20 used this month.' });
    await eventually(() => reports.length === 1);
    expect(reports[0]).toMatchObject({
      provider: 'anthropic',
      model: 'claude-x',
      ticket: 'plan',
      inputTokens: 10,
      cacheReadTokens: 5,
      cacheWriteTokens: 2,
      outputTokens: 7,
    });
    // An unlisted Claude model is priced as the dearest one: 10*10 + 5*1 + 2*12.5 + 7*50 per million.
    expect(reports[0]?.costUsd).toBeCloseTo(480 / 1_000_000);
    const post = server.seen.find((s) => s.method === 'POST');
    expect(post?.body).toContain('Budget: $1 of $20 used this month.');
  });

  it('reports nothing for a turn with no source', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x', display_name: 'Claude X' }] });
        sse(res, anthropicTurn('Hello there'));
      }),
    );
    const reports: UsageReport[] = [];
    const k = keyAccount('anthropic', server, tempDir(), 'sk-test', true, (r) => reports.push(r));
    await k.send();
    await eventually(() => k.account.snapshot(key).state === 'success');
    expect(reports).toEqual([]);
  });

  it('sends the built-in skills a conversation calls for as their own cached system block', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x', display_name: 'Claude X' }] });
        sse(res, anthropicTurn('Done'));
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ text: 'Every Friday at 4pm draft my status note', workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).state === 'success');
    const post = server.seen.find((s) => s.method === 'POST');
    const body = JSON.parse(post?.body ?? '{}') as {
      system: { text: string; cache_control: unknown }[];
    };
    expect(body.system[0]?.text).not.toContain('# Skill:');
    expect(body.system[1]?.text).toContain('# Skill: jobs');
    expect(body.system[1]?.text).not.toContain('# Skill: views');
    expect(body.system[1]?.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('streams text into Codex-shaped notifications, with cache breakpoints and counted usage', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x', display_name: 'Claude X' }] });
        sse(res, anthropicTurn('Hello there'));
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).state === 'success');
    const snapshot = k.account.snapshot(key);
    expect(snapshot.messages.map((m) => m.text)).toEqual(['Help me write', 'Hello there']);
    expect(k.events.map((e) => e.method)).toEqual([
      'item/agentMessage/delta',
      'item/completed',
      'turn/completed',
    ]);
    expect(k.events[2]?.params.turn).toMatchObject({
      status: 'completed',
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 2,
        output_tokens: 7,
      },
    });
    const post = server.seen.find((s) => s.method === 'POST');
    expect(post?.headers['x-api-key']).toBe('sk-test');
    expect(post?.headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(post?.body ?? '{}') as {
      model: string;
      max_tokens: number;
      stream: boolean;
      system: { text: string; cache_control: unknown }[];
      messages: { role: string; content: { text: string; cache_control: unknown }[] }[];
      tools: { name: string; input_schema: unknown }[];
    };
    expect(body).toMatchObject({ model: 'claude-x', max_tokens: 32000, stream: true });
    expect(body.system.some((block) => block.text.includes('# Skill:'))).toBe(false);
    expect(body.system[0]?.cache_control).toEqual({ type: 'ephemeral' });
    expect(body.system[0]?.text).toContain('You are a Nix workspace companion');
    expect(body.system.some((block) => block.text.includes('tool allowance'))).toBe(false);
    expect(body.messages.at(-1)?.content.at(-1)?.text).toContain('Nix tool allowance');
    expect(body.messages.at(-1)?.content.at(-1)?.cache_control).toEqual({ type: 'ephemeral' });
    expect(body.tools.length).toBeGreaterThan(20);
    expect(body.tools[0]).toHaveProperty('input_schema');
  });

  it("lists the key's models and defaults to the fast one when it is listed", async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, {
            data: [{ id: 'claude-first' }, { id: 'claude-haiku-5-5' }, { id: 'claude-sonnet-5-5' }],
          });
        sse(res, anthropicTurn('ok'));
      }),
    );
    const k = keyAccount('anthropic', server);
    const listed = await k.account.handle(k.signal, request({ operation: 'models' }));
    expect(listed.models.filter((m) => m.default).map((m) => m.id)).toEqual(['claude-haiku-5-5']);
    await k.send();
    await eventually(() => server.seen.some((s) => s.method === 'POST'));
    // Haiku 5.5 thinks by default; the tool rounds are replayed without thinking blocks, so it is turned off.
    expect(JSON.parse(server.seen.find((s) => s.method === 'POST')?.body ?? '{}')).toMatchObject({
      model: 'claude-haiku-5-5',
      thinking: { type: 'disabled' },
    });
  });

  it('defaults to the first listed model when the fast one is not listed', async () => {
    const server = await track(
      startServer((_seen, res) => {
        jsonResponse(res, 200, { data: [{ id: 'claude-first' }, { id: 'claude-second' }] });
      }),
    );
    const k = keyAccount('anthropic', server);
    const listed = await k.account.handle(k.signal, request({ operation: 'models' }));
    expect(listed.models.filter((m) => m.default).map((m) => m.id)).toEqual(['claude-first']);
  });

  it('runs one message on the larger model when asked to think harder, and a pet model otherwise', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, {
            data: [{ id: 'claude-haiku-5-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-pet' }],
          });
        sse(res, anthropicTurn('ok'));
      }),
    );
    const bodies = () =>
      server.seen.filter((s) => s.method === 'POST').map((s) => JSON.parse(s.body) as object);
    const harder = keyAccount('anthropic', server);
    await harder.send({ model: 'claude-pet', thinkHarder: true });
    await eventually(() => bodies().length === 1);
    expect(bodies()[0]).toMatchObject({
      model: 'claude-sonnet-5-5',
      thinking: { type: 'adaptive', display: 'summarized' },
    });
    const own = keyAccount('anthropic', server);
    await own.send({ model: 'claude-pet' });
    await eventually(() => bodies().length === 2);
    expect(bodies()[1]).toMatchObject({ model: 'claude-pet' });
    expect(bodies()[1]).not.toHaveProperty('thinking');
  });

  it('falls back to the fixed catalog when models are not listed', async () => {
    const server = await track(
      startServer((_seen, res) => {
        jsonResponse(res, 404, {});
      }),
    );
    const k = keyAccount('anthropic', server);
    const models = await k.account.handle(k.signal, request({ operation: 'models' }));
    expect(models.models.map((m) => m.id)).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'claude-opus-5-5',
    ]);
    expect(models.models.find((m) => m.default)?.id).toBe('claude-haiku-5-5');
  });

  it('keeps decisions separate when a provider reuses a call ID in a later turn', async () => {
    let round = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        round++;
        sse(
          res,
          round % 2 === 0
            ? anthropicTurn('Finished.')
            : anthropicTool(
                'call_0',
                'nix_append_note',
                JSON.stringify({ itemId: IDS.item, markdown: 'Note ' + String(round) }),
              ),
        );
      }),
    );
    const k = keyAccount('anthropic', server);
    try {
      let previous = '';
      for (const requestId of [IDS.request, IDS.other]) {
        await k.send({ workspaceAccess: true, requestId });
        await eventually(() => k.account.snapshot(key).tools[0]?.status === 'pending');
        const toolId = k.account.snapshot(key).tools[0]?.id ?? '';
        expect(toolId).not.toBe('');
        const claim = request({ operation: 'tool_claim', toolId, requestId: IDS.item });
        if (previous) {
          await expect(k.account.handle(k.signal, { ...claim, toolId: previous })).rejects.toThrow(
            'unknown tool call',
          );
          expect(k.account.snapshot(key).tools[0]?.status).toBe('pending');
          expect(toolId).not.toBe(previous);
        }
        await k.account.handle(k.signal, claim);
        await k.account.handle(k.signal, {
          ...claim,
          operation: 'tool_result',
          toolSuccess: true,
          toolResult: 'Saved',
        });
        await eventually(() => k.account.snapshot(key).state === 'success');
        previous = toolId;
      }
      const posts = server.seen.filter((entry) => entry.method === 'POST');
      for (const index of [1, 3]) {
        const body = JSON.parse(posts[index]?.body ?? '{}') as { messages: { content: unknown }[] };
        expect(body.messages.at(-1)?.content).toContainEqual(
          expect.objectContaining({ type: 'tool_result', tool_use_id: 'call_0' }),
        );
      }
    } finally {
      k.transport.close();
    }
  });

  it('round-trips a tool call through the approval path', async () => {
    let round = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        round++;
        if (round === 1)
          return sse(
            res,
            anthropicTool(
              'toolu_1',
              'nix_read_note',
              `{"itemId":"${IDS.item}"}`,
              'Reading the note.',
            ),
          );
        sse(res, anthropicTurn('The note says hi.'));
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).tools.length === 1);
    const toolId = k.account.snapshot(key).tools[0]?.id ?? '';
    expect(k.account.snapshot(key).messages.map((m) => m.text)).toContain('Reading the note.');
    await k.account.handle(
      k.signal,
      request({ operation: 'tool_claim', toolId, requestId: IDS.other }),
    );
    await k.account.handle(
      k.signal,
      request({
        operation: 'tool_result',
        toolId,
        requestId: IDS.other,
        toolResult: 'hi',
        toolSuccess: true,
      }),
    );
    await eventually(() => k.account.snapshot(key).state === 'success');
    expect(k.account.snapshot(key).messages.at(-1)?.text).toBe('The note says hi.');
    const second = JSON.parse(server.seen.filter((s) => s.method === 'POST')[1]?.body ?? '{}') as {
      messages: { role: string; content: unknown }[];
    };
    expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(second.messages[2]?.content).toMatchObject([
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'hi', is_error: false },
      { type: 'text', cache_control: { type: 'ephemeral' } },
    ]);
    expect(second.messages[1]?.content).toMatchObject([
      { type: 'text' },
      { type: 'tool_use', id: 'toolu_1', name: 'nix_read_note', input: { itemId: IDS.item } },
    ]);
  });

  it('turns a refused tool into an error result the model sees, not a hang', async () => {
    let round = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        round++;
        sse(
          res,
          round === 1
            ? anthropicTool('toolu_1', 'nix_search', '{"query":"x"}')
            : anthropicTurn('done'),
        );
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: false });
    await eventually(() => k.account.snapshot(key).state === 'success');
    const second = JSON.parse(server.seen.filter((s) => s.method === 'POST')[1]?.body ?? '{}') as {
      messages: { content: unknown }[];
    };
    expect(JSON.stringify(second.messages.at(-1)?.content)).toContain(
      'That tool is not available in this conversation',
    );
  });

  it('ends an interrupted turn as interrupted, answering every pending call', async () => {
    let round = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        round++;
        sse(res, [
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 'a', name: 'nix_read_note' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: `{"itemId":"${IDS.item}"}` },
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'b', name: 'nix_search' },
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '{"query":"q"}' },
          },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
          { type: 'message_stop' },
        ]);
        void round;
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).tools.length === 2);
    await k.account.handle(k.signal, request({ operation: 'interrupt' }));
    await eventually(() => k.account.snapshot(key).state === 'idle');
    const saved = JSON.parse(
      readFileSync(join(k.home, 'threads', readdirSync(join(k.home, 'threads'))[0] ?? ''), 'utf8'),
    ) as { messages: { toolResults?: { callId: string; isError: boolean }[] }[] };
    expect(saved.messages.at(-1)?.toolResults?.map((r) => [r.callId, r.isError])).toEqual([
      ['a', true],
      ['b', true],
    ]);
  });

  it('fails an incomplete response and never runs its tool call', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        sse(res, anthropicTool('a', 'nix_trash_item', `{"itemId":"${IDS.item}"}`).slice(0, -1));
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).state === 'error');
    expect(k.account.snapshot(key).tools).toEqual([]);
    expect(failure(k.events)).toContain('ended the response early');
  });

  it.each([true, false])(
    'only sends aggregate evidence after Core verifies all possible sources (allowed: %s)',
    async (workspaceAllowed) => {
      let providerRequests = 0;
      const server = await track(
        startServer((seen, res) => {
          if (seen.url.startsWith('/v1/models'))
            return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
          providerRequests++;
          sse(
            res,
            providerRequests === 1
              ? anthropicTool(
                  'chart-read',
                  'nix_read_view',
                  JSON.stringify({ itemId: IDS.item, query: { viewId: IDS.other } }),
                )
              : anthropicTurn('A chart answer'),
          );
        }),
      );
      const k = keyAccount('anthropic', server, tempDir(), 'sk-test', (context) =>
        Promise.resolve({
          allowed: !context.contextProtected && (!context.contextUnbounded || workspaceAllowed),
          recipientRevision: 'verified-recipient',
          sourceScope: { kind: 'workspace' },
        }),
      );
      const start = request({ workspaceAccess: true });
      try {
        await k.account.handle(k.signal, start);
        await eventually(() => k.account.snapshot(key).tools[0]?.status === 'pending');
        const toolId = k.account.snapshot(key).tools[0]?.id ?? '';
        const claim = request({ operation: 'tool_claim', toolId });
        await k.account.handle(k.signal, claim);
        await k.account.handle(k.signal, {
          ...claim,
          operation: 'tool_result',
          toolSuccess: true,
          toolResult:
            '{"source":"chart","hasUnboundedProvenance":true,"chart":{"group":"West Atrium"}}',
        });
        await eventually(() => k.events.some(({ method }) => method === 'turn/completed'));
        expect(providerRequests).toBe(workspaceAllowed ? 2 : 1);
        expect(server.seen.some(({ body }) => body.includes('West Atrium'))).toBe(workspaceAllowed);
        expect(k.account.snapshot(key)).toMatchObject({
          state: workspaceAllowed ? 'success' : 'error',
          lockedRead: true,
        });
      } finally {
        k.transport.close();
      }
    },
  );

  it('refuses a truncated reply and a model refusal', async () => {
    for (const [stop, expected] of [
      ['max_tokens', 'length limit'],
      ['refusal', 'declined this request'],
    ] as const) {
      const server = await track(
        startServer((seen, res) => {
          if (seen.url.startsWith('/v1/models'))
            return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
          sse(res, [
            { type: 'message_delta', delta: { stop_reason: stop } },
            { type: 'message_stop' },
          ]);
        }),
      );
      const k = keyAccount('anthropic', server);
      await k.send();
      await eventually(() => k.account.snapshot(key).state === 'error');
      expect(failure(k.events)).toContain(expected);
    }
  });

  it('fails a turn that ends with neither words nor tool calls', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        sse(res, [
          { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
          { type: 'message_stop' },
        ]);
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send();
    await eventually(() => k.account.snapshot(key).state === 'error');
    expect(failure(k.events)).toContain('finished without an answer');
  });

  it('explains a rejected key with a fixed message and no provider text', async () => {
    const server = await track(
      startServer((_seen, res) => {
        jsonResponse(res, 401, { error: { message: 'secret detail sk-test' } });
      }),
    );
    const k = keyAccount('anthropic', server);
    const rejected = k.account.handle(k.signal, request({ operation: 'models' }));
    await expect(rejected).rejects.toMatchObject({
      message: 'Claude rejected the API key. Update it in Settings > Pets. (HTTP 401)',
    });
  });

  it('never follows a redirect with the key or the prompt', async () => {
    const target = await track(
      startServer((_seen, res) => {
        jsonResponse(res, 200, {});
      }),
    );
    const server = await track(
      startServer((_seen, res) => {
        res.writeHead(302, { Location: `${target.url}/stolen` });
        res.end();
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.account.handle(k.signal, request({ operation: 'models' })).catch(() => undefined);
    expect(target.seen).toEqual([]);
    const failing = keyAccount('anthropic', server);
    await failing.send().catch(() => undefined);
    expect(target.seen).toEqual([]);
  });

  it('sends a tool result picture as an image block', async () => {
    let round = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        round++;
        sse(
          res,
          round === 1
            ? anthropicTool('a', 'nix_read_note', `{"itemId":"${IDS.item}"}`)
            : anthropicTurn('seen'),
        );
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).tools.length === 1);
    const toolId = k.account.snapshot(key).tools[0]?.id ?? '';
    await k.account.handle(
      k.signal,
      request({ operation: 'tool_claim', toolId, requestId: IDS.other }),
    );
    await k.account.handle(
      k.signal,
      request({
        operation: 'tool_result',
        toolId,
        requestId: IDS.other,
        toolResult: 'a picture',
        toolSuccess: true,
        toolImage: 'data:image/jpeg;base64,/9j/AAAA',
      }),
    );
    await eventually(() => k.account.snapshot(key).state === 'success');
    const second = JSON.parse(server.seen.filter((s) => s.method === 'POST')[1]?.body ?? '{}') as {
      messages: { content: { content: unknown }[] }[];
    };
    expect(second.messages.at(-1)?.content[0]?.content).toEqual([
      { type: 'text', text: 'a picture' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } },
    ]);
  });

  it('survives a transport restart: a resumed thread keeps its history', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        sse(res, anthropicTurn('first answer'));
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send();
    await eventually(() => k.account.snapshot(key).state === 'success');
    k.transport.close();
    expect(k.transport.alive()).toBe(false);
    const reborn = keyAccount('anthropic', server, k.home);
    reborn.account.load(key);
    await reborn.send({ requestId: IDS.other, text: 'second question' });
    await eventually(() => reborn.account.snapshot(key).messages.length === 4);
    const last = JSON.parse(
      server.seen.filter((s) => s.method === 'POST').at(-1)?.body ?? '{}',
    ) as { messages: { role: string; content: unknown }[] };
    expect(last.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('keeps visible messages and starts a fresh provider thread after an unsaved turn fails', async () => {
    let posts = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        if (++posts === 1)
          return jsonResponse(res, 400, {
            error: { type: 'invalid_request_error', message: 'Rejected fixture request' },
          });
        sse(res, anthropicTurn('Recovered answer'));
      }),
    );
    const first = keyAccount('anthropic', server);
    await first.send({ text: 'Question before restart' });
    await eventually(() => first.account.snapshot(key).state === 'error');
    expect(readdirSync(join(first.home, 'threads'))).toEqual([]);
    first.transport.close();

    const restarted = keyAccount('anthropic', server, first.home);
    restarted.account.load(key);
    await restarted.send({ requestId: IDS.other, text: 'Continue after restart' });
    await eventually(() => restarted.account.snapshot(key).state === 'success');

    expect(restarted.account.snapshot(key).messages.map((message) => message.text)).toEqual([
      'Question before restart',
      'Continue after restart',
      'Recovered answer',
    ]);
    const requests = server.seen.filter((seen) => seen.method === 'POST');
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests[1]?.body ?? '{}')).toMatchObject({
      model: 'claude-x',
      messages: [{ role: 'user' }],
    });
    expect(requests[1]?.body).not.toContain('Question before restart');
  });

  it('never saves an ephemeral thread and discards it on unsubscribe', async () => {
    const server = await track(
      startServer((_seen, res) => {
        sse(res, anthropicTurn('inline text'));
      }),
    );
    const k = keyAccount('anthropic', server);
    const started = (await k.transport.call('thread/start', {
      model: 'claude-x',
      baseInstructions: 'b',
      developerInstructions: '',
      ephemeral: true,
    })) as { thread: { id: string } };
    await k.transport.call('turn/start', {
      threadId: started.thread.id,
      input: [{ type: 'text', text: 'material' }],
    });
    await eventually(() => k.events.some((e) => e.method === 'turn/completed'));
    expect(existsSync(join(k.home, 'threads', `${started.thread.id}.json`))).toBe(false);
    await k.transport.call('thread/unsubscribe', { threadId: started.thread.id });
    await expect(
      k.transport.call('thread/resume', { threadId: started.thread.id }),
    ).rejects.toThrow('no longer available');
  });

  it('stops a model that ignores the final text-only round after the default allowance', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        sse(res, anthropicTool('a', 'nix_unknown', '{}'));
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).state === 'error');
    const posts = server.seen.filter((s) => s.method === 'POST');
    expect(posts).toHaveLength(MAX_TOOL_CALLS_PER_TURN + 1);
    expect(JSON.parse(posts.at(-1)?.body ?? '{}')).toHaveProperty('tool_choice', { type: 'none' });
    expect(failure(k.events)).toContain('kept calling tools');
  });

  it('keeps the key in memory only', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        sse(res, anthropicTurn('ok'));
      }),
    );
    const k = keyAccount('anthropic', server, tempDir(), 'sk-very-secret');
    await k.send({ apiKey: 'sk-very-secret' });
    await eventually(() => k.account.snapshot(key).state === 'success');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
      );
    for (const file of files(k.home))
      expect(readFileSync(file, 'utf8')).not.toContain('sk-very-secret');
  });
});

describe('OpenRouter', () => {
  const models = {
    data: [
      {
        id: 'anthropic/claude-x',
        name: 'Claude X',
        supported_parameters: ['tools'],
        architecture: { input_modalities: ['text', 'image'] },
      },
      {
        id: 'vendor/plain',
        name: 'Plain',
        supported_parameters: [],
        architecture: { input_modalities: ['text'] },
      },
      { id: 'vendor/tools', supported_parameters: ['tools', 'temperature'] },
    ],
  };
  const chunk = (delta: object, finish?: string): string =>
    JSON.stringify({ choices: [{ delta, finish_reason: finish ?? null }] });

  it('counts OpenRouter usage and keeps the price it charged', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models') return jsonResponse(res, 200, models);
        sse(res, [
          chunk({ content: 'Hi.' }),
          chunk({}, 'stop'),
          JSON.stringify({
            choices: [],
            usage: {
              prompt_tokens: 30,
              completion_tokens: 4,
              cost: 0.0021,
              prompt_tokens_details: { cached_tokens: 10 },
            },
          }),
          '[DONE]',
        ]);
      }),
    );
    const reports: UsageReport[] = [];
    const k = keyAccount('openrouter', server, tempDir(), 'sk-test', true, (r) => reports.push(r));
    await k.send({ usageTicket: 'app' });
    await eventually(() => reports.length === 1);
    expect(reports[0]).toMatchObject({
      provider: 'openrouter',
      inputTokens: 20,
      cacheReadTokens: 10,
      outputTokens: 4,
      costUsd: 0.0021,
    });
    expect(JSON.parse(server.seen.find((s) => s.method === 'POST')?.body ?? '{}')).toMatchObject({
      usage: { include: true },
    });
  });

  it('counts a stream that ends before its usage chunk as an estimate, never free', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models') return jsonResponse(res, 200, models);
        sse(res, [chunk({ content: 'Hi.' }), chunk({}, 'stop'), '[DONE]']);
      }),
    );
    const reports: UsageReport[] = [];
    const k = keyAccount('openrouter', server, tempDir(), 'sk-test', true, (r) => reports.push(r));
    await k.send({ usageTicket: 'app' });
    await eventually(() => reports.length === 1);
    expect(reports[0]?.inputTokens).toBeGreaterThan(0);
    expect(reports[0]?.costUsd).toBeGreaterThan(0);
  });

  it('passes OpenRouter reasoning deltas out as transient progress', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models') return jsonResponse(res, 200, models);
        sse(res, [
          chunk({ reasoning: 'Thinking it over' }),
          chunk({ content: 'Hi.' }),
          chunk({}, 'stop'),
          '[DONE]',
        ]);
      }),
    );
    const k = keyAccount('openrouter', server, tempDir(), 'sk-test', true);
    await k.send({});
    await eventually(() => k.account.snapshot(key).state === 'success');
    expect(k.events.some((e) => e.method === 'item/reasoning/summaryTextDelta')).toBe(true);
    expect(JSON.stringify(k.account.snapshot(key).messages)).not.toContain('Thinking it over');
  });

  it('lists models marking tool support, the first as default', async () => {
    const server = await track(
      startServer((_seen, res) => {
        jsonResponse(res, 200, models);
      }),
    );
    const k = keyAccount('openrouter', server);
    const listed = await k.account.handle(k.signal, request({ operation: 'models' }));
    expect(listed.models).toEqual([
      { id: 'anthropic/claude-x', name: 'Claude X', default: true, supportsTools: true },
      { id: 'vendor/plain', name: 'Plain', default: false, supportsTools: false },
      { id: 'vendor/tools', name: 'vendor/tools', default: false, supportsTools: true },
    ]);
    expect(server.seen[0]?.headers.authorization).toBe('Bearer sk-test');
  });

  it('uses the saved model even after newer entries push it out of the first 100', async () => {
    const selected = 'vendor/saved';
    const entries = Array.from({ length: 104 }, (_, i) => ({ id: `vendor/${String(i)}` }));
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models')
          return jsonResponse(res, 200, {
            data: [...entries, { id: selected, supported_parameters: ['tools'] }],
          });
        sse(res, [chunk({ content: 'Ready.' }), chunk({}, 'stop'), '[DONE]']);
      }),
    );
    const k = keyAccount('openrouter', server);
    await k.send({ model: selected, workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).state === 'success');
    expect(k.account.snapshot(key).models).toHaveLength(100);
    expect(k.account.snapshot(key).models.at(-1)).toMatchObject({
      id: selected,
      supportsTools: true,
    });
    expect(JSON.parse(server.seen.find((s) => s.method === 'POST')?.body ?? '{}')).toMatchObject({
      model: selected,
    });
  });

  it('streams text and tool calls in chat-completions shape, marking the system prompt cached only for Claude', async () => {
    let round = 0;
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models') return jsonResponse(res, 200, models);
        round++;
        if (round === 1) {
          return sse(res, [
            chunk({ content: 'Looking.' }),
            chunk({
              tool_calls: [
                { index: 0, id: 'call_1', function: { name: 'nix_search', arguments: '{"que' } },
              ],
            }),
            chunk({ tool_calls: [{ index: 0, function: { arguments: 'ry":"plan"}' } }] }),
            chunk({}, 'tool_calls'),
            '[DONE]',
          ]);
        }
        sse(res, [chunk({ content: 'Found it.' }), chunk({}, 'stop'), '[DONE]']);
      }),
    );
    const k = keyAccount('openrouter', server);
    await k.send({ workspaceAccess: true });
    await eventually(() => k.account.snapshot(key).tools.length === 1);
    const toolId = k.account.snapshot(key).tools[0]?.id ?? '';
    await k.account.handle(
      k.signal,
      request({ operation: 'tool_claim', toolId, requestId: IDS.other }),
    );
    await k.account.handle(
      k.signal,
      request({
        operation: 'tool_result',
        toolId,
        requestId: IDS.other,
        toolResult: 'one hit',
        toolSuccess: true,
      }),
    );
    await eventually(() => k.account.snapshot(key).state === 'success');
    const posts = server.seen
      .filter((s) => s.method === 'POST')
      .map(
        (s) =>
          JSON.parse(s.body) as {
            messages: {
              role: string;
              content: unknown;
              tool_calls?: unknown;
              tool_call_id?: string;
            }[];
            tools: { type: string; function: { name: string } }[];
          },
      );
    expect(posts[0]?.messages[0]?.content).toMatchObject([
      { type: 'text', cache_control: { type: 'ephemeral' } },
    ]);
    expect(posts[0]?.tools[0]).toMatchObject({
      type: 'function',
      function: { name: 'nix_list_items' },
    });
    // The allowance line follows the newest message, so the system message never changes.
    expect(posts[1]?.messages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(posts[1]?.messages[0]).toEqual(posts[0]?.messages[0]);
    expect(posts[1]?.messages[2]?.tool_calls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'nix_search', arguments: '{"query":"plan"}' },
      },
    ]);
    expect(posts[1]?.messages[3]).toMatchObject({ tool_call_id: 'call_1', content: 'one hit' });
    expect(k.account.snapshot(key).messages.at(-1)?.text).toBe('Found it.');
  });

  it('leaves the system prompt plain for a non-Claude model', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models')
          return jsonResponse(res, 200, {
            data: [{ id: 'vendor/tools', supported_parameters: ['tools'] }],
          });
        sse(res, [chunk({ content: 'ok' }), '[DONE]']);
      }),
    );
    const k = keyAccount('openrouter', server);
    await k.send();
    await eventually(() => k.account.snapshot(key).state === 'success');
    const post = JSON.parse(server.seen.find((s) => s.method === 'POST')?.body ?? '{}') as {
      messages: { content: unknown }[];
    };
    expect(typeof post.messages[0]?.content).toBe('string');
  });

  it('refuses workspace access for a model that lists no tool support, and chats without it', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models')
          return jsonResponse(res, 200, {
            data: [{ id: 'vendor/plain', supported_parameters: [] }],
          });
        sse(res, [chunk({ content: 'plain chat' }), '[DONE]']);
      }),
    );
    const k = keyAccount('openrouter', server);
    await expect(k.send({ workspaceAccess: true })).rejects.toThrow('model does not support tools');
    await k.send({ requestId: IDS.other, workspaceAccess: false });
    await eventually(() => k.account.snapshot(key).state === 'success');
    const post = JSON.parse(server.seen.find((s) => s.method === 'POST')?.body ?? '{}') as Record<
      string,
      unknown
    >;
    expect(post.tools).toBeUndefined();
  });

  it.each([
    { initialModel: 'vendor/tools', model: 'vendor/plain', workspaceAccess: false, tools: false },
    { initialModel: 'vendor/tools', model: 'vendor/tools', workspaceAccess: false, tools: false },
    { initialModel: 'vendor/plain', model: 'vendor/tools', workspaceAccess: true, tools: true },
  ])('refreshes tools when changing from $initialModel to $model', async (fixture) => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url === '/models') return jsonResponse(res, 200, models);
        sse(res, [chunk({ content: 'First answer.' }), chunk({}, 'stop'), '[DONE]']);
      }),
    );
    const k = keyAccount('openrouter', server);
    await k.send({
      text: 'First question.',
      model: fixture.initialModel,
      workspaceAccess: fixture.initialModel === 'vendor/tools',
    });
    await eventually(() => k.account.snapshot(key).state === 'success');
    await k.send({
      requestId: IDS.other,
      text: 'Second question.',
      model: fixture.model,
      workspaceAccess: fixture.workspaceAccess,
    });
    await eventually(() => k.account.snapshot(key).messages.length === 4);
    const posts = server.seen.filter((seen) => seen.method === 'POST');
    expect(posts).toHaveLength(2);
    const first: unknown = JSON.parse(posts[0]?.body ?? '{}');
    const second: unknown = JSON.parse(posts[1]?.body ?? '{}');
    expect(first).toHaveProperty('model', fixture.initialModel);
    expect(second).toMatchObject({
      model: fixture.model,
      messages: [
        { role: 'system' },
        { role: 'user' },
        { role: 'assistant', content: 'First answer.' },
        { role: 'user' },
      ],
    });
    expect(posts[1]?.body).toContain('First question.');
    expect(posts[1]?.body).toContain('Second question.');
    if (fixture.tools) {
      expect(first).not.toHaveProperty('tools');
      expect(second).toHaveProperty('tools.0.function.name', 'nix_list_items');
      expect(posts[1]?.body).toContain('"name":"nix_create_note"');
    } else {
      expect(first).toHaveProperty('tools.0.function.name', 'nix_list_items');
      expect(second).not.toHaveProperty('tools');
    }
  });

  it('puts a tool result picture in a user message, and drops it for a model that cannot see images', async () => {
    for (const [model, sees] of [
      ['anthropic/claude-x', true],
      ['vendor/plain', false],
    ] as const) {
      let round = 0;
      const server = await track(
        startServer((seen, res) => {
          if (seen.url === '/models') return jsonResponse(res, 200, models);
          round++;
          if (round === 1)
            return sse(res, [
              chunk({
                tool_calls: [
                  {
                    index: 0,
                    id: 'c1',
                    function: { name: 'nix_read_note', arguments: `{"itemId":"${IDS.item}"}` },
                  },
                ],
              }),
              '[DONE]',
            ]);
          sse(res, [chunk({ content: 'ok' }), '[DONE]']);
        }),
      );
      const k = keyAccount('openrouter', server);
      // A model that cannot call tools is refused workspace access, so the picture case runs on tool-capable ones.
      const tools = model === 'vendor/plain' ? 'vendor/tools' : model;
      await k.send({ workspaceAccess: true, model: tools });
      await eventually(() => k.account.snapshot(key).tools.length === 1);
      const toolId = k.account.snapshot(key).tools[0]?.id ?? '';
      await k.account.handle(
        k.signal,
        request({ operation: 'tool_claim', toolId, requestId: IDS.other }),
      );
      await k.account.handle(
        k.signal,
        request({
          operation: 'tool_result',
          toolId,
          requestId: IDS.other,
          toolResult: 'pic',
          toolSuccess: true,
          toolImage: 'data:image/jpeg;base64,AAAA',
        }),
      );
      await eventually(() => k.account.snapshot(key).state === 'success');
      const second = JSON.parse(
        server.seen.filter((s) => s.method === 'POST')[1]?.body ?? '{}',
      ) as { messages: { role: string; content: unknown }[] };
      const picture = second.messages.some((m) => JSON.stringify(m.content).includes('image_url'));
      expect(picture, tools).toBe(tools === 'anthropic/claude-x' ? sees : false);
      if (tools !== 'anthropic/claude-x')
        expect(JSON.stringify(second.messages)).toContain('cannot see images');
    }
  });
});

describe('tool call allowance', () => {
  const read = { id: 'read-first', name: 'nix_read_note', args: { itemId: IDS.item } };
  const write = {
    id: 'write-approved',
    name: 'nix_append_note',
    args: { itemId: IDS.item, markdown: 'Approved content' },
  };
  const excess = [
    { id: 'extra-read', name: 'nix_read_note', args: { itemId: IDS.other } },
    { id: 'extra-write', name: 'nix_trash_item', args: { itemId: IDS.other } },
  ];
  const scenarios = [
    { provider: 'anthropic', over: false },
    { provider: 'anthropic', over: true },
    { provider: 'openrouter', over: false },
    { provider: 'openrouter', over: true },
  ] as const;
  it.each(scenarios)(
    'preserves receipts and disables further tool calls at the allowance ($provider, over: $over)',
    async ({ provider, over }) => {
      const finalAnswer = 'The note was updated. Nothing else was verified.';
      let round = 0;
      const server = await track(
        startServer((seen, res) => {
          if (seen.url.startsWith('/v1/models'))
            return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
          if (seen.url === '/models')
            return jsonResponse(res, 200, {
              data: [{ id: 'vendor/tools', supported_parameters: ['tools'] }],
            });
          const calls =
            ++round === 1 ? [read] : round === 2 ? [write, ...(over ? excess : [])] : [];
          if (provider === 'anthropic') {
            return sse(
              res,
              calls.length === 0
                ? anthropicTurn(finalAnswer)
                : [
                    ...calls.flatMap(({ id, name, args }, index) =>
                      anthropicTool(id, name, JSON.stringify(args))
                        .slice(0, -2)
                        .map((event) => ({
                          ...event,
                          index,
                        })),
                    ),
                    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
                    { type: 'message_stop' },
                  ],
            );
          }
          const delta =
            calls.length === 0
              ? { content: finalAnswer }
              : {
                  tool_calls: calls.map(({ id, name, args }, index) => ({
                    index,
                    id,
                    function: { name, arguments: JSON.stringify(args) },
                  })),
                };
          return sse(res, [
            { choices: [{ delta, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: calls.length === 0 ? 'stop' : 'tool_calls' }] },
            '[DONE]',
          ]);
        }),
      );
      const k = keyAccount(provider, server);
      try {
        await k.send({ workspaceAccess: true, maxToolCalls: 2 });
        const settle = async (index: number, toolResult: string): Promise<string> => {
          await eventually(() => k.account.snapshot(key).tools[index]?.status === 'pending');
          const toolId = k.account.snapshot(key).tools[index]?.id ?? '';
          const claim = request({ operation: 'tool_claim', toolId, requestId: IDS.other });
          await k.account.handle(k.signal, claim);
          await k.account.handle(k.signal, {
            ...claim,
            operation: 'tool_result',
            toolSuccess: true,
            toolResult,
          });
          return toolId;
        };
        const readId = await settle(0, 'Read-only evidence: original note.');
        const writeId = await settle(1, 'Confirmed write: appended approved content.');
        await eventually(() => k.account.snapshot(key).state === 'success');
        const { tools, messages } = k.account.snapshot(key);
        expect(tools.map((call) => call.id)).toEqual([readId, writeId]);
        expect(readId).not.toBe(writeId);
        expect(messages.at(-1)?.text).toBe(finalAnswer);
        const posts = server.seen.filter((entry) => entry.method === 'POST');
        expect(posts).toHaveLength(3);
        for (const [index, post] of posts.entries()) {
          expect(post.body).toContain(
            `Nix tool allowance for this turn: used ${String(index)} of 2. Additional calls available now: ${String(2 - index)}.`,
          );
          const payload: unknown = JSON.parse(post.body);
          expect(payload).toHaveProperty('tools');
          if (index < 2) {
            expect(payload).not.toHaveProperty('tool_choice');
            expect(post.body).toContain(
              'Reserve enough remaining calls for each requested write that still needs to happen.',
            );
            expect(post.body).toContain(
              'Size parallel read batches using only the calls left after those reservations.',
            );
            expect(post.body).toContain('Use focused searches or read the specific notes');
            expect(post.body).toContain(
              'For independent writes, submit each through the normal approval process as soon as its own evidence and prerequisites are met.',
            );
            expect(post.body).toContain(
              'Respect any condition or instruction to make changes together.',
            );
            expect(post.body).toContain(
              'Do not say the allowance is exhausted while calls remain.',
            );
          } else {
            expect(payload).toHaveProperty(
              'tool_choice',
              provider === 'anthropic' ? { type: 'none' } : 'none',
            );
            // On Claude the earlier rounds' lines stay in the history; the newest message carries
            // the final one. Other models get one line, in the system message.
            const newest =
              provider === 'anthropic'
                ? JSON.stringify((payload as { messages: unknown[] }).messages.at(-1))
                : post.body;
            expect(newest).toContain('used 2 of 2');
            expect(newest).not.toContain('Reserve enough remaining calls');
          }
        }
        const last = posts.at(-1)?.body;
        expect(last).toContain('Read-only evidence: original note.');
        expect(last).toContain('Confirmed write: appended approved content.');
        expect(last).toContain('Distinguish read-only evidence from confirmed changes.');
        if (over) {
          expect(last).toContain('extra-read');
          expect(last).toContain('extra-write');
          expect(last).toContain('No action ran for this request.');
        } else {
          expect(last).not.toContain('The tool call allowance ended');
        }
      } finally {
        k.transport.close();
      }
    },
  );
});

describe('provider failures', () => {
  const fake = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status });

  it.each([
    [
      400,
      {
        type: 'invalid_request_error',
        message: 'You have reached your specified API usage limits: private details',
      },
    ],
    [
      400,
      {
        type: 'invalid_request_error',
        message: 'You have reached your specified workspace API usage limits: private details',
      },
    ],
    [
      429,
      {
        type: 'rate_limit_error',
        details: { error_code: 'enforced_spend_limit_reached' },
        message: 'private details',
      },
    ],
  ] as const)(
    'identifies an Anthropic spending limit on HTTP %s without scheduling a retry',
    async (status, error) => {
      const response = fake(status, { error });
      response.headers.set('retry-after', '0');
      const failure = await providerResponseError('anthropic', response, false);
      expect(failure.code).toBe('spend_limit');
      expect(failure.retryDelayMs).toBeUndefined();
      expect(providerFailureMessage('anthropic', failure.token())).toContain('API spending limit');
      expect(failure.message).not.toContain('private details');
    },
  );

  it.each([
    [429, '2', 2000],
    [429, null, undefined],
    [529, '60', undefined],
    [529, 'invalid', undefined],
    [503, null, 1000],
    [400, '2', undefined],
  ] as const)('bounds retries for HTTP %s with Retry-After %s', async (status, retry, delay) => {
    const headers = new Headers();
    if (retry !== null) headers.set('retry-after', retry);
    const failure = await providerResponseError(
      'anthropic',
      new Response(null, { status, headers }),
      false,
    );
    expect(failure.retryDelayMs).toBe(delay);
  });

  it('classify only bounded known failures without echoing text', async () => {
    expect((await providerResponseError('anthropic', fake(401, {}), false)).token()).toBe(
      'anthropic.authentication.401',
    );
    expect((await providerResponseError('anthropic', fake(403, {}), false)).token()).toBe(
      'anthropic.permission.403',
    );
    expect((await providerResponseError('openrouter', fake(402, {}), false)).token()).toBe(
      'openrouter.credit_balance.402',
    );
    expect((await providerResponseError('openrouter', fake(429, {}), false)).token()).toBe(
      'openrouter.rate_limited.429',
    );
    expect((await providerResponseError('openrouter', fake(400, {}), true)).token()).toBe('');
    const credit = {
      error: {
        type: 'invalid_request_error',
        message: 'Your credit balance is too low to access the API',
      },
    };
    expect((await providerResponseError('anthropic', fake(400, credit), false)).token()).toBe(
      'anthropic.credit_balance.400',
    );
    const other = { error: { type: 'invalid_request_error', message: 'prompt is too long' } };
    expect((await providerResponseError('anthropic', fake(400, other), true)).token()).toBe(
      'anthropic.models_rejected.400',
    );
    const badRequest = await providerResponseError('anthropic', fake(400, other), false);
    expect(badRequest.token()).toBe('anthropic.invalid_request.400');
    expect(badRequest.message).not.toContain('prompt is too long');
    expect(
      (
        await providerResponseError('anthropic', new Response('not json', { status: 400 }), true)
      ).token(),
    ).toBe('');
    expect((await providerResponseError('anthropic', fake(500, {}), false)).message).toBe(
      'anthropic answered HTTP 500',
    );
  });

  it('trust only matching fixed codes', () => {
    expect(providerFailureMessage('anthropic', 'anthropic.authentication.401')).toContain(
      'Claude rejected the API key',
    );
    expect(providerFailureMessage('openrouter', 'openrouter.authentication.401')).toContain(
      'OpenRouter rejected the API key',
    );
    expect(providerFailureMessage('openrouter', 'anthropic.authentication.401')).toBe('');
    expect(providerFailureMessage('chatgpt', 'chatgpt.authentication.401')).toBe('');
    expect(providerFailureMessage('openrouter', 'openrouter.credit_balance.400')).toBe('');
    expect(providerFailureMessage('openrouter', 'openrouter.models_rejected.400')).toBe('');
    expect(providerFailureMessage('anthropic', 'anthropic.credit_balance.400')).toContain(
      'insufficient credit',
    );
    expect(providerFailureMessage('openai', 'openai.authentication.401')).toContain(
      'OpenAI rejected the API key',
    );
    expect(providerFailureMessage('openai', 'anthropic.authentication.401')).toBe('');
    expect(providerFailureMessage('anthropic', 'anthropic.model_unavailable.404')).toContain(
      'Choose an available model',
    );
    expect(providerFailureMessage('openrouter', 'openrouter.request_rejected.400')).toBe('');
    expect(providerFailureMessage('anthropic', 'anthropic.made_up.500')).toBe('');
  });

  it('carry the provider code into the turn failure message and nothing else', async () => {
    const server = await track(
      startServer((seen, res) => {
        if (seen.url.startsWith('/v1/models'))
          return jsonResponse(res, 200, { data: [{ id: 'claude-x' }] });
        jsonResponse(res, 429, { error: { message: 'private prompt echo' } });
      }),
    );
    const k = keyAccount('anthropic', server);
    await k.send();
    await eventually(() => k.account.snapshot(key).state === 'error');
    expect(k.account.snapshot(key).reason).toBe(
      'Claude is rate limiting this API key. Wait briefly, then try again.',
    );
    expect(JSON.stringify(k.events)).not.toContain('private prompt echo');
  });
});

describe('thread trimming', () => {
  const user = (text: string): ProviderMessage => ({ role: 'user', text });
  const assistant = (text: string): ProviderMessage => ({ role: 'assistant', text });
  const thread = (messages: ProviderMessage[], opening?: string): HttpThread => ({
    id: 't',
    model: 'm',
    system: '',
    tools: [],
    messages,
    ephemeral: false,
    usage: {
      input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens: 0,
    },
    ...(opening === undefined ? {} : { opening }),
  });

  it('keeps the last 12 turns and repeats the opening message at the head', () => {
    const messages: ProviderMessage[] = [user('{"workspaceMap":[1]} first')];
    for (let i = 0; i < 14; i++) messages.push(assistant(`a${String(i)}`), user(`u${String(i)}`));
    const t = thread(messages);
    trimThread(t);
    expect(t.messages.filter((m) => m.role === 'user' && !m.toolResults).length).toBe(
      MAX_THREAD_TURNS,
    );
    expect(t.messages[0]?.role).toBe('user');
    expect(t.messages[0]?.text).toContain(
      'The conversation began with this message; its earlier turns were dropped to save space:\n{"workspaceMap":[1]} first',
    );
    expect(t.opening).toBe('{"workspaceMap":[1]} first');
  });

  it('never starts on a tool result', () => {
    const messages: ProviderMessage[] = [];
    for (let i = 0; i < 15; i++) {
      messages.push(
        user(`u${String(i)}`),
        { role: 'assistant', toolCalls: [{ id: `c${String(i)}`, name: 'n', arguments: {} }] },
        { role: 'user', toolResults: [{ callId: `c${String(i)}`, text: 'r', isError: false }] },
        assistant('done'),
      );
    }
    const t = thread(messages);
    trimThread(t);
    expect(t.messages[0]?.toolResults).toBeUndefined();
    expect(t.messages[0]?.role).toBe('user');
  });

  it('drops old turns past the byte bound but never the latest', () => {
    const big = 'x'.repeat(MAX_THREAD_BYTES / 3);
    const t = thread([
      user(big),
      assistant('a'),
      user(big),
      assistant('b'),
      user(big),
      assistant('c'),
      user(big),
    ]);
    trimThread(t);
    expect(t.messages.at(-1)?.text).toBe(big);
    expect(t.messages.length).toBeLessThan(7);
    const only = thread([user('x'.repeat(MAX_THREAD_BYTES * 2))]);
    trimThread(only);
    expect(only.messages).toHaveLength(1);
  });

  it('gives no stray opening to a thread cut before opening existed', () => {
    const messages: ProviderMessage[] = [];
    for (let i = 0; i < 14; i++) messages.push(user(`u${String(i)}`), assistant('a'));
    const t = thread(messages);
    trimThread(t);
    expect(t.opening).toBe('');
    expect(t.messages[0]?.text).toBe('u2');
  });

  it('is not pushed out by a busy turn: tool rounds count as one turn', () => {
    const messages: ProviderMessage[] = [];
    for (let i = 0; i < 12; i++) messages.push(user(`u${String(i)}`), assistant('a'));
    for (let i = 0; i < 20; i++)
      messages.push(
        { role: 'assistant', toolCalls: [{ id: `c${String(i)}`, name: 'n', arguments: {} }] },
        { role: 'user', toolResults: [{ callId: `c${String(i)}`, text: 'r', isError: false }] },
      );
    const t = thread(messages);
    trimThread(t);
    expect(t.messages[0]?.text).toBe('u0');
  });
});
