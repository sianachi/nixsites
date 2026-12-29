import {
  ProviderFailure,
  providerResponseError,
  readBounded,
  retryDelay,
} from '../providers/provider-errors.ts';
import { ANTHROPIC_CHAT_MODEL, THINKING } from '../shared/models.ts';
import { claudeModelId, estimateCostUsd } from '../shared/pricing.ts';
import type { ModelInfo, ProviderUsage } from '../shared/types.ts';
import { isRecord, str } from '../shared/util.ts';

export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface ProviderToolResult {
  callId: string;
  text: string;
  isError: boolean;
  /** A picture the result carried, a JPEG data URL; each wire encodes it its own way. */
  image?: string | undefined;
}

export interface ProviderMessage {
  role: string;
  text?: string | undefined;
  toolCalls?: ProviderToolCall[] | undefined;
  /**
   * The raw thinking blocks of a tool round, replayed to Anthropic until the turn ends. Never
   * saved and never carried into a later turn: the transport strips them.
   */
  thinking?: Record<string, unknown>[] | undefined;
  /** Stateless OpenAI items used for later tool rounds of this same turn. Never saved. */
  responseItems?: Record<string, unknown>[] | undefined;
  /** Answers the previous assistant message's toolCalls, in order. */
  toolResults?: ProviderToolResult[] | undefined;
  /**
   * The tool allowance line sent after this user message. Saved with the thread, so every later
   * request repeats it byte for byte and the provider's prompt cache keeps matching.
   */
  allowance?: string | undefined;
}

export interface HttpThread {
  id: string;
  model: string;
  system: string;
  /** Built-in skills for this conversation; its own cached block after `system`. */
  skills?: string | undefined;
  tools: unknown[];
  messages: ProviderMessage[];
  /** The first user message, kept once trimming has dropped it: it carries the workspace map. */
  opening?: string | undefined;
  ephemeral: boolean;
  usage: ProviderUsage;
}

export const emptyUsage = (): ProviderUsage => ({
  input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  output_tokens: 0,
});

export interface WireContext {
  fetch: typeof fetch;
  base: string;
  apiKey: string;
  signal: AbortSignal;
  effort?: string | undefined;
  model?: ModelInfo | undefined;
}

export interface ToolAllowance {
  readonly limit: number;
  readonly remaining: number;
}

export interface ProviderWire {
  listModels(context: WireContext, selectedModel?: string): Promise<ModelInfo[]>;
  stream(
    context: WireContext,
    thread: HttpThread,
    onDelta: (delta: string) => void,
    onReasoning?: (delta: string) => void,
    toolAllowance?: ToolAllowance,
  ): Promise<ProviderStreamResult>;
}

function toolAllowanceNotice(thread: HttpThread, allowance: ToolAllowance | undefined): string {
  if (thread.tools.length === 0 || allowance === undefined) return '';
  const { limit, remaining } = allowance;
  const count = `Nix tool allowance for this turn: used ${String(limit - remaining)} of ${String(limit)}. Additional calls available now: ${String(remaining)}.`;
  if (remaining === 0)
    return `${count} Give your final answer using the receipts already available. Distinguish read-only evidence from confirmed changes. State what failed or remains unverified. Do not imply an action ran when its receipt says it did not.`;
  return [
    count,
    'Each read and write counts, including every call in a batch. Reserve enough remaining calls for each requested write that still needs to happen. Size parallel read batches using only the calls left after those reservations.',
    'Use focused searches or read the specific notes named in the request. Stop looking through nearby notes once the necessary facts are established.',
    'For independent writes, submit each through the normal approval process as soon as its own evidence and prerequisites are met. Respect any condition or instruction to make changes together.',
    'Do not say the allowance is exhausted while calls remain.',
  ].join(' ');
}

