import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import type { components } from '../generated/api.js';
import { noContentSchema } from '../schemas/index.js';
import {
  petCallSchema,
  petCallKeySchema,
  type PetCall,
  type PetCallKey,
  petConnectionSchema,
  petSettingsResponseSchema,
  petUsageResponseSchema,
  type PetUsageResponse,
  type PetSettings,
  type PetSettingsResponse,
  type PetConnection,
  petProvidersResponseSchema,
  petProviderKeySchema,
  petProviderModelsSchema,
  type PetProviderModels,
  type PetProvidersResponse,
  type PetProviderKey,
} from '../schemas/pets.js';
import { isUuid } from '../util.js';

const settingsKey = ['me', 'pets', 'settings'] as const;

export const settings = (): QueryEndpoint<PetSettingsResponse> =>
  defineQuery({
    operation: 'pets.settings',
    path: '/api/v1/me/pets/settings',
    schema: petSettingsResponseSchema,
    cacheKey: settingsKey,
  });

export const saveSettings = (
  expectedRevision: number,
  value: PetSettings,
): CommandEndpoint<PetSettingsResponse> =>
  defineCommand({
    operation: 'pets.saveSettings',
    method: 'PUT',
    path: '/api/v1/me/pets/settings',
    schema: petSettingsResponseSchema,
    body: {
      expectedRevision,
      // Settings read from before memory existed carry neither field: no memories, and ask first.
      settings: {
        ...value,
        memories: value.memories ?? null,
        memoryMode: value.memoryMode ?? 'ask',
        monthlyBudgetUsd: value.monthlyBudgetUsd ?? null,
      },
    } satisfies components['schemas']['SavePetSettingsRequest'],
    invalidates: [settingsKey],
  });

/** The owner's pet usage for the current month, or an earlier one (yyyy-MM), with the budget. */
export const usage = (month?: string): QueryEndpoint<PetUsageResponse> =>
  defineQuery({
    operation: 'pets.usage',
    path: '/api/v1/me/pets/usage',
    ...(month === undefined ? {} : { query: { month } }),
    schema: petUsageResponseSchema,
    cacheKey: ['me', 'pets', 'usage', month ?? 'current'] as const,
  });

const providersKey = ['me', 'pets', 'providers'] as const;

/** The owner's stored provider keys, hints only. */
export const providers = (): QueryEndpoint<PetProvidersResponse> =>
  defineQuery({
    operation: 'pets.providers',
    path: '/api/v1/me/pets/providers',
    schema: petProvidersResponseSchema,
    cacheKey: providersKey,
  });

export const providerModels = (
  provider: PetProviderKey['provider'],
  key: string | null,
  model: string,
): CommandEndpoint<PetProviderModels> =>
  defineCommand({
    operation: 'pets.providerModels',
    redirect: 'error',
    method: 'POST',
    path: `/api/v1/me/pets/providers/${provider}/models`,
    schema: petProviderModelsSchema,
    body: { key, model } satisfies components['schemas']['ListPetProviderModelsRequest'],
    invalidates: [],
  });

/** Stores or replaces the owner's key for a provider; the key is never returned. */
export const saveProviderKey = (
  provider: PetProviderKey['provider'],
  key: string,
): CommandEndpoint<PetProviderKey> =>
  defineCommand({
    operation: 'pets.saveProviderKey',
    redirect: 'error',
    method: 'PUT',
    path: `/api/v1/me/pets/providers/${provider}/key`,
    schema: petProviderKeySchema,
    body: { key } satisfies components['schemas']['SavePetProviderKeyRequest'],
    invalidates: [providersKey],
  });

/** Saves the same personal OpenAI key through the legacy call-key route. */
export const saveCallKey = (key: string): CommandEndpoint<PetCallKey> =>
  defineCommand({
    operation: 'pets.saveCallKey',
    redirect: 'error',
    method: 'PUT',
    path: '/api/v1/me/pets/providers/openai-live/key',
    schema: petCallKeySchema,
    body: { key } satisfies components['schemas']['SavePetProviderKeyRequest'],
    invalidates: [providersKey],
  });

interface CallScope {
  workspaceAccess?: boolean;
  rootItemId?: string;
  readOnly?: boolean;
}

