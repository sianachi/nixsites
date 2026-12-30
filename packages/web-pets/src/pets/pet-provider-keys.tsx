import {
  isCanceledError,
  isNixApiError,
  petProviderSchema,
  pets,
  type PetProviderKey,
  type PetProfile,
  type PetProviderModels,
} from '@nix/api-client';
import { Button, Field, Icon, Input, Select, Text } from '@nix/ui';
import { KeyRound } from 'lucide-react';
import { useEffect, useEffectEvent, useState, type ReactElement } from 'react';

import { browserStorage, readStoredJson } from '@nix/web-foundation/lib/browser-storage';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { writeStored } from '@nix/web-foundation/lib/stored-setting';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { petProviderLabels } from './catalog';
import { useChangeFocus } from './use-change-focus';

type Provider = PetProviderKey['provider'];

/** Only for a new profile. A saved pet always owns its provider and model. */
export function useChatProviderPreference(): {
  suggest: (keys: readonly PetProviderKey[] | null) => Provider | undefined;
  remember: (provider: Provider) => void;
} {
  const owner = useSessionStore((state) => state.profile?.subject);
  const key = 'nix.chat-provider.v1.' + (owner ?? '');
  return {
    suggest(keys: readonly PetProviderKey[] | null): Provider | undefined {
      if (!keys?.length) return undefined;
      if (keys.length === 1) return keys[0]?.provider;
      if (!owner) return undefined;
      const last = readStoredJson<Provider | undefined>(
        browserStorage(),
        key,
        petProviderSchema.unwrap(),
        undefined,
      );
      return keys.find((entry) => entry.provider === last)?.provider;
    },
    remember(provider: Provider) {
      if (owner) writeStored(key, JSON.stringify(provider));
    },
  };
}

