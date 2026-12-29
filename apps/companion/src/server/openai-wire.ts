import { z } from 'zod';

import {
  ModelSelectionError,
  ProviderFailure,
  openAiQuotaCode,
  providerResponseError,
  readBounded,
} from '../providers/provider-errors.ts';
import { OPENAI_CHAT_MODEL, OPENAI_DEEP_MODEL } from '../shared/models.ts';
import type { ModelInfo, ProviderUsage } from '../shared/types.ts';
import { isRecord } from '../shared/util.ts';
import {
  declaredTools,
  PROVIDER_TIMEOUT_MS,
  readSse,
  stampAllowance,
  type HttpThread,
  type ProviderStreamResult,
  type ProviderWire,
  type WireContext,
} from './wire.ts';

const BASE = 'https://api.openai.com/v1';
const MAX_STREAM_BYTES = 4 << 20;

// The models endpoint reports access, not modalities, tools or supported efforts.
const MODELS = [
  {
    id: OPENAI_CHAT_MODEL,
    name: 'GPT-6 Luna',
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    effort: 'low',
    prices: { input: 0.1, cached: 0.01, cacheWrite: 0.125, longCacheWrite: 0.25, output: 0.5 },
  },
  {
    id: OPENAI_DEEP_MODEL,
    name: 'GPT-6.2 Sol',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effort: 'medium',
    prices: { input: 2, cached: 0.1, cacheWrite: 2.5, longCacheWrite: 5, output: 10 },
  },
];

const count = z.int().nonnegative().max(2_000_000);
const usage = z.object({
  input_tokens: count,
  output_tokens: count,
  input_tokens_details: z
    .object({
      cached_tokens: count.optional(),
      cache_write_tokens: count.optional(),
      cache_write_tokens_details: z.object({ ttl_12h_tokens: count.optional() }).nullish(),
    })
    .nullish(),
});
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const status = z.enum(['in_progress', 'completed', 'incomplete']).optional();
const reasoning = z.object({
  type: z.literal('reasoning'),
  id,
  // Summaries are separate from encrypted reasoning and may be empty.
  summary: z.array(z.object({ type: z.literal('summary_text'), text: z.string() })).default([]),
  encrypted_content: z.string().nullish(),
  status,
});
const output = z.discriminatedUnion('type', [
  reasoning,
  z.object({
    type: z.literal('message'),
    id,
    role: z.literal('assistant'),
    phase: z.enum(['commentary', 'final_answer']).nullish(),
    content: z.array(
      z.discriminatedUnion('type', [
        z.object({
          type: z.literal('output_text'),
          text: z.string(),
          annotations: z.array(z.unknown()).default([]),
          logprobs: z.array(z.unknown()).optional(),
        }),
        z.object({ type: z.literal('refusal'), refusal: z.string() }),
      ]),
    ),
    status,
  }),
  z.object({
    type: z.literal('function_call'),
    id,
    call_id: id,
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    arguments: z.string(),
    status,
    async: z.literal(false).nullish(),
    namespace: z.null().optional(),
    caller: z.object({ type: z.literal('direct') }).nullish(),
  }),
]);
const usageEnvelope = z.object({ usage: usage.nullish() });
const completion = z.object({ status: z.literal('completed'), output: z.array(output).max(128) });
const argsSchema = z.record(z.string(), z.unknown());
const completedReasoning = reasoning.extend({ encrypted_content: z.string().min(1) });

