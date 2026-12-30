import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatProviderPreference } from '../../pets/pet-provider-keys';
import { PetSettingsEditor } from '../../pets/pet-settings-section';
import type { PetProfile, PetProviderKey, PetSettingsResponse } from '@nix/api-client';
import { petCatalog, category } from '../../pets/catalog';

const client = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));

vi.mock('../../pets/pet-avatar', () => ({ PetAvatar: () => null }));

const initial: PetSettingsResponse = {
  revision: 0,
  settings: {
    enabled: false,
    activePetId: null,
    profiles: [],
    inlineWriting: false,
  },
};

function savedPet(provider: PetProfile['provider']): PetSettingsResponse {
  return {
    revision: 1,
    settings: {
      enabled: true,
      activePetId: '44444444-4444-4444-8444-444444444444',
      inlineWriting: false,
      profiles: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Pip',
          appearance: 'owl',
          instructions: '',
          applyWithoutAsking: false,
          provider,
          model: '',
        },
      ],
    },
  };
}

const availableOpenAi = {
  models: [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', default: true, supportsTools: true },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', default: false, supportsTools: true },
  ],
};
const savedClaudeKey = {
  provider: 'anthropic',
  keyHint: '1234',
  savedAt: '2026-10-13T12:00:00Z',
} satisfies PetProviderKey;
let providerKeys: readonly PetProviderKey[] = [];
const group = {
  key: 'claude-haiku-5-5',
  turns: 3,
  inputTokens: 1000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 500,
  costUsd: 12.4,
};
const usage = {
  budget: {
    limitUsd: 20,
    spentUsd: 12.4,
    remainingUsd: 7.6,
    month: '2026-11',
    timeZone: 'Etc/UTC',
  },
  total: group,
  days: [{ ...group, key: '2026-11-20' }],
  byPet: [{ ...group, key: '44444444-4444-4444-8444-444444444444' }],
  byModel: [group],
  bySource: [{ ...group, key: 'app' }],
};

/** The provider-key reads, apart from the usage read every editor also makes. */
const providerQueries = () =>
  client.query.mock.calls.filter(
    ([endpoint]) => (endpoint as { operation: string }).operation === 'pets.providers',
  );

async function addPet(user: ReturnType<typeof userEvent.setup>, name = 'Owl') {
  await user.click(screen.getByRole('button', { name: 'Add companion' }));
  const gallery = within(screen.getByRole('dialog', { name: 'Choose a companion' }));
  const preset = petCatalog.find((entry) => entry.name === name);
  if (preset) await user.click(gallery.getByRole('button', { name: category(preset.appearance) }));
  await user.click(gallery.getByText(name, { exact: true, selector: 'label span' }));
  expect(gallery.getByRole('radio', { name })).toBeChecked();
  await user.click(gallery.getByRole('button', { name: `Add ${name}` }));
}

