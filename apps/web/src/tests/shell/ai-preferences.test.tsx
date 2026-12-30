import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  pets,
  petProviderSchema,
  petSettingsSchema,
  type PetProviderKey,
  type PetSettingsResponse,
} from '@nix/api-client';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubCoreApi, STUB_AI_ON, STUB_WORKSPACE_ID } from '@nix/web-foundation/testing/api-stub';
import { WIDE_ENOUGH_FOR_NON_PHONE_LAYOUT } from '@nix/web-foundation/layout/regions';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { App } from '../../app';

const route = '/w/' + STUB_WORKSPACE_ID;
const seen = 'nix.layout.test-subject.preferences-seen';
const testKey = 'test-provider-input-only';
const savedKey = {
  provider: 'anthropic',
  keyHint: 'only',
  savedAt: '2026-01-01T00:00:00Z',
} as const;
const blank = {
  revision: 0,
  settings: petSettingsSchema.parse({ enabled: false, activePetId: null, profiles: [] }),
};

function mount({
  initial = blank,
  keys = [],
  first = false,
  conflict = false,
  refuseKey = false,
  refuseLookup = false,
}: {
  readonly initial?: PetSettingsResponse;
  readonly keys?: PetProviderKey[];
  readonly first?: boolean;
  readonly conflict?: boolean;
  readonly refuseKey?: boolean;
  readonly refuseLookup?: boolean;
} = {}) {
  let saved = initial;
  stubCoreApi({ petSettings: saved, uiSettings: { 'shell.preferencesSeen': !first } });
  const coreFetch = fetch;
  const writes: string[] = [];
  const otherWrites: string[] = [];
  const lookups: { path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(requestUrl(input), 'http://nix.test').pathname;
    if (
      path.startsWith('/api/v1/me/pets/providers/') &&
      path.endsWith('/models') &&
      init?.method === 'POST'
    ) {
      if (typeof init.body !== 'string') throw new Error('Expected a JSON model request.');
      lookups.push({ path, body: JSON.parse(init.body) as unknown });
      if (refuseLookup) {
        refuseLookup = false;
        return Promise.resolve(Response.json({ detail: 'Check provider' }, { status: 422 }));
      }
      if (path.includes('/openai/')) {
        return Promise.resolve(
          Response.json({
            models: [
              { id: 'gpt-6-luna', name: 'GPT-6 Luna', default: true, supportsTools: true },
              { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', default: false, supportsTools: true },
            ],
          }),
        );
      }
      const open = path.includes('/openrouter/');
      return Promise.resolve(
        Response.json({
          models: [
            { id: open ? 'lab/fast' : 'fast', name: 'Fast', default: true, supportsTools: true },
            {
              id: open ? 'lab/strong' : 'strong',
              name: 'Strong',
              default: false,
              supportsTools: true,
            },
            { id: 'no-tools', name: 'Text only', default: false, supportsTools: false },
          ],
        }),
      );
    }
    if (path === pets.providers().path) return Promise.resolve(Response.json({ keys }));
    if (path.startsWith('/api/v1/me/pets/providers/') && init?.method === 'PUT') {
      writes.push(path);
      if (refuseKey) {
        refuseKey = false;
        return Promise.resolve(Response.json({ detail: 'Check key' }, { status: 422 }));
      }
      const added: PetProviderKey = {
        ...savedKey,
        provider: petProviderSchema.unwrap().parse(path.split('/').at(-2)),
      };
      keys.push(added);
      return Promise.resolve(Response.json(added));
    }
    if (typeof init?.body === 'string') otherWrites.push(init.body);
    if (path === pets.settings().path) {
      if (init?.method === 'PUT') {
        writes.push(path);
        if (conflict)
          return Promise.resolve(Response.json({ detail: 'Changed elsewhere' }, { status: 409 }));
        if (typeof init.body !== 'string') throw new Error('Expected a JSON settings request.');
        const body = JSON.parse(init.body) as {
          expectedRevision: number;
          settings: unknown;
        };
        if (body.expectedRevision !== saved.revision)
          return Promise.resolve(Response.json({}, { status: 409 }));
        saved = { revision: saved.revision + 1, settings: petSettingsSchema.parse(body.settings) };
      }
      return Promise.resolve(Response.json(saved));
    }
    return coreFetch(input, init);
  });
  renderAt(<App />, route);
  return {
    writes,
    otherWrites,
    lookups,
    saved: () => saved.settings,
    changeElsewhere() {
      saved = {
        revision: saved.revision + 1,
        settings: { ...saved.settings, monthlyBudgetUsd: 35 },
      };
    },
  };
}