type Model = (typeof MODELS)[number];

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function request(
  context: WireContext,
  endpoint: '/models' | '/responses',
  signal: AbortSignal,
  body?: string,
): Promise<Response> {
  try {
    signal.throwIfAborted();
    return await context.fetch(`${context.base || BASE}${endpoint}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${context.apiKey}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      redirect: 'manual',
      signal,
      ...(body === undefined ? {} : { body }),
    });
  } catch {
    signal.throwIfAborted();
    throw new Error('OpenAI could not be reached. Retry the message.');
  }
}

function inputItems(thread: HttpThread): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  for (const message of thread.messages) {
    if (message.role === 'assistant') {
      if (message.responseItems !== undefined) {
        items.push(...message.responseItems);
      } else {
        if (message.text) {
          items.push({
            role: 'assistant',
            content: message.text,
            phase: message.toolCalls?.length ? 'commentary' : 'final_answer',
          });
        }
        for (const call of message.toolCalls ?? []) {
          items.push({
            type: 'function_call',
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(call.arguments ?? {}),
          });
        }
      }
    } else if (message.toolResults?.length) {
      for (const result of message.toolResults) {
        const image = result.image;
        items.push({
          type: 'function_call_output',
          call_id: result.callId,
          output:
            image && /^data:image\/(jpeg|png|gif|webp);base64,[a-z0-9+/]+=*$/i.test(image)
              ? [
                  { type: 'input_text', text: result.text },
                  { type: 'input_image', image_url: image, detail: 'auto' },
                ]
              : result.text,
        });
      }
    } else {
      items.push({ role: 'user', content: message.text ?? '' });
    }
    if (message.allowance) items.push({ role: 'developer', content: message.allowance });
  }
  return items;
}

/** OpenAI totals include cached reads and writes. Core records those separately. */
function addUsage(total: ProviderUsage, measured: z.infer<typeof usage>, model: Model): void {
  const details = measured.input_tokens_details;
  const cached = Math.min(measured.input_tokens, details?.cached_tokens ?? 0);
  const written = Math.min(measured.input_tokens - cached, details?.cache_write_tokens ?? 0);
  const longWrite = Math.min(written, details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0);
  const input = measured.input_tokens - cached - written;
  const prices = model.prices;
  const long = measured.input_tokens > 272_000;
  const inputCost =
    input * prices.input +
    cached * prices.cached +
    (written - longWrite) * prices.cacheWrite +
    longWrite * prices.longCacheWrite;
  total.input_tokens += input;
  total.cache_read_input_tokens += cached;
  total.cache_creation_input_tokens += written;
  total.output_tokens += measured.output_tokens;
  total.cost_usd =
    (total.cost_usd ?? 0) +
    (inputCost * (long ? 2 : 1) + measured.output_tokens * prices.output * (long ? 1.5 : 1)) /
      1_000_000;
}

function streamFailure(code: unknown): ProviderFailure {
  return new ProviderFailure(
    'openai',
    200,
    openAiQuotaCode(code) || (code === 'rate_limit_exceeded' ? 'rate_limited' : 'stream_error'),
  );
}

export const openaiWire: ProviderWire = {
  async listModels(context) {
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(20_000)]);
    const response = await request(context, '/models', signal);
    if (response.status !== 200) throw await providerResponseError('openai', response, true);
    const catalog = z
      .object({ data: z.array(z.object({ id: z.string() })).max(4096) })
      .safeParse(parseJson(await readBounded(response, 512 << 10)));
    if (!catalog.success) throw new Error('OpenAI returned an invalid model list.');
    const available = new Set(catalog.data.data.map((model) => model.id));
    const models: ModelInfo[] = MODELS.filter((model) => available.has(model.id)).map(
      (model, index) => ({
        id: model.id,
        name: model.name,
        default: index === 0,
        supportsTools: true,
        supportedEfforts: model.efforts,
        defaultEffort: model.effort,
        textOnly: false,
      }),
    );
    if (models.length === 0) throw new ModelSelectionError('openai', 'model_unavailable');
    return models;
  },

  async stream(context, thread, onDelta, onReasoning, allowance) {
    const model = MODELS.find((entry) => entry.id === thread.model);
    if (model === undefined) throw new ProviderFailure('openai', 404, 'model_unavailable');
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    stampAllowance(thread, allowance);
    const tools = declaredTools(thread.tools).map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      // Existing Nix schemas use optional keys. The approval flow validates each call.
      strict: false,
    }));
    const names = new Set(tools.map((tool) => tool.name));
    const serialized = JSON.stringify({
      model: model.id,
      instructions: ['Formatting re-enabled', thread.system, thread.skills]
        .filter(Boolean)
        .join('\n\n'),
      input: inputItems(thread),
      reasoning: {
        effort: model.efforts.includes(context.effort ?? '') ? context.effort : model.effort,
      },
      max_output_tokens: 32_000,
      stream: true,
      store: false,
      service_tier: 'default',
      ...(tools.length === 0
        ? {}
        : {
            tools,
            ...(allowance?.remaining === 0 ? { tool_choice: 'none' } : {}),
          }),
    });
    const response = await request(context, '/responses', signal, serialized);
    if (response.status !== 200) throw await providerResponseError('openai', response, false);

    const state: { done?: z.infer<typeof completion> } = {};
    const reasoningItems = new Map<string, z.infer<typeof completedReasoning>>();
    let readBytes = 0;
    await readSse(signal, response, (data) => {
      readBytes += Buffer.byteLength(data);
      const event = parseJson(data);
      if (readBytes > MAX_STREAM_BYTES || !isRecord(event) || typeof event.type !== 'string')
        throw new ProviderFailure('openai', 200, 'stream_error');
      switch (event.type) {
        case 'response.output_text.delta':
        case 'response.refusal.delta':
          if (typeof event.delta === 'string') onDelta(event.delta);
          break;
        case 'response.reasoning_summary_text.delta':
          if (typeof event.delta === 'string') onReasoning?.(event.delta);
          break;
        case 'response.output_item.done': {
          const item = completedReasoning.safeParse(event.item);
          if (
            item.success &&
            item.data.status !== 'incomplete' &&
            item.data.status !== 'in_progress'
          ) {
            reasoningItems.set(item.data.id, item.data);
          }
          break;
        }
        case 'error':
          throw streamFailure(event.code);
        case 'response.completed':
        case 'response.incomplete':
        case 'response.failed': {
          const measured = usageEnvelope.safeParse(event.response);
          if (measured.success && measured.data.usage)
            addUsage(thread.usage, measured.data.usage, model);
          if (event.type === 'response.failed') {
            const error = isRecord(event.response) ? event.response.error : undefined;
            throw streamFailure(isRecord(error) ? error.code : undefined);
          }
          if (event.type === 'response.incomplete')
            throw new ProviderFailure('openai', 200, 'stream_incomplete');
          const finished = completion.safeParse(event.response);
          if (!finished.success) throw new ProviderFailure('openai', 200, 'stream_error');
          state.done = finished.data;
          return true;
        }
        default:
          break;
      }
      return false;
    });
    signal.throwIfAborted();
    if (state.done === undefined) throw new ProviderFailure('openai', 200, 'stream_truncated');

    // Execute only complete, allowlisted calls in the terminal response, never from streamed deltas.
    const calls: ProviderStreamResult['calls'] = [];
    const responseItems: Record<string, unknown>[] = [];
    const text: string[] = [];
    const itemIds = new Set<string>();
    const callIds = new Set(
      thread.messages.flatMap((message) => (message.toolCalls ?? []).map((call) => call.id)),
    );
    for (const item of state.done.output) {
      if (itemIds.has(item.id) || item.status === 'incomplete' || item.status === 'in_progress')
        throw new ProviderFailure('openai', 200, 'stream_error');
      itemIds.add(item.id);
      switch (item.type) {
        case 'reasoning': {
          const finished = reasoningItems.get(item.id) ?? item;
          if (finished.encrypted_content) responseItems.push(finished);
          break;
        }
        case 'message': {
          text.push(
            item.content
              .map((part) => (part.type === 'output_text' ? part.text : part.refusal))
              .join(''),
          );
          responseItems.push(item);
          break;
        }
        case 'function_call': {
          const args = argsSchema.safeParse(parseJson(item.arguments));
          if (!args.success || !names.has(item.name) || callIds.has(item.call_id))
            throw new ProviderFailure('openai', 200, 'stream_error');
          callIds.add(item.call_id);
          calls.push({ id: item.call_id, name: item.name, arguments: args.data });
          responseItems.push(item);
          break;
        }
      }
    }
    return { text: text.join('\n\n'), calls, responseItems };
  },
};