/** Writes this round's allowance on the newest user message, once: a retry repeats the same text. */
export function stampAllowance(thread: HttpThread, allowance: ToolAllowance | undefined): void {
  const last = thread.messages.at(-1);
  if (last?.role !== 'user' || last.allowance !== undefined) return;
  const notice = toolAllowanceNotice(thread, allowance);
  if (notice !== '') last.allowance = notice;
}

export interface ProviderStreamResult {
  text: string;
  calls: ProviderToolCall[];
  /** Anthropic only: this round's thinking blocks, for replay within the turn. */
  thinking?: Record<string, unknown>[];
  responseItems?: Record<string, unknown>[];
}

/** Bounds one provider request; the 15-minute thinking expiry is the outer guard. */
export const PROVIDER_TIMEOUT_MS = 10 * 60 * 1000;
const LIST_TIMEOUT_MS = 20_000;

export class ResponseTooLongError extends Error {
  constructor() {
    super(
      "The reply reached the model's length limit before it finished, so nothing was changed. Ask for a smaller piece at a time",
    );
  }
}

class SseReadError extends Error {
  constructor() {
    super('The provider connection was interrupted');
  }
}

/** Calls onData for each `data:` line of an event stream until it ends; `[DONE]` ends it early. */
export async function readSse(
  signal: AbortSignal,
  response: Response,
  onData: (data: string) => unknown,
): Promise<void> {
  const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (reader === undefined) return;
  const decoder = new TextDecoder();
  let buffer = '';
  const abort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', abort, { once: true });
  const handle = (line: string): boolean => {
    if (line.length > 1 << 20) throw new Error('provider stream line too long');
    if (line.startsWith('data:') && line.length > 5) {
      const data = line.slice(5).replace(/^[ \t]+|[ \t\r]+$/g, '');
      if (data === '[DONE]') return true;
      return onData(data) === true;
    }
    return false;
  };
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read().catch(() => {
        signal.throwIfAborted();
        throw new SseReadError();
      });
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (handle(line)) return;
      }
      if (buffer.length > 1 << 20) throw new Error('provider stream line too long');
    }
    buffer += decoder.decode();
    if (buffer !== '') handle(buffer);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => undefined);
  }
}