export type CallInput =
  | { operation: 'info' }
  | {
      operation: 'reserve';
      requestId: string;
      workspaceId: string;
      petId: string;
      payer: 'personal' | 'instance';
      minutes: number;
    }
  | ({
      operation: 'connect';
      callId: string;
      offer: string;
      timeZone?: string;
      today?: string;
    } & CallScope)
  | ({ operation: 'prompt'; callId: string; toolId: string; content: string } & CallScope)
  | ({ operation: 'claim'; callId: string; toolId: string; claimId: string } & CallScope)
  | ({
      operation: 'status' | 'interrupt';
      callId: string;
      today?: string;
      toolId?: string;
      outcome?: 'confirmed' | 'declined' | 'pending_save' | 'uncertain';
      claimId?: string;
      /** A tool result of up to 32,000 UTF-16 code units. Omit when there is no result to share. */
      toolResult?: string;
    } & CallScope)
  | { operation: 'end' | 'read' | 'forget'; callId: string }
  | { operation: 'save'; callId: string; kind: 'transcript' | 'summary'; content: string }
  | { operation: 'history'; workspaceId: string; petId: string };

export const call = (input: CallInput): CommandEndpoint<PetCall> => {
  if ('claimId' in input) {
    const { claimId } = input;
    if (!isUuid(claimId) || claimId === '00000000-0000-0000-0000-000000000000') {
      throw new TypeError('A call tool claim ID must be a nonempty UUID.');
    }
  }
  if ('toolResult' in input) {
    const { toolResult } = input;
    if (
      typeof toolResult !== 'string' ||
      toolResult.length > 32_000 ||
      toolResult.includes('\u0000')
    ) {
      throw new TypeError(
        'A call tool result must be text with at most 32,000 UTF-16 code units and no NUL characters.',
      );
    }
  }

  return defineCommand({
    operation: 'pets.call',
    method: 'POST',
    path: '/api/v1/me/pets/calls',
    body: input satisfies components['schemas']['PetCallRequest'],
    schema: petCallSchema,
    invalidates: [],
  });
};

export const removeProviderKey = (
  provider: PetProviderKey['provider'] | 'openai-live',
): CommandEndpoint<undefined> =>
  defineCommand({
    operation: 'pets.removeProviderKey',
    method: 'DELETE',
    path: `/api/v1/me/pets/providers/${provider}/key`,
    schema: noContentSchema,
    invalidates: [providersKey],
  });

export interface RuntimeInput {
  readonly operation:
    | 'status'
    | 'models'
    | 'read'
    | 'send'
    | 'interrupt'
    | 'reset'
    | 'tool_claim'
    | 'tool_result'
    | 'tool_approve'
    | 'history'
    | 'read_history'
    | 'delete_history'
    | 'rename'
    | 'resume_history';
  readonly workspaceId?: string;
  readonly petId?: string;
  readonly requestId?: string;
  readonly text?: string;
  readonly itemId?: string;
  /** The explicitly selected saved view when sharing the open item with the assistant. */
  readonly currentViewId?: string;
  /** More items to attach to a send (five in all, with `itemId`); each gets the same checks. */
  readonly itemIds?: readonly string[];
  readonly sharedText?: string;
  /** With a send: the user message this turn replaces. It and everything after it is dropped. */
  readonly replaceFromMessageId?: string;
  readonly model?: string;
  /** With a send: run this one message on the provider's larger model. */
  readonly thinkHarder?: boolean;
  /** With a send: cap workspace tool calls for this turn, from 1 to 20. Defaults to 20. */
  readonly maxToolCalls?: number;
  readonly workspaceAccess?: boolean;
  /** Limits this conversation to one item and its descendants. */
  readonly rootItemId?: string;
  /** A chat message: reads and decides the tools of a pet's turn in that message's thread. */
  readonly messageId?: string;
  /** Offers reading tools only; Core still checks every request. */
  readonly readOnly?: boolean;
  readonly toolId?: string;
  readonly toolResult?: string;
  readonly toolSuccess?: boolean;
  /** With a tool result: a picture the result carries, as a `data:image/...;base64` URL. */
  readonly toolImage?: string;
  /** With a tool result: the result came from an item under a lock (marks the conversation). */
  readonly toolLockedContent?: boolean;
  /** With `tool_approve`: the operation on the approved card, the preview fingerprint the owner saw,
   * the owner's edited flat arguments and note (when they changed the request), and whether
   * "Apply without asking" sent it. */
  readonly approvedOperation?: string;
  readonly fingerprint?: string;
  readonly editedArguments?: string;
  readonly editNote?: string;
  readonly automatic?: boolean;
  /** The archive a `read_history`, `delete_history`, `resume_history` or archived `rename` names. */
  readonly historyId?: string;
  readonly mode?: 'chat' | 'consult';
  /** The owner's own day, `yyyy-MM-dd` in `timeZone`, so the model can resolve relative dates. */
  readonly today?: string;
  /** The owner's IANA time zone. */
  readonly timeZone?: string;
  /** The owner's "read without asking" device setting, sent with `send`: the server may then run
   * this turn's read tools itself. */
  readonly readWithoutAsking?: boolean;
  readonly consentMode?: 'plan';
  /** The workspace's main containers, sent with a conversation's first message only. */
  readonly workspaceMap?: readonly PetWorkspaceMapEntry[];
}

