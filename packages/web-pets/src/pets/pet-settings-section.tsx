import {
  petSettingsSchema,
  petProviderSchema,
  type PetProfile,
  type PetProviderKey,
  type PetSettings,
  type PetSettingsResponse,
} from '@nix/api-client';
import {
  Button,
  Checkbox,
  Dialog,
  Field,
  Icon,
  Input,
  Segmented,
  Select,
  Text,
  Textarea,
  StatusLine,
  useUndo,
} from '@nix/ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { newPet, petCatalog, category, presetFor, petProviderLabels } from './catalog';

import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { guardUnsavedWork } from '@nix/web-foundation/lib/pending-work';
import { useInRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import { PetAvatar } from './pet-avatar';
import { PetPortraitChoice, PetGroups, BlobColour, usePetPreviews } from './pet-portrait-choice';
import { PetProviderKeys, ProviderModels, useChatProviderPreference } from './pet-provider-keys';
import { PetDeviceSettings } from './pet-device-settings';
import { PetMemorySection } from './pet-memory-section';
import { CallSettings } from './calls/call-settings';
import { PetUsagePanel } from './pet-usage-panel';
import { memoryModeOf } from './memory-mode';
import { SettingsSection } from '@nix/web-settings/settings/shared/settings-section';

const maxPets = 5;
const panels = [
  { value: 'chat', label: 'Chat' },
  { value: 'calls', label: 'Calls' },
  { value: 'memory', label: 'Memory' },
  { value: 'usage', label: 'Usage' },
] as const;
type Panel = (typeof panels)[number]['value'];

/** An amount in whole cents between 0.01 and 100000, null for empty, undefined when it is not one. */
function parseBudget(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(trimmed)) return undefined;
  const amount = Number(trimmed);
  return amount > 0 && amount <= 100_000 ? amount : undefined;
}

export function PetSettingsSection({
  scripted = false,
}: { readonly scripted?: boolean } = {}): ReactElement {
  const state = usePetSettings();
  const [params] = useSearchParams();
  const inDialog = useInRouteDialog();
  return (
    <SettingsSection title="AI companions">
      {state.loading ? <Text role="status">Loading your companions…</Text> : null}
      {state.error ? (
        <div className="flex flex-col gap-2">
          <Text role="alert">{state.error}</Text>
          <Button variant="secondary" onClick={state.reload} disabled={state.saving}>
            Reload saved settings
          </Button>
        </div>
      ) : null}
      {state.saved ? (
        <PetSettingsEditor
          initial={state.saved}
          startWithCalls={
            params.get('provider') === 'openai-live' || params.get('section') === 'calls'
          }
          saving={state.saving || state.loading}
          scripted={scripted}
          onSave={async (settings) => (await state.save(settings)) !== null}
        />
      ) : null}
      {inDialog ? <StatusLine /> : null}
    </SettingsSection>
  );
}

interface EditorProps {
  readonly scripted?: boolean;
  readonly initial: PetSettingsResponse;
  readonly startWithCalls?: boolean;
  readonly saving: boolean;
  readonly onSave: (settings: PetSettings) => Promise<boolean>;
}

