import {
  isNixApiError,
  pets,
  petProviderSchema,
  type PetProfile,
  type PetProviderKey,
  type PetProviderModels,
  type PetSettings,
  type PetSettingsResponse,
} from '@nix/api-client';
import { Button, Checkbox, Field, Input, Select, Text, cn } from '@nix/ui';
import { use, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { isAborted } from '@nix/web-foundation/lib/guards';
import { newPet, petCatalog, petProviderLabels } from '@nix/web-pets/pets/catalog';
import { PetPortraitChoice } from '@nix/web-pets/pets/pet-portrait-choice';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { DemoContext } from '../demo/demo-context';

export interface AiChange {
  readonly keySaved: boolean;
  readonly restore: { readonly previous: PetSettings; readonly revision: number } | null;
}

type ModelLookup = 'idle' | 'loading' | 'rejected' | 'complete';

export interface AiSetup {
  readonly demo: boolean;
  readonly settings: PetSettings | undefined;
  readonly pet: PetProfile | undefined;
  readonly newProfile: boolean;
  readonly provider: PetProfile['provider'] | undefined;
  readonly providerRequired: boolean;
  readonly stored: PetProviderKey | undefined;
  readonly key: string;
  readonly keyError: string | null;
  readonly modelsRequested: boolean;
  readonly modelLookupBlocked: boolean;
  readonly setModelLookup: (state: ModelLookup) => void;
  readonly keys: readonly PetProviderKey[] | null;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly changed: boolean;
  readonly stale: boolean;
  readonly error: string | null;
  readonly save: () => Promise<AiChange | null>;
  readonly reset: () => void;
  readonly enable: (enabled: boolean) => void;
  readonly choose: (id: string) => void;
  readonly updatePet: (update: Partial<PetProfile>) => void;
  readonly setKey: (value: string) => void;
  readonly setWriting: (enabled: boolean) => void;
}

/** Keep the connection separate from both the UI preferences patch and the Undo history. */
export function useAiPreferences(open: boolean): AiSetup {
  const demo = use(DemoContext);
  const client = useApiClient();
  const account = usePetSettings();
  const [draft, setDraft] = useState<PetSettingsResponse | null>(null);
  const [keys, setKeys] = useState<readonly PetProviderKey[] | null>(null);
  // A new profile has a schema default, but setup needs an explicit provider choice.
  const [providerChosen, setProviderChosen] = useState(false);
  const [providerRequired, setProviderRequired] = useState(false);
  const [key, setDraftKey] = useState('');
  const [modelLookup, setModelLookup] = useState<ModelLookup>('idle');
  const modelsRequested = modelLookup !== 'idle';
  const modelLookupBlocked = modelLookup === 'loading' || modelLookup === 'rejected';
  function setKey(value: string): void {
    setModelLookup('idle');
    setDraftKey(value);
  }
  const [keyError, setKeyError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const saved = account.saved;
  const settings = draft?.settings ?? saved?.settings;
  const pet = settings?.profiles.find((profile) => profile.id === settings.activePetId);
  const newProfile = saved?.settings.profiles.length === 0;
  const provider = settings?.enabled && (!newProfile || providerChosen) ? pet?.provider : undefined;
  const stored = keys?.find((entry) => entry.provider === provider);
  const settingsChanged =
    draft !== null && JSON.stringify(draft.settings) !== JSON.stringify(saved?.settings);
  const changed = settingsChanged || key.trim() !== '';
  const stale = draft !== null && saved !== null && draft.revision !== saved.revision;

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (!open || demo || provider === undefined || keys !== null) return;
    const controller = new AbortController();
    const { signal } = controller;
    client.query(pets.providers(), { signal, forceRefresh: true }).then(
      (result) => {
        if (!signal.aborted) setKeys(result.keys);
      },
      () => {
        if (!signal.aborted) setError('Could not load your saved connections.');
      },
    );
    return () => {
      controller.abort();
    };
  }, [client, demo, keys, open, provider, retry]);

  function reset(): void {
    setProviderChosen(false);
    setProviderRequired(false);
    setDraft(null);
    setKey('');
    setKeys(null);
    setKeyError(null);
    setError(null);
    setRetry((value) => value + 1);
    account.reload();
  }

  function change(next: PetSettings): void {
    if (!saved || stale) return;
    setKeyError(null);
    setError(null);
    setDraft({ revision: saved.revision, settings: next });
  }

  function enable(enabled: boolean): void {
    if (!settings || !saved) return;
    if (!enabled) {
      setProviderChosen(false);
      setProviderRequired(false);
      setKey('');
      change({ ...saved.settings, enabled: false });
      return;
    }
    const chosen = pet ?? settings.profiles[0] ?? newPet();
    change({
      ...settings,
      enabled: true,
      activePetId: chosen.id,
      profiles: settings.profiles.length === 0 ? [chosen] : settings.profiles,
    });
  }

  function choose(id: string): void {
    if (!settings) return;
    setKey('');
    change({ ...settings, activePetId: id });
  }

  function updatePet(update: Partial<PetProfile>): void {
    if (!settings || !pet) return;
    if (update.provider !== undefined) {
      setProviderChosen(true);
      setProviderRequired(false);
      setKey('');
      const original = saved?.settings.profiles.find((entry) => entry.id === pet.id);
      update = { ...update, model: original?.provider === update.provider ? original.model : '' };
    }
    change({
      ...settings,
      profiles: settings.profiles.map((entry) =>
        entry.id === pet.id ? { ...entry, ...update } : entry,
      ),
    });
  }

  async function save(): Promise<AiChange | null> {
    if (!settings || !saved || stale || pending.current || account.loading || modelLookupBlocked)
      return null;
    if (settings.enabled && !provider) {
      setProviderRequired(true);
      return null;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setSaving(true);
    setError(null);
    setKeyError(null);
    const keySaved = !demo && provider !== undefined && !stored;
    try {
      if (keySaved) {
        if (keys === null) {
          setError('Wait for your saved connections or reload AI settings.');
          return null;
        }
        if (!key.trim()) {
          setKeyError('Add your provider key or turn off AI to continue.');
          return null;
        }
        // Setup can add a missing connection. Replacing a shared key belongs in Settings.
        const latest = await client.query(pets.providers(), { signal, forceRefresh: true });
        if (isAborted(signal)) return null;
        if (latest.keys.some((entry) => entry.provider === provider)) {
          setKeys(latest.keys);
          setKey('');
          setError('A key was saved elsewhere. Check the saved connection before continuing.');
          return null;
        }
        const added = await client.execute(pets.saveProviderKey(provider, key.trim()), { signal });
        if (isAborted(signal)) return null;
        setKeys([...latest.keys, added]);
        setKey('');
        window.dispatchEvent(new Event('nix-pet-provider-keys-changed'));
      }
      if (!settingsChanged) return { keySaved, restore: null };
      const savedSettings = await account.save(settings);
      if (!savedSettings || isAborted(signal)) return null;
      setDraft(null);
      return { keySaved, restore: { previous: saved.settings, revision: savedSettings.revision } };
    } catch (cause) {
      if (!signal.aborted)
        setKeyError(
          isNixApiError(cause) && cause.status === 422
            ? 'Check that you pasted the complete API key, with no spaces.'
            : 'Could not confirm the provider key. Check the connection and try again.',
        );
      return null;
    } finally {
      pending.current = null;
      if (!signal.aborted) setSaving(false);
    }
  }

  return {
    demo,
    settings,
    pet,
    newProfile,
    provider,
    providerRequired,
    stored,
    key,
    keyError,
    modelsRequested,
    modelLookupBlocked,
    setModelLookup,
    keys,
    changed,
    saving,
    save,
    reset,
    loading: account.loading,
    error: stale
      ? 'AI settings changed elsewhere. Reload before saving.'
      : (account.error ?? error),
    stale,
    enable,
    choose,
    updatePet,
    setKey(value: string) {
      // Pin the revision and provider while the key is being entered, even on a focus refresh.
      if (modelsRequested && pet?.model) {
        updatePet({ model: '' });
      } else if (!draft && saved) setDraft(saved);
      setKey(value);
      setKeyError(null);
      setError(null);
    },
    setWriting(enabled: boolean) {
      if (settings) change({ ...settings, inlineWriting: enabled });
    },
  };
}

function PetChoices({
  ai,
  pet,
  profiles,
}: {
  readonly ai: AiSetup;
  readonly pet: PetProfile;
  readonly profiles: readonly PetProfile[];
}): ReactNode {
  const group = useId();
  const [expanded, setExpanded] = useState(false);
  const multiple = profiles.length > 1;
  const featured = petCatalog.slice(0, 4);
  const selected = petCatalog.find((entry) => entry.appearance === pet.appearance);
  if (selected && !featured.includes(selected)) featured[featured.length - 1] = selected;
  const choices = expanded ? petCatalog : featured;
  return (
    <fieldset className="min-w-0" aria-labelledby={group}>
      <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
        <Text
          as="span"
          id={group}
          variant="bodySmall"
          className="min-w-0 wrap-anywhere font-semibold"
        >
          {multiple ? 'Active pet' : ai.newProfile ? 'Choose a pet' : 'Appearance for ' + pet.name}
        </Text>
        {multiple ? null : (
          <Button
            type="button"
            variant="ghost"
            aria-expanded={expanded}
            className="shrink-0"
            onClick={() => {
              setExpanded(!expanded);
            }}
          >
            <Text as="span" variant="bodySmall" className="font-semibold">
              {expanded ? 'Show fewer pets' : 'Show all ' + String(petCatalog.length) + ' pets'}
            </Text>
          </Button>
        )}
      </div>
      <div
        className={cn(
          'grid gap-2',
          !multiple
            ? 'grid-cols-4'
            : profiles.length > 4
              ? 'grid-cols-3 @sm:grid-cols-5'
              : 'auto-cols-fr grid-flow-col',
        )}
      >
        {multiple
          ? profiles.map((profile) => (
              <PetPortraitChoice
                key={profile.id}
                group={group}
                name={profile.name}
                appearance={profile.appearance}
                checked={profile.id === pet.id}
                onSelect={() => {
                  ai.choose(profile.id);
                }}
              />
            ))
          : choices.map((entry) => (
              <PetPortraitChoice
                key={entry.appearance}
                group={group}
                name={entry.name}
                appearance={entry.appearance}
                checked={pet.appearance === entry.appearance}
                onSelect={() => {
                  ai.updatePet({
                    appearance: entry.appearance,
                    ...(ai.newProfile ? { name: entry.name } : {}),
                  });
                }}
              />
            ))}
      </div>
    </fieldset>
  );
}

function ProviderModels({
  provider,
  apiKey,
  onLookup,
  model,
  onChange,
}: {
  readonly provider: PetProfile['provider'];
  readonly apiKey: string | null;
  readonly onLookup: AiSetup['setModelLookup'] | undefined;
  readonly model: string;
  readonly onChange: (model: string) => void;
}): ReactNode {
  const client = useApiClient();
  const [initialModel] = useState(model);
  const [catalog, setCatalog] = useState<PetProviderModels | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void client.execute(pets.providerModels(provider, apiKey, initialModel), { signal }).then(
      (result) => {
        if (signal.aborted) return;
        setCatalog(result);
        onLookup?.('complete');
      },
      (cause: unknown) => {
        if (signal.aborted) return;
        const name = petProviderLabels[provider];
        const rejected = isNixApiError(cause) && cause.status === 422;
        onLookup?.(rejected ? 'rejected' : 'complete');
        setError(
          rejected
            ? 'Check your ' + name + ' key and try again.'
            : 'Could not load models from ' + name + '. Try again or use the provider default.',
        );
      },
    );
    return () => {
      controller.abort();
    };
  }, [client, provider, apiKey, initialModel, attempt, onLookup]);

  const models = catalog?.models.filter((entry) => entry.supportsTools) ?? [];
  const defaultModel = models.find((entry) => entry.default);
  const loading = !catalog && !error;
  const missing = model !== '' && !models.some((entry) => entry.id === model);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Field label="Chat model">
        {(control) => (
          <Select
            {...control}
            value={model}
            disabled={loading}
            onChange={(event) => {
              onChange(event.currentTarget.value);
            }}
          >
            <option value="">
              {loading
                ? 'Loading models…'
                : defaultModel
                  ? 'Default (' + (defaultModel.name || defaultModel.id) + ')'
                  : 'Provider default'}
            </option>
            {missing ? (
              <option value={model} disabled>
                {model} (saved choice)
              </option>
            ) : null}
            {models.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name || entry.id}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {error || (catalog && models.length === 0) ? (
        <div className="flex flex-wrap items-center gap-2">
          <Text role="status" variant="note">
            {error || 'No models with workspace tool support were found.'}
          </Text>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              onLookup?.('loading');
              setCatalog(null);
              setError('');
              setAttempt((value) => value + 1);
            }}
          >
            Retry model list
          </Button>
        </div>
      ) : missing && !loading ? (
        <Text role="status" variant="note">
          The saved model is missing from this list. Choose another model or keep the saved choice.
        </Text>
      ) : null}
    </div>
  );
}