/** One container a conversation's first message describes to the model. */
export interface PetWorkspaceMapEntry {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  /** Left out when the client does not know the container's views. */
  readonly viewKinds?: readonly string[];
}

export const runtime = (input: RuntimeInput): CommandEndpoint<PetConnection> =>
  defineCommand({
    operation: 'pets.runtime',
    method: 'POST',
    path:
      input.rootItemId === undefined ? '/api/v1/me/pets/runtime' : '/api/v1/me/pets/runtime/note',
    schema: petConnectionSchema,
    body: {
      ...input,
      text: input.text ?? '',
      sharedText: input.sharedText ?? '',
      model: input.model ?? '',
      thinkHarder: input.thinkHarder ?? false,
      workspaceAccess: input.workspaceAccess ?? false,
      rootItemId: input.rootItemId ?? null,
      messageId: input.messageId ?? null,
      itemIds: input.itemIds === undefined ? null : [...input.itemIds],
      replaceFromMessageId: input.replaceFromMessageId ?? null,
      readOnly: input.readOnly ?? false,
      toolId: input.toolId ?? '',
      toolResult: input.toolResult ?? '',
      toolSuccess: input.toolSuccess ?? false,
      toolImage: input.toolImage ?? '',
      toolLockedContent: input.toolLockedContent ?? false,
      readWithoutAsking: input.readWithoutAsking ?? false,
      consentMode: input.consentMode ?? '',
      approvedOperation: input.approvedOperation ?? '',
      fingerprint: input.fingerprint ?? '',
      editedArguments: input.editedArguments ?? '',
      editNote: input.editNote ?? '',
      automatic: input.automatic ?? false,
      mode: input.mode ?? '',
      today: input.today ?? '',
      timeZone: input.timeZone ?? '',
      workspaceMap:
        input.workspaceMap?.map((entry) => ({
          ...entry,
          viewKinds: entry.viewKinds === undefined ? null : [...entry.viewKinds],
        })) ?? null,
    } satisfies components['schemas']['PetRuntimeRequest'],
    invalidates: [['me', 'pets', 'connection']],
  });

export interface WatchRuntimeInput {
  readonly workspaceId: string;
  readonly petId: string;
  readonly rootItemId?: string;
  readonly mode?: 'chat' | 'consult';
  /** The caller's last known revision; the server waits for a change past it. */
  readonly after?: number;
}

/**
 * The GET long-poll counterpart to `runtime`: never a write, never rate limited by the
 * writes policy, and never de-duplicated the way a cached query would be, since each call
 * carries a different `after`.
 */
export const watchRuntime = (input: WatchRuntimeInput): QueryEndpoint<PetConnection> =>
  defineQuery({
    operation: 'pets.watchRuntime',
    retain: false,
    // Core waits up to 20 seconds; the ordinary 15-second read budget ends too early.
    timeoutMs: 35_000,
    path:
      input.rootItemId === undefined
        ? '/api/v1/me/pets/runtime/watch'
        : '/api/v1/me/pets/runtime/note/watch',
    schema: petConnectionSchema,
    query: {
      workspaceId: input.workspaceId,
      petId: input.petId,
      ...(input.rootItemId ? { rootItemId: input.rootItemId } : {}),
      ...(input.mode ? { mode: input.mode } : {}),
      after: input.after ?? 0,
    },
  });

/**
 * The POST that opens a conversation's event stream, for `NixClient.stream`. Events are
 * `snapshot` (a whole connection response), `delta` (text appended to one message, valid only
 * when the client's revision equals `base`) and `end`; a 501 means Core or its companion cannot
 * stream and the caller falls back to `watchRuntime`.
 */
export const streamRuntimeRequest = (
  input: Omit<WatchRuntimeInput, 'after'>,
): { readonly path: string; readonly body: components['schemas']['PetStreamRequest'] } => ({
  path:
    input.rootItemId === undefined
      ? '/api/v1/me/pets/runtime/stream'
      : '/api/v1/me/pets/runtime/note/stream',
  body: {
    workspaceId: input.workspaceId,
    petId: input.petId,
    ...(input.rootItemId ? { rootItemId: input.rootItemId } : {}),
    mode: input.mode ?? '',
  },
});