export function PetSettingsEditor({
  initial,
  saving,
  onSave,
  scripted = false,
  startWithCalls = false,
}: EditorProps): ReactElement {
  const [panel, setPanel] = useState<Panel>(startWithCalls && !scripted ? 'calls' : 'chat');
  const preference = useChatProviderPreference();
  const suggestFor = useRef<string | null>(null);
  const [previousInitial, setPreviousInitial] = useState(initial);
  const [draft, setDraft] = useState(initial.settings);
  const [message, setMessage] = useState<string | null>(null);
  const [picker, setPicker] = useState<'add' | 'edit' | null>(null);
  const [nameBeforeEdit, setNameBeforeEdit] = useState<string | null>(null);
  // The pet being edited; the active one (what the floating pet uses) until another is picked.
  const [chosenId, setChosenId] = useState<string | null>(null);
  const tiles = useId();
  const [keyPending, setKeyPending] = useState(false);
  // What the budget box shows while it is being typed; null follows the saved value.
  const [budgetText, setBudgetText] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const returnToName = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const undo = useUndo();
  const behaviourId = useId();
  if (initial !== previousInitial) {
    setPreviousInitial(initial);
    if (JSON.stringify(draft) !== JSON.stringify(initial.settings)) {
      setDraft(initial.settings);
      setMessage(null);
      setNameBeforeEdit(null);
    }
  }
  const pet =
    draft.profiles.find((profile) => profile.id === chosenId) ??
    draft.profiles.find((profile) => profile.id === draft.activePetId) ??
    draft.profiles[0] ??
    null;
  const petId = pet?.id ?? null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial.settings);

  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    (petId === null ? addButton.current : nameButton.current)?.focus();
  }, [petId]);

  useEffect(() => {
    if (nameBeforeEdit !== null) {
      nameInput.current?.focus();
      nameInput.current?.select();
    } else if (returnToName.current) {
      returnToName.current = false;
      nameButton.current?.focus();
    }
  }, [nameBeforeEdit]);

  const budgetShown =
    budgetText ?? (draft.monthlyBudgetUsd == null ? '' : String(draft.monthlyBudgetUsd));
  const budgetInvalid = budgetText !== null && parseBudget(budgetText) === undefined;

  const unsaved = dirty || budgetInvalid || keyPending;
  useEffect(() => (unsaved ? guardUnsavedWork() : undefined), [unsaved]);

  function discardSettings(): void {
    suggestFor.current = null;
    setBudgetText(null);
    setNameBeforeEdit(null);
    setDraft(initial.settings);
    setChosenId(null);
    setMessage('Unsaved changes discarded.');
    requestAnimationFrame(() => (nameButton.current ?? addButton.current)?.focus());
  }

  function change(next: PetSettings): void {
    setDraft(next);
    setMessage(null);
  }
  function updatePet(update: Partial<PetProfile>): void {
    if (pet === null) return;
    if (update.provider !== undefined || update.model !== undefined) suggestFor.current = null;
    change({
      ...draft,
      profiles: draft.profiles.map((profile) =>
        profile.id === pet.id ? { ...profile, ...update } : profile,
      ),
    });
  }
  function finishRename(cancel = false): void {
    if (pet === null || nameBeforeEdit === null) return;
    const previousName = nameBeforeEdit;
    setNameBeforeEdit(null);
    if (cancel) {
      updatePet({ name: previousName });
      return;
    }
    const name = pet.name.trim();
    if (pet.name !== name) updatePet({ name });
    if (name !== '' && name !== previousName) {
      undo.push(`Renamed ${previousName || 'companion'} to ${name}`, () => {
        setDraft((current) => ({
          ...current,
          profiles: current.profiles.map((profile) =>
            profile.id === pet.id && profile.name === name
              ? { ...profile, name: previousName }
              : profile,
          ),
        }));
      });
    }
  }
  function add(profile: PetProfile): void {
    if (draft.profiles.length >= maxPets) return;
    restoreFocus.current = true;
    const wasActive = draft.activePetId;
    const wasChosen = pet?.id ?? null;
    suggestFor.current = profile.id;
    setNameBeforeEdit(null);
    setChosenId(profile.id);
    setPanel('chat');
    change({
      ...draft,
      activePetId: wasActive ?? profile.id,
      profiles: [...draft.profiles, profile],
    });
    // Undo takes out only this pet; later edits to the others stay.
    undo.push(`Added ${profile.name}`, () => {
      setDraft((cur) => ({
        ...cur,
        activePetId: cur.activePetId === profile.id ? wasActive : cur.activePetId,
        enabled: cur.enabled && cur.profiles.some((entry) => entry.id !== profile.id),
        profiles: cur.profiles.filter((entry) => entry.id !== profile.id),
      }));
      setChosenId((cur) => (cur === profile.id ? wasChosen : cur));
    });
  }
  function remove(): void {
    if (pet === null) return;
    restoreFocus.current = true;
    setNameBeforeEdit(null);
    const gone = pet;
    const index = draft.profiles.indexOf(gone);
    const wasActive = draft.activePetId === gone.id;
    const wasEnabled = draft.enabled;
    const profiles = draft.profiles.filter((profile) => profile.id !== gone.id);
    setChosenId(null);
    change({
      ...draft,
      profiles,
      enabled: profiles.length > 0 && draft.enabled,
      activePetId: wasActive ? (profiles[0]?.id ?? null) : draft.activePetId,
    });
    undo.push(`Removed ${gone.name || 'companion'}`, () => {
      setDraft((cur) => {
        const restored = [...cur.profiles];
        restored.splice(Math.min(index, restored.length), 0, gone);
        return {
          ...cur,
          profiles: restored,
          activePetId: wasActive ? gone.id : cur.activePetId,
          enabled: cur.enabled || (wasEnabled && cur.profiles.length === 0),
        };
      });
      setChosenId(gone.id);
    });
  }
  function makeActive(target: PetProfile): void {
    const previous = draft.activePetId;
    change({ ...draft, activePetId: target.id });
    undo.push(`Switched to ${target.name || 'companion'}`, () => {
      setDraft((cur) => (cur.activePetId === target.id ? { ...cur, activePetId: previous } : cur));
    });
  }

  async function saveSettings(): Promise<boolean> {
    if (budgetInvalid) {
      setPanel('usage');
      setMessage('Enter the monthly budget as an amount like 20 or 12.50, or leave it empty.');
      return false;
    }
    // A memory emptied in place is one the owner forgot, not a reason to refuse the whole form.
    const parsed = petSettingsSchema.safeParse({
      ...draft,
      memories: draft.memories?.filter((memory) => memory.text.trim() !== ''),
    });
    if (!parsed.success) {
      setMessage('Check the name and settings of each companion before saving.');
      return false;
    }
    if (!dirty) return true;
    suggestFor.current = null;
    const ok = await onSave(parsed.data);
    if (ok) {
      const previous = initial.settings.profiles.find((entry) => entry.id === pet?.id);
      if (!scripted && pet && previous?.provider !== pet.provider)
        preference.remember(pet.provider);
      setBudgetText(null);
      setDraft(parsed.data);
      setMessage('Companion settings saved.');
    }
    return ok;
  }

  return (
    <form
      className="@container flex min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!keyPending) void saveSettings();
      }}
    >
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">AI settings</legend>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {pet ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Button
                type="button"
                variant="subtle"
                aria-label="Change appearance"
                title="Change appearance"
                aria-haspopup="dialog"
                className="size-16 shrink-0 rounded-full bg-accent/10 p-1"
                onClick={() => {
                  setPicker('edit');
                }}
              >
                <span aria-hidden>
                  <PetAvatar appearance={pet.appearance} motion="reduced" size="compact" />
                </span>
              </Button>
              <div className="flex min-w-0 flex-1 flex-col items-start">
                {nameBeforeEdit === null ? (
                  <Button
                    ref={nameButton}
                    type="button"
                    variant="subtle"
                    aria-label={`Rename ${pet.name || 'unnamed companion'}`}
                    title="Rename companion"
                    className="group max-w-full min-w-0 justify-start px-1"
                    onClick={() => {
                      setNameBeforeEdit(pet.name);
                    }}
                  >
                    <Text as="span" variant="h4" className="min-w-0 text-foreground" truncate>
                      {pet.name || 'Unnamed companion'}
                    </Text>
                    <Icon
                      icon={Pencil}
                      size="sm"
                      className="shrink-0 text-muted group-hover:text-accent-text"
                    />
                  </Button>
                ) : (
                  <Input
                    ref={nameInput}
                    aria-label="Name"
                    required
                    maxLength={80}
                    value={pet.name}
                    onChange={(event) => {
                      updatePet({ name: event.currentTarget.value });
                    }}
                    onBlur={() => {
                      finishRename();
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === 'Escape' || event.key === 'Enter') {
                        event.preventDefault();
                        event.stopPropagation();
                        returnToName.current = true;
                        finishRename(event.key === 'Escape');
                      }
                    }}
                  />
                )}

                <Text variant="note" tone="muted" className="px-1">
                  {pet.id !== draft.activePetId ? 'Inactive' : draft.enabled ? 'Active' : 'Hidden'}
                  {scripted ? null : ' · ' + petProviderLabels[pet.provider]}
                </Text>
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 grow basis-48 flex-col gap-1">
              <Text as="h3" variant="h5">
                Choose your companion
              </Text>
              <Text variant="note" tone="muted">
                Add a companion to start chatting and making calls.
              </Text>
            </div>
          )}
          {pet ? (
            <Button
              type="button"
              variant="icon"
              aria-label="Remove companion"
              title="Remove companion"
              onClick={remove}
            >
              <Icon icon={Trash2} size="sm" />
            </Button>
          ) : null}
          <Button
            ref={addButton}
            type="button"
            variant={pet === null ? 'primary' : 'secondary'}
            aria-label="Add companion"
            title="Add companion"
            disabled={draft.profiles.length >= maxPets}
            onClick={() => {
              setPicker('add');
            }}
          >
            <Icon icon={Plus} size="sm" />
            <span className={pet ? 'hidden @xs:inline' : undefined}>Add companion</span>
          </Button>
        </div>
        {pet && draft.profiles.length > 1 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="radiogroup" aria-label="Companions" className="flex min-w-0 flex-wrap gap-2">
              {draft.profiles.map((profile) => (
                <label
                  key={profile.id}
                  className="relative flex min-h-9 max-w-40 min-w-0 cursor-pointer items-center gap-2 rounded-full border border-divider px-3 has-checked:border-accent has-checked:bg-accent/10 has-focus-visible:outline-2 has-focus-visible:outline-accent any-pointer-coarse:min-h-(--control-lg)"
                >
                  <input
                    type="radio"
                    name={tiles}
                    className="sr-only"
                    checked={profile.id === pet.id}
                    onChange={() => {
                      setNameBeforeEdit(null);
                      setChosenId(profile.id);
                    }}
                  />
                  <Text as="span" variant="bodySmall" truncate>
                    {profile.name || 'Unnamed companion'}
                  </Text>
                  {profile.id === draft.activePetId ? (
                    <>
                      <span aria-hidden className="size-2 shrink-0 rounded-full bg-accent-fill" />
                      <span className="sr-only">, active</span>
                    </>
                  ) : null}
                </label>
              ))}
            </div>
            {pet.id === draft.activePetId ? null : (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  makeActive(pet);
                }}
              >
                Use this companion
              </Button>
            )}
          </div>
        ) : null}
        <Segmented<Panel>
          label="Companion settings"
          value={panel}
          onChange={setPanel}
          className="w-full [&>button]:min-h-9 [&>button]:px-1 any-pointer-coarse:[&>button]:min-h-(--control-lg)"
          options={scripted ? panels.filter((option) => option.value !== 'calls') : panels}
        />
        {panel === 'chat' ? (
          <>
            {pet ? (
              <>
                {scripted ? (
                  <Text variant="note" tone="muted">
                    The demo uses scripted replies. No API key is needed.
                  </Text>
                ) : (
                  <>
                    <ChatProvider
                      key={pet.id + ':' + pet.provider}
                      pet={pet}
                      updatePet={updatePet}
                      onKeyPending={setKeyPending}
                      onConnections={(keys) => {
                        if (suggestFor.current !== pet.id) return;
                        suggestFor.current = null;
                        const provider = preference.suggest(keys);
                        if (provider && provider !== pet.provider)
                          updatePet({ provider, model: '' });
                      }}
                      onSaveSettings={saveSettings}
                    />
                  </>
                )}
                <PetInstructions
                  key={pet.id}
                  value={pet.instructions}
                  onChange={(instructions) => {
                    updatePet({ instructions });
                  }}
                />
              </>
            ) : null}
            <section
              aria-labelledby={behaviourId}
              className="flex min-w-0 flex-col gap-3 border-t border-divider pt-4"
            >
              <Text variant="h5" as="h3" id={behaviourId}>
                Behaviour
              </Text>
              {pet === null ? null : (
                <Checkbox
                  label="Apply changes without asking"
                  checked={pet.applyWithoutAsking}
                  onChange={(event) => {
                    updatePet({ applyWithoutAsking: event.currentTarget.checked });
                  }}
                />
              )}
              <Checkbox
                label="Show companion in my workspaces"
                checked={draft.enabled}
                disabled={pet === null}
                onChange={(event) => {
                  change({
                    ...draft,
                    enabled: event.currentTarget.checked,
                    activePetId: draft.activePetId ?? pet?.id ?? null,
                  });
                }}
              />
              <div className="flex flex-col gap-1">
                <Checkbox
                  label="Use AI while writing notes"
                  checked={draft.inlineWriting}
                  disabled={draft.activePetId === null || !draft.enabled}
                  onChange={(event) => {
                    change({ ...draft, inlineWriting: event.currentTarget.checked });
                  }}
                />
                <Text variant="note" tone="muted">
                  The text you select is sent to your connected model. Locked notes are never sent.
                </Text>
              </div>
              {draft.enabled ? <PetDeviceSettings inlineWriting={draft.inlineWriting} /> : null}
            </section>
          </>
        ) : null}
        {panel === 'calls' && !scripted ? (
          <CallSettings
            key={initial.settings.activePetId}
            settings={initial.settings}
            onKeyPending={setKeyPending}
            pending={saving || dirty || budgetInvalid || nameBeforeEdit !== null}
          />
        ) : null}
        {panel === 'memory' ? (
          <PetMemorySection
            memories={draft.memories ?? []}
            mode={memoryModeOf(draft)}
            onChange={(memories, memoryMode) => {
              change({ ...draft, memories, memoryMode });
            }}
          />
        ) : null}
        {panel === 'usage' ? (
          <Field
            label="Monthly budget (USD)"
            hint="Your personal chats and calls pause at this estimated limit. Leave blank for no limit."
            error={budgetInvalid ? 'Enter an amount like 20 or 12.50.' : null}
          >
            {(control) => (
              <Input
                {...control}
                inputMode="decimal"
                placeholder="No limit"
                value={budgetShown}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  setBudgetText(text);
                  const amount = parseBudget(text);
                  if (amount !== undefined) change({ ...draft, monthlyBudgetUsd: amount });
                }}
                onBlur={() => {
                  if (!budgetInvalid) setBudgetText(null);
                }}
              />
            )}
          </Field>
        ) : null}
      </fieldset>
      {panel === 'usage' ? (
        <PetUsagePanel
          petNames={Object.fromEntries(initial.settings.profiles.map((p) => [p.id, p.name]))}
          refresh={initial.revision}
        />
      ) : null}
      {picker === null ? null : (
        <PetAppearancePicker
          initial={picker === 'edit' ? (pet?.appearance ?? 'owl') : 'owl'}
          adding={picker === 'add'}
          onClose={() => {
            setPicker(null);
          }}
          onChoose={(appearance) => {
            setPicker(null);
            if (picker === 'add') {
              const profile = newPet(appearance);
              add({ ...profile, provider: pet?.provider ?? profile.provider });
            } else if (pet !== null && pet.appearance !== appearance) {
              updatePet({ appearance });
              undo.push(`Changed ${pet.name || 'companion'}’s appearance`, () => {
                setDraft((current) => ({
                  ...current,
                  profiles: current.profiles.map((profile) =>
                    profile.id === pet.id && profile.appearance === appearance
                      ? { ...profile, appearance: pet.appearance }
                      : profile,
                  ),
                }));
              });
            }
          }}
        />
      )}
      {message ? (
        <Text role="status" variant="note">
          {message}
        </Text>
      ) : null}
      {dirty ? (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-divider bg-background py-3">
          {keyPending ? null : (
            <>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Button type="button" variant="secondary" disabled={saving} onClick={discardSettings}>
                Discard changes
              </Button>
            </>
          )}
          <Text variant="note" tone="muted">
            Unsaved changes
          </Text>
        </div>
      ) : null}
    </form>
  );
}