export function PetProviderKeys({
  provider,
  onSaveSettings,
  collapsible = false,
  onChooseProvider,
  onConnections,
  onKeyPending,
  callAccess,
}: {
  readonly provider: PetProviderKey['provider'];
  readonly onSaveSettings?: () => Promise<boolean>;
  readonly onKeyPending?: ((value: boolean) => void) | undefined;
  readonly onConnections?: (keys: readonly PetProviderKey[]) => void;
  readonly onChooseProvider?: (provider: PetProviderKey['provider']) => void;
  readonly callAccess?: {
    readonly keyHint: string | null;
    readonly instanceAvailable: boolean;
    readonly refresh: () => void;
    readonly onPending: (value: boolean) => void;
  };
  /** Keeps a saved shared key compact until Change is pressed. */
  readonly collapsible?: boolean;
}): ReactElement {
  const client = useApiClient();
  const [keys, setKeys] = useState<readonly PetProviderKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<'save' | 'remove' | null>(null);
  const busy = pending !== null;
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const label = petProviderLabels[provider];
  const inCalls = callAccess !== undefined;
  const loading = !inCalls && keys === null;
  const stored = callAccess
    ? callAccess.keyHint
      ? { keyHint: callAccess.keyHint }
      : undefined
    : keys?.find((entry) => entry.provider === provider);
  const alternative = !stored && keys?.length === 1 && onChooseProvider ? keys[0] : undefined;
  const optional = !stored && (callAccess?.instanceAvailable === true || alternative !== undefined);
  const reportConnections = useEffectEvent((entries: readonly PetProviderKey[]) => {
    onConnections?.(entries);
  });
  useEffect(() => {
    if (keys) reportConnections(keys);
  }, [keys]);
  const onPending = callAccess?.onPending;
  const keyPending = busy || draft.trim().length > 0;
  useEffect(() => {
    onPending?.(keyPending);
    onKeyPending?.(keyPending);
    return () => {
      onPending?.(false);
      onKeyPending?.(false);
    };
  }, [onPending, onKeyPending, keyPending]);
  const saveLabel = stored ? `Replace ${label} key` : `Save ${label} setup`;
  const [editing, setEditing] = useState(false);
  const { panel, change } = useChangeFocus(editing);

  useEffect(() => {
    if (inCalls) return;
    const controller = new AbortController();
    client
      .query(pets.providers(), { signal: controller.signal, forceRefresh: true })
      .then((response) => {
        if (!controller.signal.aborted) {
          setKeys(response.keys);
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || isCanceledError(cause)) return;
        setError('Your provider key could not be loaded.');
      });
    return () => {
      controller.abort();
    };
  }, [client, reload, inCalls]);

  async function save(): Promise<void> {
    const key = draft.trim();
    if (!key || busy) return;
    setPending('save');
    setError(null);
    setMessage('');
    let settingsSaved = false;
    try {
      if (onSaveSettings && !(await onSaveSettings())) return;
      settingsSaved = true;
      const saved = await client.execute(pets.saveProviderKey(provider, key));
      setKeys((current) => [
        ...(current ?? []).filter((entry) => entry.provider !== provider),
        saved,
      ]);
      setDraft('');
      setMessage(`${label} API key saved.`);
      setEditing(false);
      callAccess?.refresh();
      window.dispatchEvent(new Event('nix-pet-provider-keys-changed'));
    } catch (cause) {
      setError(
        isNixApiError(cause) && cause.detail !== undefined
          ? cause.detail
          : inCalls
            ? 'The OpenAI key could not be saved. Check it and try again.'
            : settingsSaved
              ? 'The key could not be saved. Your companion settings were saved. Try saving the key again.'
              : 'Your companion settings could not be confirmed. Your key was not changed. Try again.',
      );
    } finally {
      setPending(null);
    }
  }

  async function remove(): Promise<void> {
    if (busy) return;
    setPending('remove');
    setError(null);
    setMessage('');
    try {
      await client.execute(pets.removeProviderKey(provider));
      setKeys((current) => (current ?? []).filter((entry) => entry.provider !== provider));
      setDraft('');
      setEditing(false);
      setMessage(`${label} API key removed.`);
      callAccess?.refresh();
      window.dispatchEvent(new Event('nix-pet-provider-keys-changed'));
    } catch (cause) {
      setError(
        isNixApiError(cause) && cause.detail !== undefined
          ? cause.detail
          : 'The key could not be removed.',
      );
    } finally {
      setPending(null);
    }
  }

  if (collapsible && !editing && !busy && !error && (loading || stored || optional)) {
    if (loading)
      return (
        <Text variant="note" tone="muted" role="status">
          Loading your key…
        </Text>
      );
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-surface px-3 py-2">
        <Icon icon={KeyRound} size="sm" className="shrink-0 text-accent-text" />
        <div className="min-w-0 flex-1 basis-32">
          {stored ? (
            <>
              <Text variant="bodySmall">
                {label} key · ending {stored.keyHint}
              </Text>
              <Text variant="note" tone="muted">
                {provider === 'openai'
                  ? 'Shared by OpenAI chat and personal calls.'
                  : `Shared by all ${label} companions.`}
              </Text>
            </>
          ) : alternative ? (
            <Text variant="bodySmall">
              You have a saved {petProviderLabels[alternative.provider]} key.
            </Text>
          ) : (
            <Text variant="bodySmall">Using the instance key for calls.</Text>
          )}
        </div>
        {alternative ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              onChooseProvider?.(alternative.provider);
            }}
          >
            Use {petProviderLabels[alternative.provider]}
          </Button>
        ) : null}
        <Button
          ref={change}
          aria-label={
            stored
              ? `Change ${label} key`
              : inCalls
                ? 'Add personal OpenAI key'
                : `Add ${label} key`
          }
          type="button"
          variant="ghost"
          onClick={() => {
            setEditing(true);
          }}
        >
          {stored ? 'Change' : inCalls ? 'Add personal key' : `Add ${label} key`}
        </Button>
        {message ? (
          <Text role="status" variant="note" className="w-full">
            {message}
          </Text>
        ) : null}
      </div>
    );
  }

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={`${label} connection`}
      className="flex w-full min-w-0 flex-col gap-2 rounded-md bg-surface p-3"
    >
      {error ? <Text role="alert">{error}</Text> : null}
      {loading ? (
        error ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setError(null);
              setReload((value) => value + 1);
            }}
          >
            Reload key
          </Button>
        ) : (
          <Text variant="note" tone="muted" role="status">
            Loading your key…
          </Text>
        )
      ) : (
        <>
          {stored ? (
            <Text variant="note" tone="muted">
              Using your saved key ending {stored.keyHint}.
            </Text>
          ) : null}
          <div className="flex min-w-0 flex-col gap-2">
            <Field
              label={inCalls ? 'Personal OpenAI API key' : `${label} API key`}
              hint={
                provider === 'openai'
                  ? 'Get a key at platform.openai.com for chat and personal calls. API use is billed separately from ChatGPT.'
                  : provider === 'anthropic'
                    ? 'Get a key at console.anthropic.com.'
                    : 'Get a key at openrouter.ai.'
              }
              className="w-full min-w-0"
            >
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  autoComplete="off"
                  placeholder="Paste your API key"
                  value={draft}
                  disabled={busy}
                  onChange={(event) => {
                    setDraft(event.currentTarget.value);
                    setMessage('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void save();
                    }
                  }}
                />
              )}
            </Field>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant={keyPending ? 'primary' : 'secondary'}
                disabled={busy || !draft.trim()}
                aria-busy={pending === 'save'}
                onClick={() => void save()}
              >
                <span className="grid">
                  <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                    {saveLabel}
                  </span>
                  <span className="col-start-1 row-start-1">
                    {pending === 'save' ? 'Saving…' : saveLabel}
                  </span>
                </span>
              </Button>
              {stored ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  aria-busy={pending === 'remove'}
                  onClick={() => void remove()}
                >
                  <span className="grid">
                    <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                      Remove {label} key
                    </span>
                    <span className="col-start-1 row-start-1">
                      {pending === 'remove' ? 'Removing key…' : `Remove ${label} key`}
                    </span>
                  </span>
                </Button>
              ) : null}
            </div>
          </div>
          <Text variant="note" tone="muted">
            {stored
              ? provider === 'openai'
                ? 'Removing this key stops OpenAI chat and personal calls for all your companions.'
                : `Removing this key stops every companion using ${label} until you save another key.`
              : `Nix encrypts this key on the server. Messages and shared workspace content go to ${label} and are billed to this key.`}
          </Text>
        </>
      )}
      {collapsible && (stored || optional || draft.trim()) ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          disabled={busy}
          onClick={() => {
            setDraft('');
            setError(null);
            setEditing(false);
          }}
        >
          {draft.trim() ? 'Cancel key edit' : 'Done'}
        </Button>
      ) : null}
      {message ? <Text role="status">{message}</Text> : null}
    </section>
  );
}

/** Both onboarding and the chat profile show only model choices returned by Core. */
export function ProviderModels({
  provider,
  apiKey,
  onLookup,
  model,
  onChange,
}: {
  readonly provider: PetProfile['provider'];
  readonly apiKey: string | null;
  readonly onLookup?: ((state: 'loading' | 'rejected' | 'complete') => void) | undefined;
  readonly model: string;
  readonly onChange: (model: string) => void;
}): ReactElement {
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
        const unavailable = isNixApiError(cause) && cause.code === 'pets.model_unavailable';
        const rejected = isNixApiError(cause) && cause.status === 422;
        onLookup?.(rejected ? 'rejected' : 'complete');
        setError(
          unavailable
            ? 'No compatible chat models were found. Check model access for your ' + name + ' key.'
            : rejected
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
