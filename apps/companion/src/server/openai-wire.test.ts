import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { providerFailureToken } from '../providers/provider-errors.ts';
import { OPENAI_CHAT_MODEL, OPENAI_DEEP_MODEL } from '../shared/models.ts';
import { isRecord } from '../shared/util.ts';
import { eventually, tempDir } from '../testing/testing.ts';
import { HttpTransport, withProviderKey } from './http-transport.ts';
import { openaiWire } from './openai-wire.ts';
import { emptyUsage, type HttpThread } from './wire.ts';

const OWNER_KEY = 'synthetic-owner-key';
const OTHER_KEY = 'synthetic-other-key';
const SECRET_REASONING = 'synthetic-encrypted-reasoning';
const TOOL = {
  name: 'nix_look',
  description: 'Look at the approved page.',
  inputSchema: { type: 'object' },
};
const IMAGE = 'data:image/jpeg;base64,YQ==';
const ITEMS = [
  {
    type: 'reasoning',
    id: 'rs_approved',
    summary: [],
    encrypted_content: SECRET_REASONING,
    status: 'completed',
  },
  {
    type: 'function_call',
    id: 'fc_approved',
    call_id: 'call_approved',
    name: TOOL.name,
    arguments: '{"itemId":"visible"}',
    status: 'completed',
  },
] as const;
const METER = {
  input_tokens: 5_000,
  output_tokens: 10,
  input_tokens_details: {
    cached_tokens: 1_000,
    cache_write_tokens: 2_000,
    cache_write_tokens_details: { ttl_12h_tokens: 1_000 },
  },
};