function ChatProvider({
  pet,
  updatePet,
  onConnections,
  onKeyPending,
  onSaveSettings,
}: {
  readonly pet: PetProfile;
  readonly updatePet: (update: Partial<PetProfile>) => void;
  readonly onConnections: (keys: readonly PetProviderKey[]) => void;
  readonly onKeyPending: (value: boolean) => void;
  readonly onSaveSettings: () => Promise<boolean>;
}): ReactElement {
  const [revision, setRevision] = useState<string | null>(null);
  return (
    <>
      <div className="grid min-w-0 gap-x-3 gap-y-2 @sm:grid-cols-2">
        <Field label="Provider" className="min-w-0">
          {(control) => (
            <Select
              {...control}
              value={pet.provider}
              onChange={(event) => {
                const provider = petProviderSchema.parse(event.currentTarget.value);
                if (provider !== pet.provider) updatePet({ provider, model: '' });
              }}
            >
              <option value="openai">OpenAI</option>
              <option value="anthropic">Claude</option>
              <option value="openrouter">OpenRouter</option>
            </Select>
          )}
        </Field>
        {pet.provider === 'openai' && revision ? (
          <ProviderModels
            key={revision}
            provider={pet.provider}
            apiKey={null}
            model={pet.model}
            onChange={(model) => {
              updatePet({ model });
            }}
          />
        ) : (
          <Field label="Chat model" className="min-w-0">
            {(control) =>
              pet.provider === 'openai' ? (
                <Select {...control} value={pet.model} disabled>
                  <option value={pet.model}>{pet.model || 'Automatic'}</option>
                </Select>
              ) : (
                <Input
                  {...control}
                  value={pet.model}
                  maxLength={160}
                  placeholder={
                    pet.provider === 'anthropic'
                      ? 'Claude Haiku 5.5 (default)'
                      : 'First available model'
                  }
                  onChange={(event) => {
                    updatePet({ model: event.currentTarget.value.trim() });
                  }}
                />
              )
            }
          </Field>
        )}
        <Text variant="note" tone="muted" className="@sm:col-span-2">
          {pet.provider === 'openai'
            ? revision
              ? 'Think harder uses GPT-6.2 Sol when available.'
              : 'Save your key to see available OpenAI models.'
            : pet.provider === 'anthropic'
              ? 'Plans, tasks and Think harder use Claude Sonnet.'
              : 'Enter an OpenRouter model ID or leave this blank to use the first model on your key.'}
        </Text>
      </div>
      <PetProviderKeys
        key={pet.provider}
        collapsible
        provider={pet.provider}
        onSaveSettings={onSaveSettings}
        onKeyPending={onKeyPending}
        onConnections={(keys) => {
          setRevision(keys.find((entry) => entry.provider === pet.provider)?.savedAt ?? null);
          onConnections(keys);
        }}
        onChooseProvider={(provider) => {
          updatePet({ provider, model: '' });
        }}
      />
    </>
  );
}

