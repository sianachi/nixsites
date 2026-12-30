import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { isRecord } from '../shared/util.ts';
import { eventually, tempDir } from '../testing/testing.ts';
import { HttpTransport, withProviderKey } from './http-transport.ts';

const events = (values: object[]) =>
  new Response(values.map((value) => `data: ${JSON.stringify(value)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });

const tool = [
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 'call-one', name: 'nix_read_item' },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{"itemId":"one"}' },
  },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  { type: 'message_stop' },
];

const answer = [
  { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
  { type: 'message_stop' },
];

const overload = {
  type: 'error',
  error: { type: 'overloaded_error', message: 'private provider text' },
};

describe('Anthropic stream recovery', () => {
  const started = { type: 'message_start', message: { usage: { input_tokens: 10 } } };
  const interruptedResponse = (): Response =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('private provider text'));
        },
      }),
    );

  const run = async (response: (attempt: number) => Response, interrupt = false) => {
    let attempts = 0;
    let finished: unknown;
    let approvals = 0;
    const output: string[] = [];
    const transport = new HttpTransport({
      kind: 'anthropic',
      apiKey: 'synthetic-key',
      home: tempDir(),
      notify: (method, payload) => {
        if (method === 'turn/completed') finished = payload;
        if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta')
          output.push(method);
      },
      fetch: () => Promise.resolve(response(++attempts)),
    });
    transport.setRequestHandler(() => {
      approvals++;
      return false;
    });
    try {
      const result = await transport.call('thread/start', { model: 'synthetic-model' });
      if (!isRecord(result) || !isRecord(result.thread) || typeof result.thread.id !== 'string')
        throw new Error('Expected a thread');
      const accepted = await transport.call('turn/start', {
        threadId: result.thread.id,
        input: [{ type: 'text', text: 'Read my note' }],
      });
      if (interrupt) {
        if (!isRecord(accepted) || !isRecord(accepted.turn) || typeof accepted.turn.id !== 'string')
          throw new Error('Expected a turn');
        await eventually(() => attempts === 1);
        await transport.call('turn/interrupt', { turnId: accepted.turn.id });
      }
      await eventually(() => finished !== undefined);
      return { attempts, approvals, finished, output };
    } finally {
      transport.close();
    }
  };

  it('retries a truncated tool request before it can execute, counting both attempts', async () => {
    const result = await run((attempt) =>
      events(attempt === 1 ? [started, ...tool.slice(0, -1)] : [started, ...answer]),
    );
    expect(result).toMatchObject({
      attempts: 2,
      approvals: 0,
      finished: { turn: { status: 'completed', usage: { input_tokens: 20 } } },
      output: ['item/agentMessage/delta'],
    });
  });

  it('stops after one retry for a reader failure and hides its cause text', async () => {
    const result = await run(interruptedResponse);
    expect(result).toMatchObject({
      attempts: 2,
      finished: {
        turn: {
          status: 'failed',
          error: { nixProviderError: 'anthropic.stream_read_error.200' },
        },
      },
    });
    expect(JSON.stringify(result.finished)).not.toContain('private provider text');
  });

  it('shares a single retry between HTTP and stream failures', async () => {
    const result = await run((attempt) =>
      attempt === 1
        ? new Response(null, { status: 529, headers: { 'retry-after': '0' } })
        : events([overload]),
    );
    expect(result).toMatchObject({
      attempts: 2,
      finished: {
        turn: {
          status: 'failed',
          error: { nixProviderError: 'anthropic.stream_overloaded.200' },
        },
      },
    });
    expect(JSON.stringify(result.finished)).not.toContain('private provider text');
  });

  it('stops without replay if the owner interrupts during the retry delay', async () => {
    const result = await run(() => {
      const response = events([overload]);
      response.headers.set('retry-after', '5');
      return response;
    }, true);
    expect(result).toMatchObject({ attempts: 1, finished: { turn: { status: 'interrupted' } } });
    expect(JSON.stringify(result.finished)).not.toContain('nixProviderError');
  });

  it.each([
    {
      delta: { type: 'text_delta', text: 'Partial answer' },
      tail: [],
      notification: 'item/agentMessage/delta',
      code: 'stream_truncated',
    },
    {
      delta: { type: 'thinking_delta', thinking: 'Partial reasoning' },
      tail: [overload],
      notification: 'item/reasoning/summaryTextDelta',
      code: 'stream_overloaded',
    },
  ])(
    'does not retry $code after publishing $notification',
    async ({ delta, tail, notification, code }) => {
      const result = await run(() =>
        events([started, { type: 'content_block_delta', delta }, ...tail]),
      );
      expect(result).toMatchObject({
        attempts: 1,
        finished: {
          turn: {
            status: 'failed',
            error: { nixProviderError: `anthropic.${code}.200` },
          },
        },
        output: [notification],
      });
    },
  );

  it.each([{}, { error: { type: 'private provider text' } }])(
    'fails an unrecognized error event without replay or upstream detail',
    async (event) => {
      const result = await run(() => events([{ type: 'error', ...event }]));
      expect(result).toMatchObject({
        attempts: 1,
        finished: {
          turn: {
            status: 'failed',
            error: { nixProviderError: 'anthropic.stream_error.200' },
          },
        },
      });
      expect(JSON.stringify(result.finished)).not.toContain('private provider text');
    },
  );
});

describe('plan recipient credential pinning', () => {
  it('stops after one retry when the provider stays overloaded', async () => {
    let calls = 0;
    let finished: unknown;
    const transport = new HttpTransport({
      kind: 'anthropic',
      apiKey: 'synthetic-key',
      home: tempDir(),
      notify: (method, payload) => {
        if (method === 'turn/completed') finished = payload;
      },
      fetch: () => {
        calls++;
        return Promise.resolve(
          new Response(null, { status: 503, headers: { 'retry-after': '0' } }),
        );
      },
    });
    try {
      const { thread } = (await transport.call('thread/start', { model: 'synthetic-model' })) as {
        thread: { id: string };
      };
      await transport.call('turn/start', {
        threadId: thread.id,
        input: [{ type: 'text', text: 'Draft an agenda' }],
      });
      await eventually(() => finished !== undefined);
      expect(finished).toMatchObject({
        turn: { status: 'failed', error: { nixProviderError: 'anthropic.overloaded.503' } },
      });
      expect(calls).toBe(2);
    } finally {
      transport.close();
    }
  });
  it.each([
    { allowed: true, stream: false },
    { allowed: false, stream: false },
    { allowed: true, stream: true },
    { allowed: false, stream: true },
  ])(
    'rechecks sharing before retrying an overloaded tool continuation (allowed: $allowed, stream: $stream)',
    async ({ allowed, stream }) => {
      let finished: unknown;
      let approvals = 0;
      let checks = 0;
      const bodies: string[] = [];
      const transport = new HttpTransport({
        kind: 'anthropic',
        apiKey: 'synthetic-key',
        home: tempDir(),
        notify: (method, payload) => {
          if (method === 'turn/completed') finished = payload;
        },
        fetch: (_url, init) => {
          if (typeof init?.body !== 'string') throw new Error('Expected JSON request body');
          bodies.push(init.body);
          if (bodies.length === 2) {
            const throttled = stream ? events([overload]) : new Response(null, { status: 529 });
            throttled.headers.set('retry-after', '0');
            return Promise.resolve(throttled);
          }
          return Promise.resolve(events(bodies.length === 1 ? tool : answer));
        },
      });
      transport.setRequestHandler((id) => {
        approvals++;
        transport.reply(id, {
          success: true,
          contentItems: [{ type: 'inputText', text: 'Read once' }],
        });
        return true;
      });
      try {
        const { thread } = (await transport.call('thread/start', { model: 'synthetic-model' })) as {
          thread: { id: string };
        };
        transport.setDisclosureGuard(thread.id, () => Promise.resolve(++checks <= 2 || allowed));
        await transport.call('turn/start', {
          threadId: thread.id,
          input: [{ type: 'text', text: 'Read my note' }],
        });
        await eventually(() => finished !== undefined);
        expect(finished).toMatchObject({
          turn: allowed
            ? { status: 'completed' }
            : { status: 'failed', error: { nixProviderError: 'nix.sharing_blocked' } },
        });
        expect(approvals).toBe(1);
        expect(checks).toBe(3);
        expect(bodies).toHaveLength(allowed ? 3 : 2);
        if (allowed) expect(bodies[2]).toBe(bodies[1]);
      } finally {
        transport.close();
      }
    },
  );
  it('ends before provider fetch with a fixed recovery marker when sharing cannot be confirmed', async () => {
    let calls = 0;
    let finished: unknown;
    const transport = new HttpTransport({
      kind: 'anthropic',
      apiKey: 'synthetic-key',
      home: tempDir(),
      notify: (method, payload) => {
        if (method === 'turn/completed') finished = payload;
      },
      fetch: () => {
        calls += 1;
        return Promise.resolve(events(answer));
      },
    });
    try {
      const started = await transport.call('thread/start', { model: 'synthetic-model' });
      if (
        typeof started !== 'object' ||
        started === null ||
        !('thread' in started) ||
        typeof started.thread !== 'object' ||
        started.thread === null ||
        !('id' in started.thread) ||
        typeof started.thread.id !== 'string'
      )
        throw new Error('Missing synthetic thread');
      transport.setDisclosureGuard(started.thread.id, () => Promise.resolve(false));
      await transport.call('turn/start', {
        threadId: started.thread.id,
        input: [{ type: 'text', text: 'New request' }],
      });
      await eventually(() => finished !== undefined);
      expect(calls).toBe(0);
      expect(finished).toMatchObject({
        turn: {
          status: 'failed',
          error: {
            nixProviderError: 'nix.sharing_blocked',
          },
        },
      });
      expect(JSON.stringify(finished)).toContain('new conversation');
    } finally {
      transport.close();
    }
  });
  it('keeps a turn on its original key across tool-result continuations', async () => {
    const sentKeys: (string | null)[] = [];
    let completed = false;
    const transport = new HttpTransport({
      kind: 'anthropic',
      apiKey: 'synthetic-key-before',
      home: tempDir(),
      notify: (method) => {
        if (method === 'turn/completed') completed = true;
      },
      fetch: async (_url, init) => {
        await Promise.resolve();
        sentKeys.push(new Headers(init?.headers).get('x-api-key'));
        return events(sentKeys.length === 1 ? tool : answer);
      },
    });
    transport.setRequestHandler((id) => {
      withProviderKey('synthetic-key-after', () => {
        transport.reply(id, {
          success: true,
          contentItems: [{ type: 'inputText', text: 'Synthetic item' }],
        });
      });
      return true;
    });
    try {
      const started = await transport.call('thread/start', { model: 'synthetic-model' });
      const threadId =
        typeof started === 'object' && started !== null && 'thread' in started
          ? started.thread
          : undefined;
      await transport.call('turn/start', {
        threadId:
          typeof threadId === 'object' && threadId !== null && 'id' in threadId ? threadId.id : '',
        input: [{ type: 'text', text: 'Read one synthetic item' }],
      });
      await eventually(() => completed);
      expect(sentKeys).toEqual(['synthetic-key-before', 'synthetic-key-before']);
    } finally {
      transport.close();
    }
  });

  it('runs a run of read-only calls together, a write after them alone, and replays results in order', async () => {
    const call = (index: number, id: string, name: string, json: string): object[] => [
      {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id, name },
      },
      {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: json },
      },
      { type: 'content_block_stop', index },
    ];
    const round = [
      ...call(0, 'r1', 'nix_read_item', '{"itemId":"one"}'),
      ...call(1, 'r2', 'nix_read_item', '{"itemId":"two"}'),
      ...call(2, 'w1', 'nix_append_note', '{"itemId":"one","markdown":"x"}'),
      ...call(3, 'r3', 'nix_read_item', '{"itemId":"three"}'),
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ];
    const bodies: string[] = [];
    let completed = false;
    const transport = new HttpTransport({
      kind: 'anthropic',
      apiKey: 'synthetic-key',
      home: tempDir(),
      notify: (method) => {
        if (method === 'turn/completed') completed = true;
      },
      fetch: (_url, init) => {
        bodies.push(typeof init?.body === 'string' ? init.body : '');
        return Promise.resolve(events(bodies.length === 1 ? round : answer));
      },
    });
    const asked: string[] = [];
    const held = new Map<string, unknown>();
    transport.setRequestHandler((id, _method, params) => {
      const { tool, arguments: args } = params as { tool: string; arguments: { itemId: string } };
      const label = tool + ':' + args.itemId;
      asked.push(label);
      held.set(label, id);
      return true;
    });
    const answerCall = (callId: string): void => {
      transport.reply(held.get(callId), {
        success: true,
        contentItems: [{ type: 'inputText', text: `result ${callId}` }],
      });
    };
    try {
      const started = (await transport.call('thread/start', { model: 'synthetic-model' })) as {
        thread: { id: string };
      };
      await transport.call('turn/start', {
        threadId: started.thread.id,
        input: [{ type: 'text', text: 'Read and write' }],
      });
      // Both leading reads are asked at once; the write and the read after it are not.
      await eventually(() => asked.length === 2);
      expect(asked).toEqual(['nix_read_item:one', 'nix_read_item:two']);
      answerCall('nix_read_item:two');
      answerCall('nix_read_item:one');
      await eventually(() => asked.length === 3);
      expect(asked).toEqual(['nix_read_item:one', 'nix_read_item:two', 'nix_append_note:one']);
      answerCall('nix_append_note:one');
      await eventually(() => asked.length === 4);
      answerCall('nix_read_item:three');
      await eventually(() => completed);
      const results = (
        JSON.parse(bodies[1] ?? '{}') as { messages: { content: unknown }[] }
      ).messages.at(-1)?.content as { tool_use_id: string }[];
      expect(results.map((r) => r.tool_use_id)).toEqual(['r1', 'r2', 'w1', 'r3']);
    } finally {
      transport.close();
    }
  });

  it('passes reasoning out as it arrives and never keeps it in the thread', async () => {
    const reasoning: string[] = [];
    const bodies: string[] = [];
    let completed = false;
    const transport = new HttpTransport({
      kind: 'anthropic',
      apiKey: 'synthetic-key',
      home: tempDir(),
      notify: (method, payload) => {
        if (method === 'item/reasoning/summaryTextDelta')
          reasoning.push((payload as { delta: string }).delta);
        if (method === 'turn/completed') completed = true;
      },
      fetch: (_url, init) => {
        bodies.push(typeof init?.body === 'string' ? init.body : '');
        return Promise.resolve(
          events([
            { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'thinking_delta', thinking: 'Weighing options' },
            },
            { type: 'content_block_stop', index: 0 },
            ...answer.map((e) => ({ ...e, index: 1 })),
          ]),
        );
      },
    });
    try {
      const started = (await transport.call('thread/start', { model: 'synthetic-model' })) as {
        thread: { id: string };
      };
      const send = async (text: string): Promise<void> => {
        completed = false;
        await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text }],
        });
        await eventually(() => completed);
      };
      await send('First');
      await send('Second');
      expect(reasoning).toEqual(['Weighing options', 'Weighing options']);
      expect(bodies[1]).not.toContain('Weighing');
    } finally {
      transport.close();
    }
  });

  describe('parallel reads', () => {
    const readCall = (index: number, id: string): object[] => [
      {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id, name: 'nix_read_item' },
      },
      {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: '{"itemId":"x"}' },
      },
      { type: 'content_block_stop', index },
    ];
    const round = [
      ...readCall(0, 'r1'),
      ...readCall(1, 'r2'),
      ...readCall(2, 'r3'),
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ];
    interface Result {
      tool_use_id: string;
      is_error: boolean;
      content: string;
    }
    const lastResults = (body: string): Result[] =>
      (JSON.parse(body) as { messages: { role: string; content: unknown }[] }).messages
        .filter((m) => JSON.stringify(m.content).includes('tool_result'))
        .at(-1)?.content as Result[];

    it('answers every outstanding read with a stopped result, in order, when the turn is interrupted', async () => {
      const bodies: string[] = [];
      let completed: unknown;
      const transport = new HttpTransport({
        kind: 'anthropic',
        apiKey: 'synthetic-key',
        home: tempDir(),
        notify: (method, payload) => {
          if (method === 'turn/completed') completed = payload;
        },
        fetch: (_url, init) => {
          bodies.push(typeof init?.body === 'string' ? init.body : '');
          return Promise.resolve(events(bodies.length === 1 ? round : answer));
        },
      });
      const asked: string[] = [];
      transport.setRequestHandler((_id, _method, params) => {
        asked.push((params as { callId: string }).callId);
        return true;
      });
      try {
        const started = (await transport.call('thread/start', { model: 'synthetic-model' })) as {
          thread: { id: string };
        };
        const turn = (await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text: 'Read three' }],
        })) as { turn: { id: string } };
        await eventually(() => asked.length === 3);
        await transport.call('turn/interrupt', { turnId: turn.turn.id });
        await eventually(() => completed !== undefined);
        expect(completed).toMatchObject({ turn: { status: 'interrupted' } });
        completed = undefined;
        await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text: 'Again' }],
        });
        await eventually(() => completed !== undefined);
        const results = lastResults(bodies[1] ?? '{}');
        expect(results.map((r) => r.tool_use_id)).toEqual(['r1', 'r2', 'r3']);
        for (const r of results) {
          expect(r.is_error).toBe(true);
          expect(r.content).toContain('stopped');
        }
      } finally {
        transport.close();
      }
    });

    it('turns one refused and one failing read into error results without disturbing the others', async () => {
      const bodies: string[] = [];
      let completed = false;
      const transport = new HttpTransport({
        kind: 'anthropic',
        apiKey: 'synthetic-key',
        home: tempDir(),
        notify: (method) => {
          if (method === 'turn/completed') completed = true;
        },
        fetch: (_url, init) => {
          bodies.push(typeof init?.body === 'string' ? init.body : '');
          return Promise.resolve(events(bodies.length === 1 ? round : answer));
        },
      });
      // r1 succeeds, r2 is refused by the handler, r3 fails.
      let read = 0;
      transport.setRequestHandler((id) => {
        const callId = 'r' + String(++read);
        if (callId === 'r2') return false;
        transport.reply(id, {
          success: callId === 'r1',
          contentItems: [{ type: 'inputText', text: `result ${callId}` }],
        });
        return true;
      });
      try {
        const started = (await transport.call('thread/start', { model: 'synthetic-model' })) as {
          thread: { id: string };
        };
        await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text: 'Read three' }],
        });
        await eventually(() => completed);
        const results = lastResults(bodies[1] ?? '{}');
        expect(results.map((r) => [r.tool_use_id, r.is_error])).toEqual([
          ['r1', false],
          ['r2', true],
          ['r3', true],
        ]);
        expect(results[1]?.content).toContain('not available');
        expect(results[2]?.content).toContain('result r3');
      } finally {
        transport.close();
      }
    });
  });

  describe('Anthropic thinking', () => {
    const thoughtRound = [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'Plan A' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'sig-1' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'blob' },
      },
      { type: 'content_block_stop', index: 1 },
      ...tool.map((e) => ('index' in e ? { ...e, index: 2 } : e)),
    ];

    const run = async (model: string) => {
      const home = tempDir();
      const bodies: Record<string, unknown>[] = [];
      let completed = false;
      const transport = new HttpTransport({
        kind: 'anthropic',
        apiKey: 'synthetic-key',
        home,
        notify: (method) => {
          if (method === 'turn/completed') completed = true;
        },
        fetch: (_url, init) => {
          bodies.push(
            JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
              string,
              unknown
            >,
          );
          // The first turn: a thinking tool round then the answer; later turns answer at once.
          return Promise.resolve(events(bodies.length === 1 ? thoughtRound : answer));
        },
      });
      transport.setRequestHandler((id) => {
        transport.reply(id, { success: true, contentItems: [{ type: 'inputText', text: 'ok' }] });
        return true;
      });
      const started = (await transport.call('thread/start', { model })) as {
        thread: { id: string };
      };
      const send = async (text: string): Promise<void> => {
        completed = false;
        await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text }],
        });
        await eventually(() => completed);
      };
      return {
        bodies,
        home,
        send,
        id: started.thread.id,
        close: () => {
          transport.close();
        },
      };
    };

    it('thinks on Sonnet, replays the blocks inside the turn only, and never saves them', async () => {
      const t = await run('claude-sonnet-5-5');
      try {
        await t.send('First');
        expect(t.bodies[0]?.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
        const replayed = (
          t.bodies[1]?.messages as { role: string; content: { type: string }[] }[]
        ).find((m) => m.role === 'assistant')?.content;
        expect(replayed?.slice(0, 3)).toEqual([
          { type: 'thinking', thinking: 'Plan A', signature: 'sig-1' },
          { type: 'redacted_thinking', data: 'blob' },
          expect.objectContaining({ type: 'tool_use' }),
        ]);
        await t.send('Second');
        expect(JSON.stringify(t.bodies[2])).not.toContain('sig-1');
        expect(readFileSync(join(t.home, 'threads', `${t.id}.json`), 'utf8')).not.toContain(
          'sig-1',
        );
      } finally {
        t.close();
      }
    });

    it('keeps the thinking of a tool round the owner interrupted, for the next turn', async () => {
      const bodies: Record<string, unknown>[] = [];
      let completed = false;
      let asked = false;
      const transport = new HttpTransport({
        kind: 'anthropic',
        apiKey: 'synthetic-key',
        home: tempDir(),
        notify: (method) => {
          if (method === 'turn/completed') completed = true;
        },
        fetch: (_url, init) => {
          bodies.push(
            JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
              string,
              unknown
            >,
          );
          return Promise.resolve(events(bodies.length === 1 ? thoughtRound : answer));
        },
      });
      transport.setRequestHandler(() => {
        asked = true;
        return true;
      });
      try {
        const started = (await transport.call('thread/start', { model: 'claude-sonnet-5-5' })) as {
          thread: { id: string };
        };
        const turn = (await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text: 'First' }],
        })) as { turn: { id: string } };
        await eventually(() => asked);
        await transport.call('turn/interrupt', { turnId: turn.turn.id });
        await eventually(() => completed);
        completed = false;
        await transport.call('turn/start', {
          threadId: started.thread.id,
          input: [{ type: 'text', text: 'Again' }],
        });
        await eventually(() => completed);
        expect(JSON.stringify(bodies[1])).toContain('sig-1');
      } finally {
        transport.close();
      }
    });

    it('keeps thinking off for Haiku chat', async () => {
      const t = await run('claude-haiku-5-5');
      try {
        await t.send('First');
        expect(t.bodies[0]?.thinking).toEqual({ type: 'disabled' });
      } finally {
        t.close();
      }
    });
  });
});