type User = ReturnType<typeof userEvent.setup>;
async function openAI(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Test Person' }));
  await user.click(screen.getByText('Preferences', { exact: true }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Preferences' }));
  await user.click(dialog.getByRole('button', { name: 'AI' }));
  await dialog.findByRole('checkbox', { name: 'Use AI in my workspaces' });
  return dialog;
}

beforeEach(() => {
  signedIn();
  stubViewport(679);
  localStorage.removeItem('nix.layout.test-subject');
  localStorage.removeItem(seen);
});
afterEach(() => {
  localStorage.removeItem('nix.layout.test-subject');
  localStorage.removeItem(seen);
});

describe('optional AI preferences', () => {
  it('keeps the large preview still while the picker and pause control are unavailable', async () => {
    stubViewport(true);
    const viewport = globalThis.matchMedia;
    const motion = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', (query: string) =>
      query.includes('prefers-reduced-motion') ? motion : viewport(query),
    );
    const user = userEvent.setup();
    const profile = { ...STUB_AI_ON.settings.profiles[0], appearance: 'human-01' };
    const settings = petSettingsSchema.parse({
      ...STUB_AI_ON.settings,
      enabled: false,
      profiles: [profile],
    });
    mount({ initial: { revision: 1, settings } });
    const dialog = await openAI(user);
    const enabled = dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' });
    const sheet = () =>
      dialog.getByLabelText('Jules companion').querySelector('image[href$="-atlas.webp"]');
    expect(sheet()).toBeNull();
    await user.click(enabled);
    expect(sheet()).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Pause companion previews' }));
    expect(sheet()).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Play companion previews' }));
    expect(sheet()).toBeInTheDocument();
    await user.click(enabled);
    expect(sheet()).toBeNull();
  });

  it('uses the only saved connection for a first companion without rewriting its key', async () => {
    const user = userEvent.setup();
    const account = mount({ keys: [{ ...savedKey, provider: 'openai' }] });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await dialog.findByText(/saved OpenAI key ending only/);
    expect(dialog.getByRole('radio', { name: 'OpenAI' })).toBeChecked();
    expect(dialog.queryByLabelText(/API key/)).toBeNull();
    await dialog.findByRole('option', { name: 'Default (GPT-6 Luna)' });
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.saved().profiles).toMatchObject([{ provider: 'openai', model: '' }]);
    expect(account.writes).toEqual(['/api/v1/me/pets/settings']);
  });

  it('previews companions on hover without replacing the selected companion or its colour', async () => {
    const user = userEvent.setup();
    const account = mount({ keys: [savedKey] });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await dialog.findByText(/saved Claude key ending only/);
    const picker = within(dialog.getByRole('group', { name: 'Choose a companion' }));
    await user.click(picker.getByRole('button', { name: /Show all .* companions/ }));
    await user.hover(picker.getByRole('radio', { name: 'Fox' }));
    expect(picker.getByRole('radio', { name: 'Owl' })).toBeChecked();

    await user.click(picker.getByRole('button', { name: 'Blobs' }));
    await user.click(picker.getByRole('radio', { name: 'Dew' }));
    const hex = '0123ab';
    fireEvent.change(picker.getByLabelText('Blob colour'), { target: { value: '#' + hex } });
    await user.hover(picker.getByRole('radio', { name: 'Mochi' }));
    expect(picker.getByRole('radio', { name: 'Dew' })).toBeChecked();
    await user.click(picker.getByRole('button', { name: 'Humans' }));
    await user.hover(picker.getByRole('radio', { name: 'Jules' }));
    expect(picker.getByRole('radio', { name: 'Jules' })).not.toBeChecked();
    expect(account.writes).toEqual([]);

    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.saved().profiles).toMatchObject([{ name: 'Dew', appearance: 'blob-01-' + hex }]);
  });

  it('asks once when a new companion has several connections and no selection', async () => {
    const user = userEvent.setup();
    const account = mount({ keys: [savedKey, { ...savedKey, provider: 'openai' }] });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    const providers = within(dialog.getByRole('group', { name: 'Choose a provider' }));
    expect(providers.queryByRole('radio', { checked: true })).toBeNull();
    expect(dialog.queryByLabelText(/API key/)).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Show all 57 companions' }));
    await user.click(dialog.getByRole('radio', { name: 'Dust Bunny' }));
    await user.click(dialog.getByRole('button', { name: 'Show fewer companions' }));
    expect(dialog.getByRole('radio', { name: 'Dust Bunny' })).toBeChecked();
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/Choose a provider/);
    expect(providers.getByRole('radio', { name: 'Claude' })).toHaveFocus();
    expect(account.writes).toEqual([]);
    await user.click(providers.getByRole('radio', { name: 'Claude' }));
    await dialog.findByText(/saved Claude key ending only/);
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.saved().profiles[0]).toMatchObject({
      appearance: 'dust-bunny',
      name: 'Dust Bunny',
      provider: 'anthropic',
    });
    expect(account.writes).toEqual(['/api/v1/me/pets/settings']);
  });

  it('adds one personal OpenAI connection, uses the default chat model and reuses the saved key', async () => {
    const user = userEvent.setup();
    const account = mount();
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'OpenAI' }));
    const key = await dialog.findByLabelText('OpenAI API key');
    expect(dialog.getAllByLabelText(/API key/)).toHaveLength(1);
    expect(key).toHaveAccessibleDescription(/OpenAI chat and personal voice calls/);
    expect(dialog.getByText(/Think harder uses GPT-6.2 Sol/)).toBeVisible();
    await user.type(key, testKey);
    await user.click(dialog.getByRole('button', { name: 'Load models' }));
    await dialog.findByRole('option', { name: 'Default (GPT-6 Luna)' });
    expect(dialog.getByRole('combobox', { name: 'Chat model' })).toHaveValue('');
    expect(account.lookups).toEqual([
      { path: '/api/v1/me/pets/providers/openai/models', body: { key: testKey, model: '' } },
    ]);
    expect(account.writes).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved. Undo keeps the API key.');
    expect(account.writes).toEqual([
      '/api/v1/me/pets/providers/openai/key',
      '/api/v1/me/pets/settings',
    ]);
    expect(account.saved().profiles).toMatchObject([{ provider: 'openai', model: '' }]);
    expect(account.otherWrites.join('')).not.toContain(testKey);

    const reopened = await openAI(user);
    expect(
      await reopened.findByText(/saved OpenAI key ending only for chat and personal voice calls/),
    ).toBeVisible();
    expect(reopened.queryByLabelText('OpenAI API key')).toBeNull();
  });

  it('lets someone choose a new companion and a provider on first visit and only saves on Finish', async () => {
    const user = userEvent.setup();
    const account = mount({ first: true });
    await user.click(await screen.findByRole('button', { name: 'Customize Nix' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Make Nix yours' }));
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    await user.click(dialog.getByRole('button', { name: 'Set up AI' }));
    const enable = await dialog.findByRole('checkbox', { name: 'Use AI in my workspaces' });
    expect(enable).not.toBeChecked();
    await user.click(enable);
    await user.click(dialog.getByRole('radio', { name: 'Fox' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    await user.type(await dialog.findByLabelText('Claude API key'), 'unsubmitted');
    await user.click(dialog.getByRole('radio', { name: 'OpenRouter' }));
    const key = await dialog.findByLabelText('OpenRouter API key');
    expect(key).toHaveValue('');
    expect(key).toHaveAttribute('type', 'password');
    await user.type(key, testKey);
    expect(account.lookups).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Load models' }));
    await dialog.findByRole('option', { name: 'Strong' });
    expect(dialog.queryByRole('option', { name: 'Text only' })).toBeNull();
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Chat model' }), 'lab/strong');
    expect(account.lookups).toEqual([
      { path: '/api/v1/me/pets/providers/openrouter/models', body: { key: testKey, model: '' } },
    ]);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI while writing notes' }));
    await user.click(dialog.getByRole('button', { name: 'Back' }));
    await user.click(dialog.getByRole('button', { name: 'Set up AI' }));
    expect(dialog.getByRole('radio', { name: 'Fox' })).toBeChecked();
    expect(account.writes).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Finish setup' }));
    await screen.findByText('AI settings saved. Undo keeps the API key.');
    expect(account.writes).toEqual([
      '/api/v1/me/pets/providers/openrouter/key',
      '/api/v1/me/pets/settings',
    ]);
    expect(account.saved()).toMatchObject({
      enabled: true,
      inlineWriting: true,
      profiles: [
        { name: 'Fox', provider: 'openrouter', model: 'lab/strong', applyWithoutAsking: false },
      ],
    });
    expect(account.saved().activePetId).toBe(account.saved().profiles[0]?.id);
    expect(account.otherWrites.join('')).not.toContain(testKey);
    expect(JSON.stringify(localStorage)).not.toContain(testKey);
    await user.click(screen.getByText('Undo', { exact: true }));
    await waitFor(() => {
      expect(account.saved().enabled).toBe(false);
    });
    expect(account.writes).toEqual([
      '/api/v1/me/pets/providers/openrouter/key',
      '/api/v1/me/pets/settings',
      '/api/v1/me/pets/settings',
    ]);
  });

  it('retries a failed lookup and drops the selection when the key or provider changes', async () => {
    const user = userEvent.setup();
    const account = mount({ refuseLookup: true });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    const key = await dialog.findByLabelText('Claude API key');
    await user.type(key, testKey);
    await user.click(dialog.getByRole('button', { name: 'Load models' }));
    const retry = await dialog.findByRole('button', { name: 'Retry model list' });
    const apply = dialog.getByRole('button', { name: 'Apply preferences' });
    expect(apply).toBeDisabled();
    expect(account.writes).toEqual([]);
    await user.click(retry);
    await dialog.findByRole('option', { name: 'Strong' });
    expect(apply).toBeEnabled();
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Chat model' }), 'strong');
    await user.type(key, 'x');
    expect(dialog.queryByRole('combobox', { name: 'Chat model' })).toBeNull();
    expect(account.lookups).toHaveLength(2);
    await user.click(dialog.getByRole('button', { name: 'Load models' }));
    await dialog.findByRole('option', { name: 'Strong' });
    expect(dialog.getByRole('combobox', { name: 'Chat model' })).toHaveValue('');
    await user.click(dialog.getByRole('radio', { name: 'OpenRouter' }));
    expect(dialog.queryByRole('combobox', { name: 'Chat model' })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(account.writes).toEqual([]);
  });

  it('loads saved-key models and persists only the selected model', async () => {
    const user = userEvent.setup();
    const initial = { revision: 3, settings: petSettingsSchema.parse(STUB_AI_ON.settings) };
    const account = mount({ initial, keys: [savedKey] });
    const dialog = await openAI(user);
    await dialog.findByRole('option', { name: 'Strong' });
    expect(account.lookups).toEqual([
      { path: '/api/v1/me/pets/providers/anthropic/models', body: { key: null, model: '' } },
    ]);
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Chat model' }), 'strong');
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.saved().profiles).toEqual([
      { ...initial.settings.profiles[0], model: 'strong' },
    ]);
    expect(account.writes).toEqual(['/api/v1/me/pets/settings']);
  });

  it('keeps the unsaved AI form and its focus when rotating from a phone to a tablet header', async () => {
    stubViewport(390, { touch: true });
    const original = globalThis.matchMedia;
    const tablet = Object.assign(new EventTarget(), {
      media: WIDE_ENOUGH_FOR_NON_PHONE_LAYOUT,
      matches: false,
    });
    vi.stubGlobal('matchMedia', (query: string) =>
      query === tablet.media ? tablet : original(query),
    );
    const user = userEvent.setup();
    const account = mount();
    expect(await screen.findByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'Fox' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    const key = await dialog.findByLabelText('Claude API key');
    await user.type(key, testKey);
    act(() => {
      tablet.matches = true;
      tablet.dispatchEvent(new Event('change'));
    });
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Fox' })).toBeChecked();
    expect(screen.getByLabelText('Claude API key')).toHaveFocus();
    expect(screen.getByLabelText('Claude API key')).toHaveValue(testKey);
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Test Person' })).toHaveFocus();
    expect(account.writes).toEqual([]);
  });

  it('discards an unsaved connection and companion on Cancel', async () => {
    const user = userEvent.setup();
    const account = mount();
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    await user.type(await dialog.findByLabelText('Claude API key'), testKey);
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(
      (await openAI(user)).getByRole('checkbox', { name: 'Use AI in my workspaces' }),
    ).not.toBeChecked();
    expect(account.writes).toEqual([]);
  });

  it('keeps the draft on a missing or rejected key and can retry', async () => {
    const user = userEvent.setup();
    const account = mount({ refuseKey: true });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    const field = await dialog.findByLabelText('Claude API key');
    const apply = dialog.getByRole('button', { name: 'Apply preferences' });
    await user.click(apply);
    expect(await dialog.findByRole('alert')).toHaveTextContent(/provider key/);
    expect(account.writes).toEqual([]);
    await user.type(field, testKey);
    await user.click(apply);
    expect(await dialog.findByRole('alert')).toHaveTextContent(/complete API key/);
    expect(account.saved().enabled).toBe(false);
    await user.click(apply);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Preferences' })).toBeNull();
    });
    expect(account.saved().enabled).toBe(true);
  });

  it('changes the portrait of a saved companion without replacing its identity or connection', async () => {
    const user = userEvent.setup();
    const profile = { ...STUB_AI_ON.settings.profiles[0], name: 'Pip', model: 'existing-model' };
    const initial = {
      revision: 4,
      settings: petSettingsSchema.parse({ ...STUB_AI_ON.settings, profiles: [profile] }),
    };
    const account = mount({ initial, keys: [savedKey] });
    const dialog = await openAI(user);
    const portraits = within(dialog.getByRole('group', { name: 'Appearance for Pip' }));
    await dialog.findByText(/saved Claude key ending only/);
    await user.click(portraits.getByRole('radio', { name: 'Fox' }));
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.saved().profiles).toEqual([
      { ...initial.settings.profiles[0], appearance: 'fox' },
    ]);
    expect(account.writes).toEqual(['/api/v1/me/pets/settings']);
  });

  it('reuses an existing key and leaves the saved profiles, budget and memory choices alone', async () => {
    const user = userEvent.setup();
    const initial = {
      revision: 3,
      settings: petSettingsSchema.parse({
        ...STUB_AI_ON.settings,
        memoryMode: 'off',
        monthlyBudgetUsd: 23,
      }),
    };
    const account = mount({ initial, keys: [savedKey] });
    const dialog = await openAI(user);
    expect(await dialog.findByText(/saved Claude key ending only/)).toBeVisible();
    expect(dialog.queryByLabelText('Claude API key')).toBeNull();
    expect(dialog.getByRole('radio', { name: 'Claude' })).toBeChecked();
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI while writing notes' }));
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.saved()).toMatchObject({ ...initial.settings, inlineWriting: true });
    expect(account.writes).toEqual(['/api/v1/me/pets/settings']);
    account.changeElsewhere();
    await user.click(screen.getByText('Undo', { exact: true }));
    await screen.findByText(/could not undo ai settings/i);
    expect(account.saved()).toMatchObject({ inlineWriting: true, monthlyBudgetUsd: 35 });
  });

  it('does not replace a shared key that appeared while the form was open', async () => {
    const user = userEvent.setup();
    const keys: PetProviderKey[] = [];
    const account = mount({ keys });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    await user.type(await dialog.findByLabelText('Claude API key'), testKey);
    keys.push(savedKey);
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/saved elsewhere/);
    expect(dialog.queryByLabelText('Claude API key')).toBeNull();
    expect(account.writes).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('AI settings saved');
    expect(account.writes).toEqual(['/api/v1/me/pets/settings']);
  });

  it('shows a conflict and reloads instead of retrying a stale revision', async () => {
    const user = userEvent.setup();
    const account = mount({ keys: [savedKey], conflict: true });
    const dialog = await openAI(user);
    await user.click(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' }));
    await user.click(dialog.getByRole('radio', { name: 'Claude' }));
    await dialog.findByText(/saved Claude key ending only/);
    await user.click(dialog.getByRole('button', { name: 'Apply preferences' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/another device/);
    await user.click(dialog.getByRole('button', { name: 'Reload AI settings' }));
    expect(dialog.getByRole('checkbox', { name: 'Use AI in my workspaces' })).not.toBeChecked();
    expect(account.saved().enabled).toBe(false);
  });
});
