import { describe, expect, it } from 'vitest';

import { createInMemoryTokenStore } from '../auth.js';
import { createNixClient } from '../client.js';
import { TEST_BASE_URL } from '../testing/server.js';
import { petUsageResponseSchema } from '../schemas/pets.js';
import {
  call,
  type CallInput,
  providerModels,
  providers,
  removeProviderKey,
  runtime,
  saveCallKey,
  saveProviderKey,
  saveSettings,
  streamRuntimeRequest,
  usage,
  watchRuntime,
} from './pets.js';

const WORKSPACE_ID = 'a1000000-0000-4000-8000-000000000001';
const PET_ID = 'a2000000-0000-4000-8000-000000000002';
const ROOT_ITEM_ID = 'a3000000-0000-4000-8000-000000000003';
const CALL_ID = 'a4000000-0000-4000-8000-000000000004';
const CLAIM_ID = 'a5000000-0000-4000-8000-000000000005';

describe('the pets resource', () => {
  it('refuses redirects for model previews and key saves, including the call alias', async () => {
    const redirects: RequestRedirect[] = [];
    const client = createNixClient({
      baseUrl: TEST_BASE_URL,
      tokens: createInMemoryTokenStore({
        initialAccessToken: 'test-session',
        refresh: () => Promise.resolve(null),
      }),
      fetch: (url, init) => {
        const request = new Request(url, init);
        redirects.push(request.redirect);
        const provider = request.url.includes('/openai-live/') ? 'openai-live' : 'openai';
        return Promise.resolve(
          Response.json(
            request.url.endsWith('/models')
              ? { models: [] }
              : { provider, keyHint: 'test', savedAt: '2026-12-30T00:00:00Z' },
          ),
        );
      },
    });
    await client.execute(providerModels('openai', 'fixture-only', 'selected-chat-model'));
    await client.execute(saveProviderKey('openai', 'fixture-only'));
    await client.execute(saveCallKey('fixture-only'));
    expect(redirects).toEqual(['error', 'error', 'error']);
  });

  it('lists provider models with the key only in the body and no settings writes', () => {
    const request = providerModels('openrouter', 'test-only', 'lab/chat');
    expect(request).toMatchObject({
      method: 'POST',
      path: '/api/v1/me/pets/providers/openrouter/models',
      body: { key: 'test-only', model: 'lab/chat' },
      invalidates: [],
    });
    expect(providerModels('anthropic', null, '').body).toEqual({ key: null, model: '' });
    expect(providerModels('openai', null, 'selected-chat-model')).toMatchObject({
      path: '/api/v1/me/pets/providers/openai/models',
      body: { key: null, model: 'selected-chat-model' },
      invalidates: [],
    });
    expect(
      request.schema.parse({ models: [{ id: 'lab/chat', name: 'Lab', default: true }] }).models[0]
        ?.supportsTools,
    ).toBe(true);
    expect(request.schema.safeParse({ models: [{ name: 'incomplete' }] }).success).toBe(false);
  });

  it.each(['personal', 'instance'] as const)(
    'reserves calls with the selected %s payer',
    (payer) => {
      const input = {
        operation: 'reserve',
        requestId: ROOT_ITEM_ID,
        workspaceId: WORKSPACE_ID,
        petId: PET_ID,
        payer,
        minutes: 10,
      } as const;
      expect(call(input)).toMatchObject({
        kind: 'command',
        method: 'POST',
        path: '/api/v1/me/pets/calls',
        body: input,
        invalidates: [],
      });
    },
  );

  it('carries explicit workspace scope on call connections and tool claims', () => {
    const scope = { workspaceAccess: true, rootItemId: ROOT_ITEM_ID, readOnly: true };
    const connect: CallInput = { operation: 'connect', callId: CALL_ID, offer: 'sdp', ...scope };
    const claim: CallInput = {
      operation: 'claim',
      callId: CALL_ID,
      toolId: 'call-tool',
      claimId: CLAIM_ID,
      ...scope,
    };
    for (const input of [connect, claim]) {
      expect(call(input)).toMatchObject({
        kind: 'command',
        method: 'POST',
        path: '/api/v1/me/pets/calls',
        body: input,
        invalidates: [],
      });
    }
    expect(() => call({ ...claim, claimId: '00000000-0000-0000-0000-000000000000' })).toThrow(
      'A call tool claim ID must be a nonempty UUID.',
    );
  });

  it.each(['status', 'interrupt'] as const)(
    'sends a scoped result for a claimed call tool on %s',
    (operation) => {
      const input = {
        operation,
        callId: CALL_ID,
        toolId: 'call-tool',
        claimId: CLAIM_ID,
        outcome: 'confirmed',
        toolResult: 'a'.repeat(32_000),
        workspaceAccess: true,
        rootItemId: ROOT_ITEM_ID,
        readOnly: false,
      } as const;
      expect(call(input).body).toEqual(input);
      expect(call({ operation, callId: CALL_ID }).body).toEqual({ operation, callId: CALL_ID });
      for (const toolResult of ['a'.repeat(32_001), 'invalid\u0000text']) {
        expect(() => call({ ...input, toolResult })).toThrow('A call tool result must be text');
      }
    },
  );

  it.each(['openai', 'openai-live'] as const)(
    'saves and removes the shared key via %s and invalidates the provider list',
    (provider) => {
      const key = 'test-only-openai-key';
      const path = `/api/v1/me/pets/providers/${provider}/key`;
      const invalidates = [providers().cacheKey];
      const save = provider === 'openai' ? saveProviderKey(provider, key) : saveCallKey(key);
      expect(save).toMatchObject({
        kind: 'command',
        method: 'PUT',
        path,
        body: { key },
        invalidates,
      });
      expect(removeProviderKey(provider)).toMatchObject({
        kind: 'command',
        method: 'DELETE',
        path,
        invalidates,
      });
      const metadata = { provider, keyHint: 'key', savedAt: '2026-12-28T10:00:00Z' };
      expect(save.schema.parse({ ...metadata, key })).toEqual(metadata);
    },
  );

  it('saves the selected OpenAI chat model with a pet profile', () => {
    const profile = {
      id: PET_ID,
      name: 'Owl',
      appearance: 'owl',
      instructions: '',
      applyWithoutAsking: false,
      provider: 'openai',
      model: 'selected-chat-model',
    } as const;
    expect(
      saveSettings(1, {
        enabled: true,
        activePetId: PET_ID,
        profiles: [profile],
        inlineWriting: false,
      }).body,
    ).toMatchObject({ settings: { profiles: [profile] } });
  });

  it('opens the conversation stream on the chat or the note path', () => {
    expect(
      streamRuntimeRequest({ workspaceId: WORKSPACE_ID, petId: PET_ID, mode: 'chat' }),
    ).toEqual({
      path: '/api/v1/me/pets/runtime/stream',
      body: { workspaceId: WORKSPACE_ID, petId: PET_ID, mode: 'chat' },
    });
    expect(
      streamRuntimeRequest({ workspaceId: WORKSPACE_ID, petId: PET_ID, rootItemId: ROOT_ITEM_ID }),
    ).toEqual({
      path: '/api/v1/me/pets/runtime/note/stream',
      body: { workspaceId: WORKSPACE_ID, petId: PET_ID, rootItemId: ROOT_ITEM_ID, mode: '' },
    });
  });

  it('keeps the note conversation scope on runtime and watch requests', () => {
    expect(
      runtime({
        operation: 'send',
        workspaceId: WORKSPACE_ID,
        petId: PET_ID,
        rootItemId: ROOT_ITEM_ID,
        readOnly: true,
      }),
    ).toMatchObject({
      path: '/api/v1/me/pets/runtime/note',
      body: { rootItemId: ROOT_ITEM_ID, readOnly: true },
    });
    expect(runtime({ operation: 'read' }).body).toMatchObject({
      rootItemId: null,
      readOnly: false,
    });
    expect(
      watchRuntime({ workspaceId: WORKSPACE_ID, petId: PET_ID, rootItemId: ROOT_ITEM_ID }),
    ).toMatchObject({
      path: '/api/v1/me/pets/runtime/note/watch',
      query: { rootItemId: ROOT_ITEM_ID },
    });
    expect(watchRuntime({ workspaceId: WORKSPACE_ID, petId: PET_ID }).query).not.toHaveProperty(
      'rootItemId',
    );
  });

  it('runtime carries the attached items and the turn a send replaces, null when unused', () => {
    const replaced = '99999999-9999-4999-8999-999999999999';
    expect(
      runtime({
        operation: 'send',
        itemIds: [ROOT_ITEM_ID, PET_ID],
        replaceFromMessageId: replaced,
      }).body,
    ).toMatchObject({ itemIds: [ROOT_ITEM_ID, PET_ID], replaceFromMessageId: replaced });
    expect(runtime({ operation: 'send' }).body).toMatchObject({
      itemIds: null,
      replaceFromMessageId: null,
    });
  });

  it('runtime is a POST whose body never carries after; only watchRuntime reads it', () => {
    const built = runtime({ operation: 'read', workspaceId: WORKSPACE_ID, petId: PET_ID });
    expect(built).toMatchObject({
      kind: 'command',
      method: 'POST',
      path: '/api/v1/me/pets/runtime',
      body: { operation: 'read', workspaceId: WORKSPACE_ID, petId: PET_ID },
    });
    expect(built.body).not.toHaveProperty('after');
  });

  it('sends a selected view id only when the caller supplied one', () => {
    const input = {
      operation: 'send' as const,
      workspaceId: WORKSPACE_ID,
      petId: PET_ID,
      itemId: ROOT_ITEM_ID,
      workspaceAccess: true,
    };
    expect(runtime({ ...input, currentViewId: 'work' }).body).toMatchObject({
      itemId: ROOT_ITEM_ID,
      currentViewId: 'work',
    });
    expect(runtime(input).body).not.toHaveProperty('currentViewId');
  });

  it('runtime sends the owner date, zone and workspace map, defaulting each to empty', () => {
    const sent = runtime({
      operation: 'send',
      workspaceId: WORKSPACE_ID,
      petId: PET_ID,
      today: '2026-10-09',
      timeZone: 'Europe/London',
      workspaceMap: [
        { id: WORKSPACE_ID, title: 'Tasks', type: 'note', viewKinds: ['board'] },
        { id: PET_ID, title: 'Log', type: 'note' },
      ],
    });
    expect(sent.body).toMatchObject({
      today: '2026-10-09',
      timeZone: 'Europe/London',
      workspaceMap: [
        { id: WORKSPACE_ID, title: 'Tasks', type: 'note', viewKinds: ['board'] },
        { id: PET_ID, title: 'Log', type: 'note', viewKinds: null },
      ],
    });
    expect(runtime({ operation: 'read' }).body).toMatchObject({
      today: '',
      timeZone: '',
      workspaceMap: null,
    });
  });

  it('carries the locked-content mark both ways, defaulting to unmarked', async () => {
    const { petConnectionSchema } = await import('../schemas/pets.js');
    expect(runtime({ operation: 'tool_result', toolLockedContent: true }).body).toMatchObject({
      toolLockedContent: true,
    });
    expect(runtime({ operation: 'read' }).body).toMatchObject({ toolLockedContent: false });
    const base = { provider: 'anthropic', status: 'connected', reason: '', canConnect: false };
    expect(petConnectionSchema.parse(base).lockedRead).toBe(false);
    expect(petConnectionSchema.parse({ ...base, lockedRead: true }).lockedRead).toBe(true);
  });

  it('a message parses without any actions member', async () => {
    const { petMessageSchema } = await import('../schemas/pets.js');
    expect(petMessageSchema.parse({ id: 'm', role: 'assistant', text: 'Hi', actions: [] })).toEqual(
      {
        id: 'm',
        role: 'assistant',
        text: 'Hi',
      },
    );
  });

  it('watchRuntime is a GET carrying workspaceId, petId and after as query parameters', () => {
    expect(
      watchRuntime({ workspaceId: WORKSPACE_ID, petId: PET_ID, mode: 'chat', after: 42 }),
    ).toMatchObject({
      kind: 'query',
      operation: 'pets.watchRuntime',
      timeoutMs: 35_000,
      path: '/api/v1/me/pets/runtime/watch',
      query: { workspaceId: WORKSPACE_ID, petId: PET_ID, mode: 'chat', after: 42 },
    });
  });

  it('watchRuntime defaults after to 0 and omits mode when not given', () => {
    expect(watchRuntime({ workspaceId: WORKSPACE_ID, petId: PET_ID })).toMatchObject({
      query: { workspaceId: WORKSPACE_ID, petId: PET_ID, after: 0 },
    });
    expect(watchRuntime({ workspaceId: WORKSPACE_ID, petId: PET_ID }).query).not.toHaveProperty(
      'mode',
    );
  });

  it('reads usage for the current month or a named one', () => {
    expect(usage()).toMatchObject({ path: '/api/v1/me/pets/usage', query: undefined });
    expect(usage('2026-10').query).toEqual({ month: '2026-10' });
    const group = {
      key: 'app',
      turns: 1,
      inputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 3,
      costUsd: 0.5,
    };
    expect(
      petUsageResponseSchema.parse({
        budget: {
          limitUsd: null,
          spentUsd: 0.5,
          remainingUsd: null,
          month: '2026-11',
          timeZone: 'Etc/UTC',
        },
        total: group,
        days: [group],
        byPet: [group],
        byModel: [group],
        bySource: [group],
      }).budget.limitUsd,
    ).toBeNull();
  });

  it('sends the monthly limit, or none, when settings are saved', () => {
    const base = { enabled: false, activePetId: null, profiles: [], inlineWriting: false };
    expect(saveSettings(1, base).body).toMatchObject({ settings: { monthlyBudgetUsd: null } });
    expect(saveSettings(1, { ...base, monthlyBudgetUsd: 20 }).body).toMatchObject({
      settings: { monthlyBudgetUsd: 20 },
    });
  });
});
