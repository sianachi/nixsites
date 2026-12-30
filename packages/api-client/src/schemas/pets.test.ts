import { describe, expect, it } from 'vitest';
import {
  petCallSchema,
  petConnectionSchema,
  petProviderSchema,
  petProvidersResponseSchema,
  petSettingsSchema,
} from './pets.js';

const pet = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Owl',
  appearance: 'owl',
  instructions: '',
};
const settings = {
  enabled: false,
  activePetId: pet.id,
  profiles: [pet],
};

describe('pet boundary schemas', () => {
  it('accepts snapshots from workers with the original long reasoning id and preserves the id for deltas', () => {
    const id = `${pet.id}:draft:reasoning:${'a'.repeat(32)}`;
    const snapshot = (messageId: string) => ({
      provider: 'anthropic',
      status: 'connected',
      reason: '',
      canConnect: false,
      state: 'thinking',
      messages: [{ id: messageId, role: 'assistant', text: 'Checking.' }],
    });
    expect(petConnectionSchema.parse(snapshot(id)).messages?.[0]?.id).toBe(id);
    expect(petConnectionSchema.safeParse(snapshot('x'.repeat(81))).success).toBe(false);
    expect(petConnectionSchema.safeParse(snapshot(id + 'a')).success).toBe(false);
  });
  it.each([null, '44444444-4444-4444-8444-444444444444'])(
    'retains the stored turn scope for a planned batch rooted at %s',
    (rootItemId) => {
      const scope = { rootItemId, readOnly: false };
      const parsed = petConnectionSchema.parse({
        provider: 'anthropic',
        status: 'connected',
        reason: '',
        canConnect: false,
        plannedBatch: {
          turnId: '55555555-5555-4555-8555-555555555555',
          conversationId: 'stored-conversation',
          toolIds: ['stored-tool'],
          ready: true,
          scope,
          requiresReadDecision: true,
        },
      });
      expect(parsed.plannedBatch).toMatchObject({ scope, requiresReadDecision: true });
    },
  );
  it('reads legacy settings while dropping retired fields', () => {
    expect(
      petSettingsSchema.parse({
        ...settings,
        motion: 'full',
        profiles: [{ ...pet, personality: 'playful', responseLength: 'detailed' }],
      }),
    ).toEqual({
      ...settings,
      profiles: [{ ...pet, applyWithoutAsking: false, provider: 'anthropic', model: '' }],
      inlineWriting: false,
    });
  });
  it.each([
    'fox',
    'cat',
    'octopus',
    'axolotl',
    'moth',
    'pangolin',
    'phoenix-chick',
    'mushroom-sprite',
    'origami-crane',
    'jumping-spider',
    'lantern-spirit',
    'hermit-crab',
    'kirin-fawn',
    'gecko',
    'pocket-whale',
    'crystal-golem',
    'fruit-bat',
    'dust-bunny',
    'blob-01-00ffae',
    'human-19',
  ])('accepts the %s appearance', (appearance) => {
    expect(
      petSettingsSchema.parse({
        ...settings,
        profiles: [{ ...pet, appearance, name: 'Companion' }],
      }).profiles[0]?.appearance,
    ).toBe(appearance);
  });
  it.each([
    ['eye-of-ra', 'Eye of Ra'],
    ['eye-of-ra', 'Pip'],
    ['demiurge', 'Demiurge'],
    ['demiurge', 'Pip'],
  ])('maps the retired design %s to Owl and preserves the companion named %s', (retired, name) => {
    const profile = { ...pet, name, appearance: retired, instructions: 'Keep my notes concise.' };
    const parsed = petSettingsSchema.parse({ ...settings, profiles: [profile] });
    expect(parsed.activePetId).toBe(pet.id);
    expect(parsed.profiles[0]).toMatchObject({
      ...profile,
      appearance: 'owl',
      name: name === 'Pip' ? 'Pip' : 'Owl',
    });
    expect(profile.appearance).toBe(retired);
  });
  it('rejects duplicate identities, unknown designs, and dangling active pets', () => {
    expect(petSettingsSchema.safeParse({ ...settings, profiles: [pet, pet] }).success).toBe(false);
    const many = (count: number) =>
      Array.from({ length: count }, () => ({ ...pet, id: crypto.randomUUID() }));
    expect(petSettingsSchema.safeParse({ ...settings, profiles: many(6) }).success).toBe(false);
    expect(
      petSettingsSchema.safeParse({ ...settings, activePetId: pet.id, profiles: [pet, ...many(4)] })
        .success,
    ).toBe(true);
    expect(
      petSettingsSchema.safeParse({ ...settings, profiles: [{ ...pet, appearance: 'unknown' }] })
        .success,
    ).toBe(false);
    expect(petSettingsSchema.safeParse({ ...settings, profiles: [] }).success).toBe(false);
    expect(
      petSettingsSchema.safeParse({ ...settings, activePetId: null, enabled: true }).success,
    ).toBe(false);
  });
  it('reads personal and instance call access independently', () => {
    expect(petCallSchema.parse({ state: 'ready', keyHint: 'abcd' })).toEqual({
      state: 'ready',
      keyHint: 'abcd',
      instanceAvailable: false,
    });
    expect(petCallSchema.parse({ state: 'ready', keyHint: null, instanceAvailable: true })).toEqual(
      { state: 'ready', keyHint: null, instanceAvailable: true },
    );
    expect(petCallSchema.safeParse({ state: 'ready', keyHint: 'beyond-hint' }).success).toBe(false);
  });

  it('reads call tool claims and bounds tool arguments', () => {
    const claim = {
      state: 'active',
      callId: pet.id,
      toolId: 'call-tool',
      arguments: 'a'.repeat(65_536),
      claimed: true,
    };
    expect(petCallSchema.parse(claim)).toMatchObject(claim);
    expect(petCallSchema.parse({ state: 'active', callId: pet.id }).claimed).toBeUndefined();
    expect(petCallSchema.safeParse({ ...claim, arguments: 'a'.repeat(65_537) }).success).toBe(
      false,
    );
    expect(petCallSchema.safeParse({ ...claim, claimed: 'true' }).success).toBe(false);
  });

  it('accepts OpenAI chat settings and worker connections', () => {
    const profile = { ...pet, provider: 'openai', model: 'selected-chat-model' };
    expect(petSettingsSchema.parse({ ...settings, profiles: [profile] }).profiles[0]).toMatchObject(
      profile,
    );
    expect(
      petConnectionSchema.parse({
        provider: 'openai',
        status: 'connected',
        reason: '',
        canConnect: false,
      }).provider,
    ).toBe('openai');
    expect(petProviderSchema.safeParse('openai-live').success).toBe(false);
  });

  it('lists shared OpenAI credentials under the canonical name', () => {
    const key = { provider: 'openai', keyHint: 'abcd', savedAt: '2026-12-28T10:00:00Z' };
    expect(petProvidersResponseSchema.parse({ keys: [{ ...key, key: 'test-only' }] })).toEqual({
      keys: [key],
    });
    expect(
      petProvidersResponseSchema.safeParse({ keys: [{ ...key, provider: 'openai-live' }] }).success,
    ).toBe(false);
  });

  it('accepts connected accounts and rejects the retired providers', () => {
    expect(
      petConnectionSchema.safeParse({
        provider: 'anthropic',
        status: 'connected',
        reason: '',
        canConnect: false,
      }).success,
    ).toBe(true);
    expect(
      petConnectionSchema.parse({
        provider: 'anthropic',
        status: 'connected',
        reason: '',
        canConnect: false,
      }).revision,
    ).toBe(0);
    expect(
      petConnectionSchema.parse({
        provider: 'anthropic',
        status: 'connected',
        reason: '',
        canConnect: false,
        revision: 42,
      }).revision,
    ).toBe(42);
    expect(
      petConnectionSchema.safeParse({
        provider: 'chatgpt',
        status: 'connected',
        reason: '',
        canConnect: false,
      }).success,
    ).toBe(false);
  });
});