export function AiControls({ ai }: { readonly ai: AiSetup }): ReactNode {
  const { settings, pet, demo, provider } = ai;
  const providerGroup = useId();
  const firstProvider = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ai.providerRequired) {
      firstProvider.current?.focus({ preventScroll: true });
      firstProvider.current?.scrollIntoView({ block: 'center' });
    }
  }, [ai.providerRequired]);
  const enableId = useId();
  const writingId = useId();
  const keyInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ai.keyError && !ai.saving) {
      keyInput.current?.focus({ preventScroll: true });
      keyInput.current?.scrollIntoView({ block: 'center' });
    }
  }, [ai.keyError, ai.saving]);
  return (
    <>
      {ai.error ? (
        <div className="flex flex-col items-start gap-2">
          <Text variant="bodySmall" role="alert">
            {ai.error}
          </Text>
          <Button variant="secondary" onClick={ai.reset}>
            Reload AI settings
          </Button>
        </div>
      ) : null}
      {!settings && ai.loading ? <Text role="status">Loading AI settings…</Text> : null}
      {settings && !ai.stale ? (
        <>
          <label
            htmlFor={enableId}
            className="flex min-h-(--control-lg) cursor-pointer items-center justify-between gap-3 rounded-md border border-divider px-3 has-checked:border-accent has-checked:bg-accent/5"
          >
            <Text as="span" variant="bodySmall" className="font-semibold">
              Use AI in my workspaces
            </Text>
            <Checkbox
              id={enableId}
              checked={settings.enabled}
              onChange={(event) => {
                ai.enable(event.currentTarget.checked);
              }}
            />
          </label>
          {settings.enabled && pet ? (
            <>
              <PetChoices ai={ai} pet={pet} profiles={settings.profiles} />
              <fieldset className="min-w-0">
                <legend className="mb-2">
                  <Text as="span" variant="bodySmall" className="font-semibold">
                    Choose a provider
                  </Text>
                </legend>
                <div className="grid grid-cols-2 gap-2">
                  {petProviderSchema.unwrap().options.map((id, index) => (
                    <label
                      key={id}
                      className="flex min-h-(--control-lg) cursor-pointer items-center gap-2 rounded-md border border-divider px-3 hover:border-accent has-checked:border-accent has-checked:bg-accent/10 has-focus-visible:outline-2 has-focus-visible:outline-accent"
                    >
                      <input
                        ref={index === 0 ? firstProvider : undefined}
                        type="radio"
                        name={providerGroup}
                        value={id}
                        className="shrink-0 accent-accent"
                        checked={provider === id}
                        required
                        aria-describedby={ai.providerRequired ? providerGroup : undefined}
                        onChange={() => {
                          ai.updatePet({ provider: id });
                        }}
                      />
                      <Text as="span" variant="bodySmall" className="font-medium">
                        {petProviderLabels[id]}
                      </Text>
                    </label>
                  ))}
                </div>
                {ai.providerRequired ? (
                  <Text id={providerGroup} role="alert" variant="bodySmall" className="mt-1">
                    Choose Claude or OpenRouter to continue.
                  </Text>
                ) : null}
              </fieldset>
              {demo || !provider ? null : ai.stored ? (
                <Text variant="bodySmall" tone="muted">
                  Using your saved {petProviderLabels[provider]} key ending {ai.stored.keyHint}.
                </Text>
              ) : ai.keys ? (
                <Field
                  label={petProviderLabels[provider] + ' API key'}
                  error={ai.keyError}
                  hint="Nix saves the key on your server. Pets using this provider share it."
                >
                  {(control) => (
                    <Input
                      {...control}
                      ref={keyInput}
                      type="password"
                      autoComplete="off"
                      value={ai.key}
                      onChange={(event) => {
                        ai.setKey(event.currentTarget.value);
                      }}
                    />
                  )}
                </Field>
              ) : ai.error ? null : (
                <Text variant="note" role="status">
                  Checking saved connections…
                </Text>
              )}
              {provider && (demo || ai.stored || ai.modelsRequested) ? (
                <ProviderModels
                  key={JSON.stringify([pet.id, provider, ai.stored?.savedAt])}
                  provider={provider}
                  apiKey={demo || ai.stored ? null : ai.key.trim()}
                  onLookup={demo || ai.stored ? undefined : ai.setModelLookup}
                  model={pet.model}
                  onChange={(model) => {
                    ai.updatePet({ model });
                  }}
                />
              ) : provider && ai.keys && ai.key.trim() ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      ai.setModelLookup('loading');
                    }}
                  >
                    Load models
                  </Button>
                  <Text variant="note" tone="muted" className="min-w-0 flex-1">
                    Check available models with {petProviderLabels[provider]} without saving the
                    key.
                  </Text>
                </div>
              ) : null}
              <label
                htmlFor={writingId}
                className="flex min-h-(--control-lg) cursor-pointer items-center justify-between gap-3 border-t border-divider py-2"
              >
                <Text as="span" variant="bodySmall" className="font-medium">
                  Use AI while writing notes
                </Text>
                <Checkbox
                  id={writingId}
                  checked={settings.inlineWriting}
                  onChange={(event) => {
                    ai.setWriting(event.currentTarget.checked);
                  }}
                />
              </label>
              {!demo && provider ? (
                <Text variant="note" tone="muted">
                  Messages and content you share go to {petProviderLabels[provider]}. Usage is
                  billed to your key.
                </Text>
              ) : null}
            </>
          ) : null}
          <Text variant="note" tone="muted">
            {demo
              ? 'The demo uses scripted replies for both providers. No API key is needed.'
              : 'Manage pets, models and budgets in Settings → AI.'}
          </Text>
        </>
      ) : null}
    </>
  );
}