/** A tool call's arguments are a JSON object; text that is not one is replaced by an empty one. */
function argumentsOf(text: string): unknown {
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

function splitDataUrl(url: string | undefined): { media: string; data: string } | undefined {
  if (!url?.startsWith('data:')) return undefined;
  const rest = url.slice(5);
  const cut = rest.indexOf(';base64,');
  if (cut === -1) return undefined;
  const media = rest.slice(0, cut);
  const data = rest.slice(cut + 8);
  return media !== '' && data !== '' ? { media, data } : undefined;
}

export function declaredTools(
  tools: unknown[],
): { name: string; description: string; inputSchema: unknown }[] {
  const declared: { name: string; description: string; inputSchema: unknown }[] = [];
  for (const tool of tools) {
    if (isRecord(tool) && str(tool.name) !== '') {
      declared.push({
        name: str(tool.name),
        description: str(tool.description),
        inputSchema: tool.inputSchema,
      });
    }
  }
  return declared;
}

const EPHEMERAL = { type: 'ephemeral' } as const;

// ---- Anthropic ----

const ANTHROPIC_BASE = 'https://api.anthropic.com';
// Thinking counts against the output budget, along with any structured tool arguments.
const ANTHROPIC_MAX_TOKENS = 32000;

const anthropicModel = (id: string, name: string): ModelInfo => ({
  id,
  name,
  default: id === ANTHROPIC_CHAT_MODEL,
  supportsTools: true,
  supportedEfforts: [],
  defaultEffort: '',
  textOnly: false,
});

// What the model list answers when the key cannot list models.
export const ANTHROPIC_MODELS: readonly ModelInfo[] = [
  anthropicModel(ANTHROPIC_CHAT_MODEL, 'Claude Haiku 5.5'),
  anthropicModel('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
  anthropicModel('claude-opus-5-5', 'Claude Opus 5.5'),
];

function anthropicInit(apiKey: string, signal: AbortSignal, body?: unknown): RequestInit {
  return {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    redirect: 'manual',
    signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

type Block = Record<string, unknown>;

function markLastBlockCached(messages: { role: string; content: string | Block[] }[]): void {
  const last = messages[messages.length - 1];
  if (last === undefined) return;
  if (typeof last.content === 'string') {
    if (last.content !== '')
      last.content = [{ type: 'text', text: last.content, cache_control: EPHEMERAL }];
  } else {
    const block = last.content[last.content.length - 1];
    if (block !== undefined) block.cache_control = EPHEMERAL;
  }
}

export const anthropicWire: ProviderWire = {
  async listModels({ fetch: doFetch, base, apiKey, signal }) {
    const timed = AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]);
    let response: Response;
    try {
      response = await doFetch(
        `${base === '' ? ANTHROPIC_BASE : base}/v1/models?limit=100`,
        anthropicInit(apiKey, timed),
      );
    } catch {
      throw new Error('Anthropic could not be reached');
    }
    if (response.status === 404) return ANTHROPIC_MODELS.map((m) => ({ ...m }));
    if (response.status !== 200) throw await providerResponseError('anthropic', response, true);
    let page: unknown;
    try {
      page = JSON.parse(await readBounded(response, 256 << 10));
    } catch {
      throw new Error('Anthropic returned an unreadable model list');
    }
    const data = isRecord(page) && Array.isArray(page.data) ? (page.data as unknown[]) : [];
    const models: ModelInfo[] = [];
    for (const entry of data) {
      if (!isRecord(entry)) continue;
      const id = str(entry.id);
      if (id === '' || Buffer.byteLength(id) > 160) continue;
      const model = anthropicModel(id, str(entry.display_name) || id);
      if (
        typeof entry.max_tokens === 'number' &&
        Number.isSafeInteger(entry.max_tokens) &&
        entry.max_tokens > 0
      ) {
        model.maxOutputTokens = entry.max_tokens;
      }
      const capabilities = isRecord(entry.capabilities) ? entry.capabilities : {};
      const thinking = isRecord(capabilities.thinking) ? capabilities.thinking : {};
      const preset = isRecord(thinking.types)
        ? thinking.types[THINKING[id]?.type ?? '']
        : undefined;
      if (isRecord(preset) && typeof preset.supported === 'boolean') {
        model.acceptsThinkingPreset = preset.supported;
      }
      models.push(model);
    }
    // The fast model when the key lists it, else the newest the key lists.
    const first = models[0];
    if (first !== undefined && !models.some((m) => m.default)) first.default = true;
    return models.length === 0 ? ANTHROPIC_MODELS.map((m) => ({ ...m })) : models;
  },

  async stream(
    { fetch: doFetch, base, apiKey, signal, model },
    thread,
    onDelta,
    onReasoning,
    toolAllowance,
  ) {
    const ctx = AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    stampAllowance(thread, toolAllowance);
    const messages: { role: string; content: string | Block[] }[] = [];
    for (const message of thread.messages) {
      const allowance: Block[] =
        message.allowance === undefined ? [] : [{ type: 'text', text: message.allowance }];
      if (message.role === 'user' && (message.toolResults?.length ?? 0) > 0) {
        const content: Block[] = (message.toolResults ?? []).map((result) => {
          const picture = splitDataUrl(result.image);
          const body: string | Block[] =
            picture === undefined
              ? result.text
              : [
                  { type: 'text', text: result.text },
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: picture.media, data: picture.data },
                  },
                ];
          return {
            type: 'tool_result',
            tool_use_id: result.callId,
            content: body,
            is_error: result.isError,
          };
        });
        messages.push({ role: 'user', content: [...content, ...allowance] });
      } else if (message.role === 'assistant') {
        const content: Block[] = [...(message.thinking ?? [])];
        if ((message.text ?? '') !== '') content.push({ type: 'text', text: message.text });
        for (const call of message.toolCalls ?? []) {
          content.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: call.arguments ?? {},
          });
        }
        if (content.length > 0) messages.push({ role: 'assistant', content });
      } else if (allowance.length > 0) {
        const text = message.text ?? '';
        messages.push({
          role: 'user',
          content: [...(text === '' ? [] : [{ type: 'text', text }]), ...allowance],
        });
      } else {
        messages.push({ role: 'user', content: message.text ?? '' });
      }
    }
    const tools = declaredTools(thread.tools).map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    }));
    // Two cache breakpoints: the system prompt (with the tools ahead of it, the same on every
    // request in a thread) and the newest message, so each tool round rereads the turn from cache.
    // Nothing in `system` may change between rounds: the allowance line rides on the user messages.
    markLastBlockCached(messages);
    const body: Record<string, unknown> = {
      model: thread.model,
      max_tokens: Math.min(ANTHROPIC_MAX_TOKENS, model?.maxOutputTokens ?? ANTHROPIC_MAX_TOKENS),
      messages,
      stream: true,
    };
    const thinkingSetting = THINKING[thread.model];
    if (thinkingSetting !== undefined && model?.acceptsThinkingPreset !== false)
      body.thinking = thinkingSetting;
    const system: Block[] = [];
    if (thread.system !== '')
      system.push({ type: 'text', text: thread.system, cache_control: EPHEMERAL });
    if ((thread.skills ?? '') !== '')
      system.push({ type: 'text', text: thread.skills, cache_control: EPHEMERAL });
    if (system.length > 0) body.system = system;
    if (tools.length > 0) {
      body.tools = tools;
      // Prior tool_use and tool_result blocks need their definitions for this continuation.
      if (toolAllowance?.remaining === 0) body.tool_choice = { type: 'none' };
    }
    let response: Response;
    try {
      response = await doFetch(
        `${base === '' ? ANTHROPIC_BASE : base}/v1/messages`,
        anthropicInit(apiKey, ctx, body),
      );
    } catch {
      if (ctx.aborted) throw ctx.reason instanceof Error ? ctx.reason : new Error('aborted');
      throw new Error('Anthropic could not be reached');
    }
    if (response.status !== 200) throw await providerResponseError('anthropic', response, false);
    let text = '';
    const calls: ProviderToolCall[] = [];
    const thinking: Record<string, unknown>[] = [];
    const blocks = new Map<
      number,
      { kind: string; id: string; name: string; json: string; thought: Record<string, unknown> }
    >();
    const end = { stopReason: '', stopped: false };
    await readSse(ctx, response, (data) => {
      let event: unknown;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      if (!isRecord(event)) return;
      const index = typeof event.index === 'number' ? event.index : 0;
      const delta = isRecord(event.delta) ? event.delta : undefined;
      switch (event.type) {
        case 'error': {
          const overloaded = isRecord(event.error) && event.error.type === 'overloaded_error';
          throw new ProviderFailure(
            'anthropic',
            response.status,
            overloaded ? 'stream_overloaded' : 'stream_error',
            overloaded ? retryDelay(response, true) : undefined,
          );
        }
        case 'message_start': {
          const usage =
            isRecord(event.message) && isRecord(event.message.usage)
              ? event.message.usage
              : undefined;
          if (usage !== undefined) {
            thread.usage.input_tokens += Number(usage.input_tokens ?? 0) || 0;
            thread.usage.cache_read_input_tokens += Number(usage.cache_read_input_tokens ?? 0) || 0;
            thread.usage.cache_creation_input_tokens +=
              Number(usage.cache_creation_input_tokens ?? 0) || 0;
          }
          break;
        }
        case 'message_delta':
          if (delta !== undefined && str(delta.stop_reason) !== '')
            end.stopReason = str(delta.stop_reason);
          // message_delta carries the message's final output count; message_start's is a stub.
          if (isRecord(event.usage))
            thread.usage.output_tokens += Number(event.usage.output_tokens ?? 0) || 0;
          break;
        case 'message_stop':
          end.stopped = true;
          return true;
        case 'content_block_start':
          if (isRecord(event.content_block)) {
            const block = event.content_block;
            blocks.set(index, {
              kind: str(block.type),
              id: str(block.id),
              name: str(block.name),
              json: '',
              // A thinking block is replayed whole: its text and signature, or a redacted one's data.
              thought:
                block.type === 'thinking'
                  ? { type: 'thinking', thinking: '', signature: '' }
                  : { ...block },
            });
          }
          break;
        case 'content_block_delta': {
          if (delta === undefined) break;
          if (delta.type === 'text_delta' && str(delta.text) !== '') {
            text += str(delta.text);
            onDelta(str(delta.text));
          }
          // Shown while the model works, then dropped: never kept in the thread or sent back.
          if (delta.type === 'thinking_delta' && str(delta.thinking) !== '') {
            onReasoning?.(str(delta.thinking));
            const thought = blocks.get(index)?.thought;
            if (thought !== undefined)
              thought.thinking = str(thought.thinking) + str(delta.thinking);
          }
          if (delta.type === 'signature_delta') {
            const thought = blocks.get(index)?.thought;
            if (thought !== undefined)
              thought.signature = str(thought.signature) + str(delta.signature);
          }
          if (delta.type === 'input_json_delta') {
            const block = blocks.get(index);
            if (block !== undefined) block.json += str(delta.partial_json);
          }
          break;
        }
        case 'content_block_stop': {
          const block = blocks.get(index);
          if (block?.kind === 'tool_use')
            calls.push({ id: block.id, name: block.name, arguments: argumentsOf(block.json) });
          if (block?.kind === 'thinking' || block?.kind === 'redacted_thinking')
            thinking.push(block.thought);
          break;
        }
        default:
          break;
      }
    }).catch((error: unknown) => {
      if (!(error instanceof SseReadError)) throw error;
      throw new ProviderFailure('anthropic', response.status, 'stream_read_error', 250);
    });
    ctx.throwIfAborted();
    // Only a stream that reached message_stop is a whole answer.
    if (end.stopReason === 'max_tokens') throw new ResponseTooLongError();
    if (end.stopReason === 'refusal')
      throw new Error('Claude declined this request. Rephrase it or pick another model');
    if (!end.stopped)
      throw new ProviderFailure('anthropic', response.status, 'stream_truncated', 250);
    return { text, calls, thinking };
  },
};