function events(...objects: object[]) {
  return new Response(objects.map((object) => `data: ${JSON.stringify(object)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function complete(items: readonly object[], usage: unknown = METER) {
  return { type: 'response.completed', response: { status: 'completed', output: items, usage } };
}

function message(text: string) {
  return {
    type: 'message',
    id: 'msg_reply',
    role: 'assistant',
    status: 'completed',
    phase: 'final_answer',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
}

function catalog() {
  return Response.json({
    data: [
      { id: OPENAI_DEEP_MODEL },
      { id: 'gpt-image-2.6-sunburst' },
      { id: OPENAI_CHAT_MODEL },
      { id: 'gpt-realtime-2.1' },
    ],
  });
}

async function startThread(transport: HttpTransport, model = '') {
  const started = await withProviderKey(OWNER_KEY, () =>
    transport.call('thread/start', {
      model,
      baseInstructions: 'Follow Nix tool approvals.',
      skills: 'Current Nix skills.',
      dynamicTools: [TOOL],
    }),
  );
  if (!isRecord(started) || !isRecord(started.thread) || typeof started.thread.id !== 'string')
    throw new Error('Expected a local provider thread');
  return started.thread.id;
}

function rawBody(init: RequestInit | undefined): string {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON provider request');
  return init.body;
}

function thread(): HttpThread {
  return {
    id: 'fixture',
    model: OPENAI_CHAT_MODEL,
    system: 'Rules',
    tools: [TOOL],
    messages: [{ role: 'user', text: 'Read the note' }],
    ephemeral: true,
    usage: emptyUsage(),
  };
}

describe('OpenAI Responses', () => {
  it('reports a typed selection failure when only voice models are available', async () => {
    await expect(
      openaiWire.listModels({
        fetch: () => Promise.resolve(Response.json({ data: [{ id: 'gpt-live-1.2' }] })),
        base: '',
        apiKey: OWNER_KEY,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ token: 'openai.model_unavailable' });
  });
  it('uses the key to discover supported models and prefers Luna', async () => {
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(catalog()));
    const models = await openaiWire.listModels({
      fetch: fetcher,
      base: '',
      apiKey: OWNER_KEY,
      signal: new AbortController().signal,
    });
    expect(
      models.map(({ id, default: preferred, supportsTools, textOnly }) => ({
        id,
        preferred,
        supportsTools,
        textOnly,
      })),
    ).toEqual([
      { id: OPENAI_CHAT_MODEL, preferred: true, supportsTools: true, textOnly: false },
      { id: OPENAI_DEEP_MODEL, preferred: false, supportsTools: true, textOnly: false },
    ]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://api.openai.com/v1/models',
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        headers: { Authorization: `Bearer ${OWNER_KEY}` },
      }),
    );
  });

  it('waits for the normal tool result, replays reasoning and vision to the same key, and only saves ordinary history', async () => {
    const home = tempDir();
    const notified = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catalog())
      .mockResolvedValueOnce(
        events(
          { type: 'response.output_item.done', item: ITEMS[0] },
          complete([{ ...ITEMS[0], encrypted_content: null }, ITEMS[1]]),
        ),
      )
      .mockResolvedValueOnce(catalog())
      .mockResolvedValueOnce(
        events({ type: 'response.output_text.delta', delta: 'Done' }, complete([message('Done')])),
      );
    const transport = new HttpTransport({ kind: 'openai', home, notify: notified, fetch: fetcher });
    let pending: unknown;
    const approvals = vi.fn((id: unknown) => {
      pending = id;
      return true;
    });
    transport.setRequestHandler(approvals);
    const id = await startThread(transport);
    const guard = vi.fn(() => Promise.resolve(true));
    transport.setDisclosureGuard(id, guard);
    await withProviderKey(OWNER_KEY, () =>
      transport.call('turn/start', {
        threadId: id,
        input: [{ type: 'text', text: 'Look at the approved page' }],
        maxToolCalls: 1,
      }),
    );
    await eventually(() => pending !== undefined);
    expect(approvals).toHaveBeenCalledExactlyOnceWith(
      pending,
      'item/tool/call',
      {
        arguments: { itemId: 'visible' },
        callId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        threadId: id,
        tool: TOOL.name,
      },
      expect.any(Number),
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    const first = rawBody(fetcher.mock.calls[1]?.[1]);
    expect(JSON.parse(first)).toMatchObject({
      model: OPENAI_CHAT_MODEL,
      store: false,
      stream: true,
      reasoning: { effort: 'low' },
      tools: [{ type: 'function', name: TOOL.name, parameters: TOOL.inputSchema, strict: false }],
    });
    expect(first).toContain('Current Nix skills.');
    expect(first).not.toContain(OWNER_KEY);

    await withProviderKey(OTHER_KEY, () => transport.call('model/list', {}));
    transport.reply(pending, {
      success: true,
      contentItems: [
        { type: 'inputText', text: 'Confirmed visual result' },
        { type: 'inputImage', imageUrl: IMAGE },
      ],
    });
    await eventually(() => notified.mock.calls.some(([type]) => type === 'turn/completed'));
    expect(fetcher).toHaveBeenCalledTimes(4);
    const final = fetcher.mock.calls[3];
    expect(final?.[0]).toBe('https://api.openai.com/v1/responses');
    expect(final?.[1]).toMatchObject({
      redirect: 'manual',
      headers: { Authorization: `Bearer ${OWNER_KEY}` },
    });
    expect(fetcher.mock.calls[2]?.[1]?.headers).toMatchObject({
      Authorization: `Bearer ${OTHER_KEY}`,
    });
    const second = rawBody(final?.[1]);
    expect(JSON.parse(second)).toMatchObject({
      tool_choice: 'none',
      input: expect.arrayContaining([
        expect.objectContaining({ type: 'reasoning', encrypted_content: SECRET_REASONING }),
        expect.objectContaining({ type: 'function_call', call_id: 'call_approved' }),
        {
          type: 'function_call_output',
          call_id: 'call_approved',
          output: [
            { type: 'input_text', text: 'Confirmed visual result' },
            { type: 'input_image', image_url: IMAGE, detail: 'auto' },
          ],
        },
      ]) as unknown,
    });
    expect(notified).toHaveBeenCalledWith(
      'item/agentMessage/delta',
      expect.objectContaining({ delta: 'Done' }),
    );
    expect(notified).toHaveBeenCalledWith('turn/completed', {
      threadId: id,
      turn: {
        status: 'completed',
        model: OPENAI_CHAT_MODEL,
        cacheRounds: '1000/2000 1000/2000',
        usage: {
          input_tokens: 4_000,
          cache_read_input_tokens: 2_000,
          cache_creation_input_tokens: 4_000,
          output_tokens: 20,
          cost_usd: expect.closeTo(0.00118, 8) as unknown,
        },
      },
    });
    expect(guard).toHaveBeenCalledTimes(2);
    const path = join(home, 'threads', 'openai', `${id}.json`);
    const saved = readFileSync(path, 'utf8');
    expect(saved).toContain('Confirmed visual result');
    expect(saved).not.toContain(SECRET_REASONING);
    expect(saved).not.toContain(OWNER_KEY);
    expect(existsSync(join(home, 'threads', `${id}.json`))).toBe(false);
    transport.close();

    const reopenedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(events(complete([message('Follow-up')])));
    const reopenedEvents = vi.fn();
    const reopened = new HttpTransport({
      kind: 'openai',
      home,
      notify: reopenedEvents,
      fetch: reopenedFetch,
    });
    await reopened.call('thread/resume', { threadId: id, model: OPENAI_DEEP_MODEL });
    await withProviderKey(OWNER_KEY, () =>
      reopened.call('turn/start', {
        effort: 'high',
        threadId: id,
        input: [{ type: 'text', text: 'Explain the result' }],
      }),
    );
    await eventually(() => reopenedEvents.mock.calls.some(([type]) => type === 'turn/completed'));
    const resumed = rawBody(reopenedFetch.mock.calls[0]?.[1]);
    expect(JSON.parse(resumed)).toMatchObject({
      model: OPENAI_DEEP_MODEL,
      reasoning: { effort: 'high' },
      store: false,
    });
    expect(resumed).toContain('Confirmed visual result');
    expect(resumed).not.toContain(SECRET_REASONING);
    expect(resumed).not.toContain('previous_response_id');
    reopened.close();

    const other = new HttpTransport({
      kind: 'anthropic',
      home,
      notify: vi.fn(),
      fetch: reopenedFetch,
    });
    await expect(other.call('thread/resume', { threadId: id })).rejects.toThrow(
      'no longer available',
    );
    other.close();
  });

  it('rejects an undeclared call or a truncated stream before offering any tool', async () => {
    const model = thread();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(events(complete([{ ...ITEMS[1], name: 'unregistered' }])))
      .mockResolvedValueOnce(events({ type: 'response.output_item.done', item: ITEMS[1] }));
    const context = {
      fetch: fetcher,
      base: '',
      apiKey: OWNER_KEY,
      signal: new AbortController().signal,
    };
    await expect(openaiWire.stream(context, model, vi.fn())).rejects.toThrow(
      'error during the response',
    );
    await expect(openaiWire.stream(context, model, vi.fn())).rejects.toThrow(
      'before the response finished',
    );
  });

  it('counts a reported incomplete response and never retries exhausted API credits', async () => {
    const model = thread();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        events({
          type: 'response.incomplete',
          response: { status: 'incomplete', usage: { input_tokens: 300_000, output_tokens: 10 } },
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            error: { code: 'credit_balance_exhausted', message: 'secret provider error' },
          },
          { status: 429, headers: { 'Retry-After': '1' } },
        ),
      );
    const context = {
      fetch: fetcher,
      base: '',
      apiKey: OWNER_KEY,
      signal: new AbortController().signal,
    };
    await expect(openaiWire.stream(context, model, vi.fn())).rejects.toThrow('before finishing');
    expect(model.usage.input_tokens).toBe(300_000);
    expect(model.usage.cost_usd).toBeCloseTo(0.0600075, 8);
    try {
      await openaiWire.stream(context, model, vi.fn());
      throw new Error('Expected a provider failure');
    } catch (error) {
      expect(providerFailureToken(error)).toBe('openai.credit_balance.429');
      expect(error).toMatchObject({ retryDelayMs: undefined });
      expect(String(error)).not.toContain('secret provider error');
    }
  });
});