function PetAppearancePicker({
  initial,
  adding,
  onClose,
  onChoose,
}: {
  readonly initial: PetProfile['appearance'];
  readonly adding: boolean;
  readonly onClose: () => void;
  readonly onChoose: (appearance: PetProfile['appearance']) => void;
}): ReactElement {
  const [appearance, setAppearance] = useState(initial);
  const radioName = useId();
  const selected = presetFor(appearance);
  const [group, setGroup] = useState(category(initial));
  const previews = usePetPreviews();
  return (
    <Dialog
      open
      title={adding ? 'Choose a companion' : 'Change appearance'}
      onClose={onClose}
      className="sm:max-w-3xl"
      actions={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => {
              onChoose(appearance);
            }}
          >
            {adding ? `Add ${selected.name}` : 'Use this appearance'}
          </Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div>
          <div className="flex items-start justify-between gap-1">
            <PetGroups group={group} select={setGroup} />
            {previews.control}
          </div>
          <fieldset className="grid min-w-0 grid-cols-3 content-start gap-2 lg:grid-cols-4">
            <legend className="sr-only">Available companions</legend>
            {petCatalog
              .filter((entry) => category(entry.appearance) === group)
              .map((entry) => (
                <PetPortraitChoice
                  key={entry.appearance}
                  group={radioName}
                  motion={previews.motion}
                  name={entry.name}
                  appearance={entry === selected ? appearance : entry.appearance}
                  checked={selected === entry}
                  onSelect={() => {
                    setAppearance(entry.appearance);
                  }}
                />
              ))}
          </fieldset>
        </div>
        <div className="order-first flex flex-col gap-2 rounded-md border border-divider bg-surface p-3 sm:order-none">
          <div className="flex justify-center">
            <PetAvatar
              appearance={appearance}
              motion={previews.motion}
              size="preview"
              label={`${selected.name} preview`}
            />
          </div>
          <Text as="h3" variant="h4">
            {selected.name}
          </Text>
          <Text variant="bodySmall" tone="muted">
            {selected.description}
          </Text>
          <BlobColour appearance={appearance} change={setAppearance} />
        </div>
      </div>
    </Dialog>
  );
}

function PetInstructions({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactElement {
  return (
    <Field
      label="Instructions (optional)"
      hint="Tell AI how you like to work. Instructions never grant extra access."
    >
      {(control) => (
        <Textarea
          {...control}
          rows={3}
          maxLength={2000}
          value={value}
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        />
      )}
    </Field>
  );
}