// ---- OpenRouter: the chat completions API ----

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

function openrouterInit(apiKey: string, signal: AbortSignal, body?: unknown): RequestInit {
  return {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      'X-Title': 'Nix companion',
    },
    redirect: 'manual',
    signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export const openrouterWire: ProviderWire = {
  async listModels({ fetch: doFetch, base, apiKey, signal }, selectedModel) {
    const timed = AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]);
    let response: Response;
    try {
      response = await doFetch(
        `${base === '' ? OPENROUTER_BASE : base}/models`,
        openrouterInit(apiKey, timed),
      );
    } catch {
      throw new Error('OpenRouter could not be reached');
    }
    if (response.status !== 200) throw await providerResponseError('openrouter', response, true);
    let page: unknown;
    try {
      page = JSON.parse(await readBounded(response, 4 << 20));
    } catch {
      throw new Error('OpenRouter returned an unreadable model list');
    }
    const data = isRecord(page) && Array.isArray(page.data) ? (page.data as unknown[]) : [];
    const models: ModelInfo[] = [];
    for (const entry of data) {
      if (!isRecord(entry)) continue;
      const id = str(entry.id);
      if (id === '' || Buffer.byteLength(id) > 160) continue;
      if (models.length === 100) {
        if (id !== selectedModel || models.some((model) => model.id === id)) continue;
        models.pop();
      }
      const parameters = Array.isArray(entry.supported_parameters)
        ? (entry.supported_parameters as unknown[])
        : [];
      const modalities =
        isRecord(entry.architecture) && Array.isArray(entry.architecture.input_modalities)
          ? (entry.architecture.input_modalities as unknown[])
          : [];
      let name = str(entry.name);
      if (name === '' || Buffer.byteLength(name) > 200) name = id;
      models.push({
        id,
        name,
        default: false,
        supportsTools: parameters.includes('tools'),
        supportedEfforts: [],
        defaultEffort: '',
        textOnly: !modalities.includes('image'),
      });
    }
    const first = models[0];
    if (first === undefined) throw new Error('OpenRouter listed no models for this key');
    first.default = true;
    return models;
  },

  async stream(
    { fetch: doFetch, base, apiKey, signal },
    thread,
    onDelta,
    onReasoning,
    toolAllowance,
  ) {
    const ctx = AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    // A Claude model caches by prefix, so its allowance line follows the user messages, as on the
    // Anthropic wire. Other models keep it in the system message, where it has always been.
    const claude = thread.model.startsWith('anthropic/');
    if (claude) stampAllowance(thread, toolAllowance);
    const allowance = claude ? '' : toolAllowanceNotice(thread, toolAllowance);
    const skills = thread.skills ?? '';
    let systemContent: string | Block[] = [thread.system, skills, allowance]
      .filter(Boolean)
      .join('\n\n');
    // OpenRouter passes Anthropic's cache breakpoints through, and only Claude models need one.
    if (claude && thread.system !== '') {
      systemContent = [{ type: 'text', text: thread.system, cache_control: EPHEMERAL }];
      if (skills !== '')
        systemContent.push({ type: 'text', text: skills, cache_control: EPHEMERAL });
    }
    const messages: Block[] = [{ role: 'system', content: systemContent }];
    for (const message of thread.messages) {
      if (message.role === 'user' && (message.toolResults?.length ?? 0) > 0) {
        const images: Block[] = [];
        for (const result of message.toolResults ?? []) {
          messages.push({ role: 'tool', tool_call_id: result.callId, content: result.text });
          if ((result.image ?? '') !== '')
            images.push({ type: 'image_url', image_url: { url: result.image } });
        }
        // Chat completions take no pictures in a tool message, so they follow as a user message.
        if (images.length > 0) {
          messages.push({
            role: 'user',
            content: [
              { type: 'text', text: 'The picture the tool result above returned.' },
              ...images,
            ],
          });
        }
      } else if (message.role === 'assistant') {
        const entry: Block = { role: 'assistant', content: message.text ?? '' };
        if ((message.toolCalls?.length ?? 0) > 0) {
          entry.tool_calls = (message.toolCalls ?? []).map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
          }));
        }
        messages.push(entry);
      } else {
        messages.push({ role: 'user', content: message.text ?? '' });
      }
      if (claude && message.allowance !== undefined) {
        const notice: Block = { type: 'text', text: message.allowance };
        // The newest message is the cache breakpoint, so the next round rereads the turn.
        if (message === thread.messages.at(-1)) notice.cache_control = EPHEMERAL;
        const text = message.toolResults?.length ? '' : (message.text ?? '');
        // A typed message and its line are one user message; after tool results it stands alone.
        if (text !== '') messages.pop();
        messages.push({
          role: 'user',
          content: [...(text === '' ? [] : [{ type: 'text', text }]), notice],
        });
      }
    }
    const tools = declaredTools(thread.tools).map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    }));
    // `usage.include` makes the last chunk carry the token counts and the price OpenRouter charged.
    const body: Record<string, unknown> = {
      model: thread.model,
      messages,
      stream: true,
      usage: { include: true },
    };
    if (tools.length > 0) {
      body.tools = tools;
      if (toolAllowance?.remaining === 0) body.tool_choice = 'none';
    }
    let response: Response;
    try {
      response = await doFetch(
        `${base === '' ? OPENROUTER_BASE : base}/chat/completions`,
        openrouterInit(apiKey, ctx, body),
      );
    } catch {
      if (ctx.aborted) throw ctx.reason instanceof Error ? ctx.reason : new Error('aborted');
      throw new Error('OpenRouter could not be reached');
    }
    if (response.status !== 200) throw await providerResponseError('openrouter', response, false);
    let text = '';
    let counted = false;
    const partials = new Map<number, { id: string; name: string; arguments: string }>();
    await readSse(ctx, response, (data) => {
      let chunk: unknown;
      try {
        chunk = JSON.parse(data);
      } catch {
        return;
      }
      if (!isRecord(chunk)) return;
      if (isRecord(chunk.error))
        throw new Error('OpenRouter reported an error during the response');
      if (isRecord(chunk.usage)) {
        counted = true;
        const cached = isRecord(chunk.usage.prompt_tokens_details)
          ? Number(chunk.usage.prompt_tokens_details.cached_tokens ?? 0) || 0
          : 0;
        const prompt = Number(chunk.usage.prompt_tokens ?? 0) || 0;
        thread.usage.input_tokens += Math.max(prompt - cached, 0);
        thread.usage.cache_read_input_tokens += cached;
        thread.usage.output_tokens += Number(chunk.usage.completion_tokens ?? 0) || 0;
        if (typeof chunk.usage.cost === 'number')
          thread.usage.cost_usd = (thread.usage.cost_usd ?? 0) + chunk.usage.cost;
      }
      for (const choice of Array.isArray(chunk.choices) ? (chunk.choices as unknown[]) : []) {
        if (!isRecord(choice)) continue;
        if (choice.finish_reason === 'length') throw new ResponseTooLongError();
        const delta = isRecord(choice.delta) ? choice.delta : {};
        const reasoning = str(delta.reasoning);
        if (reasoning !== '') onReasoning?.(reasoning);
        if (str(delta.content) !== '') {
          text += str(delta.content);
          onDelta(str(delta.content));
        }
        for (const call of Array.isArray(delta.tool_calls) ? (delta.tool_calls as unknown[]) : []) {
          if (!isRecord(call)) continue;
          const index = typeof call.index === 'number' ? call.index : 0;
          let partial = partials.get(index);
          if (partial === undefined) {
            partial = { id: '', name: '', arguments: '' };
            partials.set(index, partial);
          }
          const fn = isRecord(call.function) ? call.function : {};
          if (str(call.id) !== '') partial.id = str(call.id);
          if (str(fn.name) !== '') partial.name = str(fn.name);
          partial.arguments += str(fn.arguments);
        }
      }
    }).finally(() => {
      if (counted) return;
      // shortcut: a stream that ends before its usage chunk is estimated at 4 characters a token, priced as the
      // model's own Claude price (an OpenRouter Claude id is mapped) or else the dearest one, so it never counts as free; upgrade if OpenRouter
      // offers a generation lookup by id.
      const input = Math.ceil(JSON.stringify(body).length / 4);
      const output = Math.ceil(text.length / 4);
      thread.usage.input_tokens += input;
      thread.usage.output_tokens += output;
      const cost = estimateCostUsd('anthropic', claudeModelId(thread.model), {
        input_tokens: input,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        output_tokens: output,
      });
      thread.usage.cost_usd = (thread.usage.cost_usd ?? 0) + (cost ?? 0);
    });
    const calls: ProviderToolCall[] = [];
    for (const partial of partials.values()) {
      if (partial.name === '') continue;
      calls.push({
        id: partial.id === '' ? `call-${partial.name.replaceAll(' ', '-')}` : partial.id,
        name: partial.name,
        arguments: argumentsOf(partial.arguments),
      });
    }
    return { text, calls };
  },
};