describe('pet configuration', () => {
  beforeEach(() => {
    providerKeys = [];
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        stored.set(key, value);
      },
      removeItem: (key: string) => {
        stored.delete(key);
      },
      clear: () => {
        stored.clear();
      },
    });
    client.query.mockReset().mockImplementation((endpoint: { operation: string }) => {
      if (endpoint.operation === 'pets.providers') return Promise.resolve({ keys: providerKeys });
      if (endpoint.operation === 'pets.usage') return Promise.resolve(usage);
      return Promise.reject(new Error(`Unexpected settings query: ${endpoint.operation}`));
    });
    client.execute.mockReset().mockResolvedValue(savedClaudeKey);
  });

  it('leaves provider credentials out of the scripted demo', async () => {
    render(
      <PetSettingsEditor
        scripted
        initial={savedPet('anthropic')}
        saving={false}
        onSave={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(await screen.findByText(/scripted replies/)).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Provider' })).toBeNull();
    expect(screen.queryByLabelText('Claude API key')).toBeNull();
    expect(client.query).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'pets.providers' }),
      expect.anything(),
    );
  });

  it('renames a companion inline and saves personal instructions', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={initial} saving={false} onSave={save} />);
    expect(screen.queryByRole('checkbox', { name: /read a reply aloud/i })).not.toBeInTheDocument();
    await addPet(user);
    await user.click(screen.getByRole('button', { name: 'Rename Owl' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    await user.type(name, 'Discard me', { skipClick: true });
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Rename Owl' })).toHaveFocus();

    await user.keyboard('{Enter}');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Pip', { skipClick: true });
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Rename Pip' })).toHaveFocus();
    await user.type(
      screen.getByRole('textbox', { name: 'Instructions (optional)' }),
      'Use metric units.',
    );
    await user.click(
      within(screen.getByRole('region', { name: 'Behaviour' })).getByRole('checkbox', {
        name: 'Apply changes without asking',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(save).toHaveBeenCalledOnce();
    });
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      enabled: false,
      profiles: [
        expect.objectContaining({
          name: 'Pip',
          appearance: 'owl',
          instructions: 'Use metric units.',
          applyWithoutAsking: true,
        }),
      ],
    });
  });

  it('saves the chosen colour with the blob shape and name', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={initial} saving={false} onSave={save} />);
    await user.click(screen.getByRole('button', { name: 'Add companion' }));
    const gallery = within(screen.getByRole('dialog', { name: 'Choose a companion' }));
    await user.click(gallery.getByRole('button', { name: 'Blobs' }));
    await user.click(gallery.getByRole('radio', { name: 'Dew' }));
    const customColour = '0123ab';
    fireEvent.change(gallery.getByLabelText('Blob colour'), {
      target: { value: '#' + customColour },
    });
    expect(gallery.getByRole('radio', { name: 'Dew' })).toBeChecked();
    await user.click(gallery.getByRole('button', { name: 'Add Dew' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(save.mock.calls[0]?.[0]).toMatchObject({
        profiles: [expect.objectContaining({ name: 'Dew', appearance: `blob-01-${customColour}` })],
      });
    });
  });
  it.each(petCatalog)('offers and saves $name', async ({ name, appearance }) => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={initial} saving={false} onSave={save} />);
    await addPet(user, name);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(save).toHaveBeenCalledOnce();
    });
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      profiles: [expect.objectContaining({ appearance })],
    });
  });

  it('omits the retired appearance from the gallery', async () => {
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={initial} saving={false} onSave={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Add companion' }));
    const gallery = within(screen.getByRole('dialog', { name: 'Choose a companion' }));
    expect(gallery.queryByRole('radio', { name: 'Eye of Ra' })).not.toBeInTheDocument();
    expect(gallery.queryByRole('radio', { name: 'Demiurge' })).not.toBeInTheDocument();
    expect(gallery.getByRole('radio', { name: 'Owl' })).toBeInTheDocument();
  });

  it('previews an appearance change, allows cancellation and saves only a confirmed choice', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    for (const action of ['Cancel', 'Use this appearance']) {
      await user.click(screen.getByRole('button', { name: 'Change appearance' }));
      const gallery = within(screen.getByRole('dialog', { name: 'Change appearance' }));
      await user.click(gallery.getByText('Fox', { exact: true, selector: 'label span' }));
      expect(gallery.getByRole('heading', { name: 'Fox' })).toBeVisible();
      await user.click(gallery.getByRole('button', { name: action }));
    }
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      profiles: [expect.objectContaining({ name: 'Pip', appearance: 'fox' })],
    });
  });

  it('focuses Add companion after the last companion is removed and the removal can be saved', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.click(screen.getByRole('button', { name: 'Remove companion' }));
    expect(screen.getByRole('button', { name: 'Add companion' })).toHaveFocus();
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, activePetId: null, profiles: [] }),
    );
  });

  it('keeps up to five pets, edits the one picked, switches the active one and stops adding at five', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await addPet(user, 'Fox');
    const group = within(screen.getByRole('radiogroup', { name: 'Companions' }));
    expect(group.getAllByRole('radio')).toHaveLength(2);
    // The new pet is being edited; the first stays the active one the floating pet uses.
    await user.click(screen.getByRole('button', { name: 'Rename Fox' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' Two', { skipClick: true });
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Use this companion' }));
    expect(screen.queryByRole('button', { name: 'Use this companion' })).not.toBeInTheDocument();
    await user.click(group.getByRole('radio', { name: /Pip/ }));
    expect(screen.getByRole('button', { name: 'Rename Pip' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Use this companion' })).toBeVisible();
    for (const name of ['Neko', 'Axolotl', 'Moth']) await addPet(user, name);
    expect(group.getAllByRole('radio')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Add companion' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const saved = save.mock.calls[0]?.[0] as PetSettingsResponse['settings'];
    expect(saved.profiles.map((pet) => pet.name)).toEqual([
      'Pip',
      'Two',
      'Neko',
      'Axolotl',
      'Moth',
    ]);
    expect(saved.activePetId).toBe(saved.profiles[1]?.id);
  });

  it('removes a pet and the active one passes to another', async () => {
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={vi.fn()} />);
    await addPet(user, 'Fox');
    await user.click(
      within(screen.getByRole('radiogroup', { name: 'Companions' })).getByRole('radio', {
        name: /Pip/,
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Remove companion' }));
    expect(screen.queryByRole('radiogroup', { name: 'Companions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename Fox' })).toBeVisible();
    expect(screen.getByText(/Active · Claude/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Use this companion' })).not.toBeInTheDocument();
  });

  it('does not announce success after a failed save', async () => {
    const user = userEvent.setup();
    render(
      <PetSettingsEditor initial={initial} saving={false} onSave={() => Promise.resolve(false)} />,
    );
    await addPet(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByText('Companion settings saved.')).not.toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeVisible();
  });

  it('keeps the companion and save confirmation when the server advances the revision', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    const view = render(<PetSettingsEditor initial={initial} saving={false} onSave={save} />);
    await addPet(user);
    const name = screen.getByRole('button', { name: 'Rename Owl' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Companion settings saved.')).toBeVisible();
    const settings = save.mock.calls[0]?.[0] as PetSettingsResponse['settings'];
    view.rerender(
      <PetSettingsEditor initial={{ revision: 1, settings }} saving={false} onSave={save} />,
    );
    expect(screen.getByRole('button', { name: 'Rename Owl' })).toBe(name);
    expect(screen.getByText('Companion settings saved.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('lets a pet choose its model provider and keeps the choice in the saved document', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('openrouter')} saving={false} onSave={save} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'anthropic');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(save).toHaveBeenCalled();
    });
    const saved = save.mock.calls.at(-1)?.[0] as PetSettingsResponse['settings'];
    expect(saved.profiles[0]?.provider).toBe('anthropic');
  });

  it('shows only the selected provider connection controls', async () => {
    const user = userEvent.setup();
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );
    expect(await screen.findByLabelText('Claude API key')).toHaveAttribute('type', 'password');
    expect(screen.queryByLabelText('OpenRouter API key')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'OpenAI' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Personal OpenAI API key')).toBeNull();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openrouter');
    expect(await screen.findByLabelText('OpenRouter API key')).toHaveAttribute('type', 'password');
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
  });

  it.each(['anthropic', 'openrouter'] as const)(
    'opens Calls without overwriting the %s chat model and recognizes a sole instance key',
    async (provider) => {
      const save = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      client.execute.mockResolvedValue({ state: 'ready', instanceAvailable: true });
      render(<PetSettingsEditor initial={savedPet(provider)} saving={false} onSave={save} />);
      await user.type(screen.getByRole('textbox', { name: 'Chat model' }), 'keep-this-model');
      await user.click(screen.getByRole('button', { name: 'Calls' }));
      expect(await screen.findByText('Using the instance key for calls.')).toBeVisible();
      expect(screen.queryByLabelText('Personal OpenAI API key')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Add personal OpenAI key' }));
      expect(await screen.findByLabelText('Personal OpenAI API key')).toHaveAttribute(
        'type',
        'password',
      );
      expect(screen.queryByLabelText('Chat model')).toBeNull();
      expect(screen.queryByLabelText('Claude API key')).toBeNull();
      expect(screen.queryByLabelText('OpenRouter API key')).toBeNull();
      expect(screen.queryByLabelText('Bill this call to')).toBeNull();
      expect(client.execute).toHaveBeenCalledTimes(1);
      expect(client.execute.mock.calls[0]?.[0]).toMatchObject({
        operation: 'pets.call',
        body: { operation: 'info' },
      });
      expect(save).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Chat' }));
      expect(screen.getByLabelText('Provider')).toHaveValue(provider);
      expect(screen.getByLabelText('Chat model')).toHaveValue('keep-this-model');
      expect(screen.queryByLabelText('Personal OpenAI API key')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(save.mock.calls[0]?.[0]).toMatchObject({
        profiles: [expect.objectContaining({ provider, model: 'keep-this-model' })],
      });
    },
  );

  it('shows one save action while entering an OpenAI key and restores the profile on discard', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(true);
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.selectOptions(screen.getByLabelText('Provider'), 'openai');
    await user.type(await screen.findByLabelText('OpenAI API key'), 'fixture-only');
    await expect(flushPendingWork()).rejects.toThrow('unsaved');
    expect(screen.getByRole('button', { name: 'Save OpenAI setup' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cancel key edit' }));
    expect(screen.getByLabelText('OpenAI API key')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByLabelText('Provider')).toHaveValue('anthropic');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await expect(flushPendingWork()).resolves.toBeUndefined();
    expect(client.execute).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('saves a personal OpenAI key for calls and chat without changing a Claude profile', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(true);
    client.execute
      .mockResolvedValueOnce({ state: 'ready', instanceAvailable: false })
      .mockResolvedValueOnce({ keyHint: '1234' })
      .mockResolvedValueOnce({ state: 'ready', instanceAvailable: false, keyHint: '1234' });
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.click(screen.getByRole('button', { name: 'Calls' }));
    await user.type(await screen.findByLabelText('Personal OpenAI API key'), 'test-call-key-1234');
    await user.click(screen.getByRole('button', { name: 'Save OpenAI setup' }));
    expect(await screen.findByText(/OpenAI key · ending 1234/)).toBeVisible();
    expect(screen.queryByLabelText('Personal OpenAI API key')).toBeNull();
    expect(screen.queryByLabelText('Bill this call to')).toBeNull();
    expect(client.execute.mock.calls[1]?.[0]).toMatchObject({
      operation: 'pets.saveProviderKey',
      method: 'PUT',
      path: '/api/v1/me/pets/providers/openai/key',
      body: { key: 'test-call-key-1234' },
    });
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('selects OpenAI for normal chat, uses the existing personal key and saves the explicit model', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(true);
    providerKeys = [{ ...savedClaudeKey, provider: 'openai' }];
    client.execute.mockResolvedValue(availableOpenAi);
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.click(await screen.findByRole('button', { name: 'Use OpenAI' }));
    expect(screen.getByLabelText('Provider')).toHaveValue('openai');
    expect(await screen.findByDisplayValue('Default (GPT-6 Luna)')).toBeVisible();
    expect(await screen.findByText('OpenAI key · ending 1234')).toBeVisible();
    expect(screen.queryByLabelText('OpenAI API key')).toBeNull();
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-current', 'true');
    await user.selectOptions(screen.getByLabelText('Chat model'), 'gpt-6.2-sol');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        profiles: [expect.objectContaining({ provider: 'openai', model: 'gpt-6.2-sol' })],
      }),
    );
    expect(client.execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ operation: 'pets.providerModels', body: { key: null, model: '' } }),
      expect.anything(),
    );
  });

  it('shows only chat models that the saved OpenAI key can use', async () => {
    providerKeys = [{ ...savedClaudeKey, provider: 'openai' }];
    client.execute.mockResolvedValue({
      models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', default: true, supportsTools: true }],
    });
    render(<PetSettingsEditor initial={savedPet('openai')} saving={false} onSave={vi.fn()} />);
    expect(await screen.findByDisplayValue('Default (GPT-6.2 Sol)')).toBeVisible();
    expect(screen.queryByRole('option', { name: /Luna/ })).toBeNull();
  });

  it('limits remembered chat choices to their owner and available keys', () => {
    const session = useSessionStore.getState();
    const keys = [savedClaudeKey, { ...savedClaudeKey, provider: 'openai' } as const];
    try {
      session.signInSucceeded({ subject: 'first', name: 'First', email: null });
      const { result } = renderHook(useChatProviderPreference);
      expect(result.current.suggest(keys)).toBeUndefined();
      result.current.remember('openai');
      expect(result.current.suggest(keys)).toBe('openai');
      expect(result.current.suggest([savedClaudeKey])).toBe('anthropic');
      expect(result.current.suggest([])).toBeUndefined();
      act(() => {
        session.signInSucceeded({ subject: 'second', name: 'Second', email: null });
      });
      expect(result.current.suggest(keys)).toBeUndefined();
    } finally {
      act(() => {
        useSessionStore.setState(session);
      });
    }
  });

  it('uses the only saved connection on a fresh pet and leaves explicit changes alone', async () => {
    const user = userEvent.setup();
    providerKeys = [{ ...savedClaudeKey, provider: 'openai' }];
    client.execute.mockResolvedValue(availableOpenAi);
    render(<PetSettingsEditor initial={initial} saving={false} onSave={vi.fn()} />);
    await addPet(user, 'Neko');
    expect(await screen.findByDisplayValue('Default (GPT-6 Luna)')).toBeVisible();
    expect(screen.getByLabelText('Provider')).toHaveValue('openai');
    await user.selectOptions(screen.getByLabelText('Provider'), 'openrouter');
    expect(await screen.findByRole('button', { name: 'Use OpenAI' })).toBeVisible();
    expect(screen.getByLabelText('Provider')).toHaveValue('openrouter');
  });

  it('uses the saved provider with a new pet and never places a chat key in the call form', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(true);
    client.execute.mockImplementation(({ operation }: { operation: string }) =>
      Promise.resolve(
        operation === 'pets.providerModels'
          ? availableOpenAi
          : { state: 'ready', instanceAvailable: false, keyHint: '1234' },
      ),
    );
    providerKeys = [{ ...savedClaudeKey, provider: 'openai' }];
    render(<PetSettingsEditor initial={savedPet('openai')} saving={false} onSave={save} />);
    await addPet(user, 'Fox');
    expect(screen.getByLabelText('Provider')).toHaveValue('openai');
    await user.click(screen.getByRole('button', { name: 'Calls' }));
    expect(screen.queryByLabelText('Personal OpenAI API key')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Change OpenAI key' }));
    expect(screen.getByLabelText('Personal OpenAI API key')).toHaveValue('');
    await user.type(screen.getByLabelText('Personal OpenAI API key'), 'discarded-edit');
    await user.click(screen.getByRole('button', { name: 'Cancel key edit' }));
    await user.click(screen.getByRole('button', { name: 'Change OpenAI key' }));
    expect(screen.getByLabelText('Personal OpenAI API key')).toHaveValue('');
    expect(
      client.execute.mock.calls.filter(
        ([e]) => (e as { operation: string }).operation !== 'pets.providerModels',
      ),
    ).toHaveLength(1);
  });

  it('saves the chat model of the pet with its settings', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.type(screen.getByRole('textbox', { name: 'Chat model' }), 'claude-sonnet-5-5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const saved = save.mock.calls.at(-1)?.[0] as PetSettingsResponse['settings'];
    expect(saved.profiles[0]?.model).toBe('claude-sonnet-5-5');
  });

  it('loads a saved Claude key hint and never returning the secret to the field', async () => {
    providerKeys = [savedClaudeKey];
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );
    expect(await screen.findByText(/ending 1234/)).toBeVisible();
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change Claude key' }));
    expect(screen.getByLabelText('Claude API key')).toHaveValue('');
    expect(screen.getByRole('region', { name: 'Claude connection' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Replace Claude key' })).toBeDisabled();
    expect(providerQueries()).toHaveLength(1);
    expect(client.query).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'pets.providers' }),
      expect.anything(),
    );
  });

  it('shows a provider key load failure and retries before allowing a key change', async () => {
    client.query.mockRejectedValueOnce(new Error('Provider storage unavailable'));
    const user = userEvent.setup();
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your provider key could not be loaded.',
    );
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Claude setup' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload key' }));

    expect(await screen.findByLabelText('Claude API key')).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Claude setup' })).toBeDisabled();
    expect(providerQueries()).toHaveLength(2);
    expect(client.execute).not.toHaveBeenCalled();
  });

  it('saves the selected Claude provider before its API key', async () => {
    const operations: string[] = [];
    let finishSettingsSave: (saved: boolean) => void = () => undefined;
    const settingsSave = new Promise<boolean>((resolve) => {
      finishSettingsSave = resolve;
    });
    const save = vi.fn().mockImplementation(() => {
      operations.push('settings');
      return settingsSave;
    });
    client.execute.mockImplementation(() => {
      operations.push('key');
      return Promise.resolve(savedClaudeKey);
    });
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('openrouter')} saving={false} onSave={save} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'anthropic');
    await user.type(await screen.findByLabelText('Claude API key'), 'dummy-claude-1234');
    await user.click(screen.getByRole('button', { name: 'Save Claude setup' }));

    expect(save).toHaveBeenCalledOnce();
    expect(client.execute).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => {
      finishSettingsSave(true);
      await settingsSave;
    });

    expect(await screen.findByText(/ending 1234/)).toBeVisible();
    expect(operations).toEqual(['settings', 'key']);
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ profiles: [expect.objectContaining({ provider: 'anthropic' })] }),
    );
    expect(client.execute).toHaveBeenCalledOnce();
    expect(client.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'pets.saveProviderKey',
        path: '/api/v1/me/pets/providers/anthropic/key',
        body: { key: 'dummy-claude-1234' },
      }),
    );
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
  });

  it('does not save a provider key when the selected provider settings cannot be saved', async () => {
    const save = vi.fn().mockResolvedValue(false);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('openrouter')} saving={false} onSave={save} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'anthropic');
    await user.type(await screen.findByLabelText('Claude API key'), 'dummy-claude-1234');
    await user.click(screen.getByRole('button', { name: 'Save Claude setup' }));

    await waitFor(() => {
      expect(save).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: 'Save Claude setup' })).toBeEnabled();
    });
    expect(client.execute).not.toHaveBeenCalled();
    expect(screen.queryByText(/ending 1234/)).not.toBeInTheDocument();
    expect(screen.queryByText('Claude API key saved.')).not.toBeInTheDocument();
    expect(screen.queryByText('Companion settings saved.')).not.toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeVisible();
  });

  it('saves the provider setup with Enter in the API key field without submitting settings twice', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('openrouter')} saving={false} onSave={save} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'anthropic');
    await user.type(await screen.findByLabelText('Claude API key'), 'dummy-claude-1234');
    await user.keyboard('{Enter}');

    expect(await screen.findByText('Claude API key saved.')).toBeVisible();
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(savedPet('anthropic').settings);
    expect(client.execute).toHaveBeenCalledOnce();
    expect(client.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'pets.saveProviderKey',
        path: '/api/v1/me/pets/providers/anthropic/key',
        body: { key: 'dummy-claude-1234' },
      }),
    );
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
  });

  it('validates the pet draft before saving its provider key', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.click(screen.getByRole('button', { name: 'Rename Pip' }));
    await user.clear(screen.getByRole('textbox', { name: 'Name' }));
    await user.type(await screen.findByLabelText('Claude API key'), 'dummy-claude-1234');
    await user.click(screen.getByRole('button', { name: 'Save Claude setup' }));

    expect(
      await screen.findByText('Check the name and settings of each companion before saving.'),
    ).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    expect(client.execute).not.toHaveBeenCalled();
  });

  it('replaces a saved Claude key without rewriting unchanged pet settings', async () => {
    providerKeys = [savedClaudeKey];
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.click(await screen.findByRole('button', { name: 'Change Claude key' }));
    await user.type(screen.getByLabelText('Claude API key'), 'replacement-1234');
    await user.click(screen.getByRole('button', { name: 'Replace Claude key' }));

    await waitFor(() => {
      expect(client.execute).toHaveBeenCalledOnce();
    });
    expect(await screen.findByText('Claude API key saved.')).toBeVisible();
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it('adds a second Claude pet using the saved key without asking for it again', async () => {
    providerKeys = [savedClaudeKey];
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);

    await addPet(user, 'Fox');
    expect(await screen.findByText(/Shared by all Claude companions/)).toBeVisible();
    expect(screen.queryByLabelText('Claude API key')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const saved = save.mock.calls.at(-1)?.[0] as PetSettingsResponse['settings'];
    expect(saved.profiles.map(({ name, provider }) => ({ name, provider }))).toEqual([
      { name: 'Pip', provider: 'anthropic' },
      { name: 'Fox', provider: 'anthropic' },
    ]);
    expect(client.execute).not.toHaveBeenCalled();
  });

  it('shows a failed key save without claiming a key was saved', async () => {
    client.execute.mockRejectedValue(new Error('Provider storage unavailable'));
    const user = userEvent.setup();
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );
    await user.type(await screen.findByLabelText('Claude API key'), 'dummy-claude-1234');
    await user.click(screen.getByRole('button', { name: 'Save Claude setup' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The key could not be saved. Your companion settings were saved. Try saving the key again.',
    );
    expect(screen.queryByText(/ending 1234/)).not.toBeInTheDocument();
    expect(screen.queryByText('Claude API key saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Claude setup' })).toBeEnabled();
    expect(screen.getByLabelText('Claude API key')).toHaveValue('dummy-claude-1234');
  });

  it('clears unsaved API keys when switching providers', async () => {
    const user = userEvent.setup();
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );
    await user.type(await screen.findByLabelText('Claude API key'), 'unsaved-claude-key');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openrouter');
    expect(await screen.findByLabelText('OpenRouter API key')).toHaveValue('');
    await user.type(screen.getByLabelText('OpenRouter API key'), 'unsaved-openrouter-key');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'anthropic');
    expect(await screen.findByLabelText('Claude API key')).toHaveValue('');
    expect(client.execute).not.toHaveBeenCalled();
  });

  it('shows note context only for enabled inline AI and device options only for an enabled companion', async () => {
    const user = userEvent.setup();
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );
    expect(screen.getByRole('combobox', { name: 'Chat opens' })).toBeVisible();
    expect(
      screen.queryByRole('checkbox', { name: 'Send note context with inline AI' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Use AI while writing notes' }));
    await user.click(screen.getByRole('checkbox', { name: 'Send note context with inline AI' }));
    await user.click(screen.getByRole('checkbox', { name: 'Use AI while writing notes' }));
    expect(
      screen.queryByRole('checkbox', { name: 'Send note context with inline AI' }),
    ).not.toBeInTheDocument();
    expect(localStorage.getItem('nix.pet.inlineContext')).toBe('true');

    await user.click(screen.getByRole('checkbox', { name: 'Use AI while writing notes' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show companion in my workspaces' }));
    expect(screen.queryByRole('combobox', { name: 'Chat opens' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Send note context with inline AI' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Show companion in my workspaces' }));
    expect(screen.getByRole('combobox', { name: 'Chat opens' })).toBeVisible();
    expect(
      screen.getByRole('checkbox', { name: 'Send note context with inline AI' }),
    ).toBeChecked();
  });

  it('hides floating companion position for page chat without resetting its saved placement', async () => {
    localStorage.setItem('nix.pet.placement', 'left');
    const user = userEvent.setup();
    render(
      <PetSettingsEditor
        initial={savedPet('anthropic')}
        saving={false}
        onSave={() => Promise.resolve(true)}
      />,
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Chat opens' }), 'floating');
    expect(screen.getByRole('combobox', { name: 'Position' })).toHaveValue('left');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Chat opens' }), 'page');
    expect(screen.queryByRole('combobox', { name: 'Position' })).not.toBeInTheDocument();
    expect(localStorage.getItem('nix.pet.placement')).toBe('left');

    await user.click(screen.getByRole('checkbox', { name: 'Show companion in my workspaces' }));
    expect(screen.queryByRole('combobox', { name: 'Chat opens' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Show companion in my workspaces' }));
    expect(screen.getByRole('combobox', { name: 'Chat opens' })).toHaveValue('page');
    expect(screen.queryByRole('combobox', { name: 'Position' })).not.toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Chat opens' }), 'floating');
    expect(screen.getByRole('combobox', { name: 'Position' })).toHaveValue('left');
    expect(localStorage.getItem('nix.pet.placement')).toBe('left');
  });

  it('defaults to the right-side drawer and respects a saved device choice', () => {
    const props = { initial: savedPet('anthropic'), saving: false, onSave: vi.fn() };
    const view = render(<PetSettingsEditor {...props} />);
    expect(screen.getByRole('combobox', { name: 'Chat opens' })).toHaveValue('drawer');
    expect(screen.getByRole('textbox', { name: 'Instructions (optional)' })).toBeVisible();
    expect(
      screen.queryByRole('combobox', { name: /motion|personality|response length/i }),
    ).toBeNull();

    view.unmount();
    localStorage.setItem('nix.pet.surface', 'page');
    render(<PetSettingsEditor {...props} />);
    expect(screen.getByRole('combobox', { name: 'Chat opens' })).toHaveValue('page');
  });

  it('lists what the pet remembered and saves edits, removals, additions and the off switch', async () => {
    const user = userEvent.setup();
    const save = vi.fn(() => Promise.resolve(true));
    const remembered = {
      ...savedPet('anthropic'),
      settings: {
        ...savedPet('anthropic').settings,
        memories: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            text: 'Prefers metric units.',
            createdAt: '2026-10-29T00:00:00.000Z',
          },
          {
            id: '66666666-6666-4666-8666-666666666666',
            text: 'Works in London.',
            createdAt: '2026-10-29T00:00:00.000Z',
          },
        ],
      },
    };
    render(<PetSettingsEditor initial={remembered} saving={false} onSave={save} />);

    await user.click(screen.getByRole('button', { name: 'Memory' }));
    expect(screen.getByRole('textbox', { name: 'Memory 1' })).toHaveValue('Prefers metric units.');
    await user.click(screen.getByRole('button', { name: 'Forget "Works in London."' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Add something to remember' }),
      'Likes tea.',
    );
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'When a companion learns something about you' }),
      "Don't remember",
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const saved = (save.mock.calls[0] as unknown as [PetSettingsResponse['settings']])[0];
    expect(saved.memories?.map((memory) => memory.text)).toEqual([
      'Prefers metric units.',
      'Likes tea.',
    ]);
    expect(saved.memoryMode).toBe('off');
  });

  it('shows this months usage against the limit, with the pet by name', async () => {
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Usage' }));
    const panel = within(await screen.findByRole('region', { name: 'Usage' }));
    expect(
      await panel.findByText(/\$12\.40 of \$20\.00 used in 2026-11, \$7\.60 left/),
    ).toBeVisible();
    expect(
      panel.getByRole('progressbar', { name: 'Monthly companion budget used' }),
    ).toHaveAttribute('aria-valuenow', '62');
    expect(panel.getByText('Pip')).toBeVisible();
    expect(panel.getByText('app')).toBeVisible();
  });

  it('saves a monthly budget, clears it, and refuses an amount that is not whole cents', async () => {
    const save = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PetSettingsEditor initial={savedPet('anthropic')} saving={false} onSave={save} />);
    await user.click(screen.getByRole('button', { name: 'Usage' }));
    const box = screen.getByRole('textbox', { name: 'Monthly budget (USD)' });
    await user.type(box, '12.505');
    expect(screen.getByText('Enter an amount like 20 or 12.50.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).not.toHaveBeenCalled();
    await user.clear(box);
    await user.type(box, '12.50');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(save).toHaveBeenCalledOnce();
    });
    expect(save.mock.calls[0]?.[0]).toMatchObject({ monthlyBudgetUsd: 12.5 });
  });
});
