import { pets, type NixClient, type PetCall } from '@nix/api-client';
import { Button, Checkbox, Text, Textarea, useUndo } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { SaveInsightNote } from '../chat/save-insight-note';
import { memoryModeOf, type PetMemoryMode } from '../memory-mode';
import { KeepChoice, keepChoices, type Preferences } from './call-settings';
import type { Caption, Finished } from './voice';

export function transcript(lines: readonly Caption[]): string {
  return lines.map((line) => line.speaker + ' — ' + line.text.trim()).join('\n\n');
}
/** An editable extract of the caller's points and confirmed results. No second provider request. */
export function summary(lines: readonly Caption[]): string {
  const points = lines
    .filter((line) => line.speaker === 'You' && line.text.trim())
    .map((line) => line.text.trim());
  const outcomes = lines.filter((line) => line.speaker === 'Nix').map((line) => line.text);
  const last = lines.findLast((line) => line.speaker === 'Companion')?.text.trim();
  const topics = points.length > 6 ? [...points.slice(0, 2), ...points.slice(-4)] : points;
  const sections = [
    topics.length
      ? 'From the call\n' + topics.map((point) => '• ' + cut(point, 350)).join('\n')
      : '',
    last ? 'Last reply\n' + cut(last, 600) : '',
    outcomes.length ? 'Workspace activity\n' + outcomes.map((text) => '• ' + text).join('\n') : '',
  ];
  return sections.filter(Boolean).join('\n\n');
}
function cut(value: string, limit: number) {
  return value.length > limit ? value.slice(0, limit).trimEnd() + '…' : value;
}

export function eligibleFacts(
  facts: readonly string[],
  checked: readonly string[],
  initial: PetMemoryMode,
  current: PetMemoryMode,
): string[] {
  if (initial === 'off' || current === 'off') return [];
  return facts.filter(
    (fact) => (initial === 'always' && current === 'always') || checked.includes(fact),
  );
}

/** Recheck the mode and save against the latest settings revision. Undo removes only IDs created here. */
export async function rememberAfterSave(
  client: NixClient,
  facts: readonly string[],
  checked: readonly string[],
  initial: PetMemoryMode,
): Promise<(() => Promise<void>) | null> {
  if (!facts.length || initial === 'off') return null;
  const { settings, revision } = await client.query(pets.settings(), { forceRefresh: true });
  const previous = settings.memories ?? [];
  const known = new Set(previous.map((m) => m.text.toLowerCase()));
  const additions: { id: string; text: string; createdAt: string }[] = [];
  for (const text of eligibleFacts(facts, checked, initial, memoryModeOf(settings))) {
    if (known.has(text.toLowerCase())) continue;
    known.add(text.toLowerCase());
    additions.push({ id: crypto.randomUUID(), text, createdAt: new Date().toISOString() });
  }
  if (!additions.length) return null;
  if (previous.length + additions.length > 50) throw new Error('Memory is full.');
  await client.execute(
    pets.saveSettings(revision, { ...settings, memories: [...previous, ...additions] }),
  );
  const added = new Map(additions.map((m) => [m.id, m.text]));
  return async () => {
    const latest = await client.query(pets.settings(), { forceRefresh: true });
    const memories = (latest.settings.memories ?? []).filter((m) => added.get(m.id) !== m.text);
    if ((latest.settings.memories?.length ?? 0) - memories.length !== added.size)
      throw new Error('Call memories changed. Review them in Settings > AI > Memory.');
    const response = await client.execute(
      pets.saveSettings(latest.revision, { ...latest.settings, memories }),
    );
    if (
      !response.settings.memories ||
      response.settings.memories.some((memory) => added.has(memory.id))
    )
      throw new Error('Could not confirm removal. Review Settings > AI > Memory.');
  };
}

export function AfterCall({
  call,
  initial,
  mode,
  facts,
  workspaceId,
  onClose,
}: {
  readonly call: Finished;
  readonly initial: Preferences['keep'];
  readonly mode: PetMemoryMode;
  readonly facts: readonly string[];
  readonly workspaceId: string;
  readonly onClose: () => void;
}): ReactElement {
  const client = useApiClient();
  const undo = useUndo();
  const [choice, setChoice] = useState(initial);
  const [checked, setChecked] = useState<readonly string[]>([]);
  const [extract, setExtract] = useState(() => summary(call.captions));
  const [full] = useState(() => transcript(call.captions));
  const [error, setError] = useState('');
  const [note, setNote] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [forgetFailed, setForgetFailed] = useState(false);
  const submitting = useRef(false);
  const content = choice === 'transcript' ? full : extract;
  async function finish() {
    setSaved(true);
    setSaving(true);
    try {
      const remove = await rememberAfterSave(client, facts, checked, mode);
      if (remove) undo.push('Saved call memories', remove);
      else undo.notify('Call saved');
      onClose();
    } catch {
      setError('Your call was saved. Check your memory settings or retry the memories.');
    } finally {
      setSaving(false);
    }
  }
  async function discard() {
    if (submitting.current) return;
    if (!uncertain) {
      onClose();
      return;
    }
    submitting.current = true;
    setSaving(true);
    try {
      // The server could have committed a previous save even if its response never arrived.
      await client.execute(pets.call({ operation: 'forget', callId: call.id }));
      onClose();
    } catch {
      setError('Could not confirm removal. Retry Discard or check Saved calls when connected.');
      setForgetFailed(true);
    } finally {
      setSaving(false);
      submitting.current = false;
    }
  }
  async function confirm() {
    if (submitting.current) return;
    if (choice === 'discard') return discard();
    if (choice === 'note') {
      setNote(true);
      return;
    }
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      await client.execute(
        pets.call({ operation: 'save', callId: call.id, kind: choice, content }),
      );
      await finish();
    } catch {
      setUncertain(true);
      setError('Could not confirm the save. Your call is still here. Try again before closing.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }
  return (
    <>
      <Text as="h2" variant="h4">
        Call ended
      </Text>
      {call.reason ? (
        <Text variant="note" role="status">
          {call.reason}
        </Text>
      ) : null}
      {!call.confirmed ? (
        <Text role="alert" variant="note">
          Your devices are off. The server has not confirmed final usage yet.
        </Text>
      ) : null}
      {error ? (
        <Text role="alert" variant="note">
          {error}
        </Text>
      ) : null}
      {saved ? (
        <div className="flex flex-wrap gap-2">
          {error ? (
            <Button
              variant="secondary"
              disabled={saving}
              onClick={() => {
                void finish();
              }}
            >
              Retry memories
            </Button>
          ) : null}
          <Button disabled={saving} onClick={onClose}>
            Done
          </Button>
        </div>
      ) : note ? (
        <SaveInsightNote
          idempotencyKey={call.id}
          text={extract}
          initialTitle="Companion call"
          initialWorkspaceId={workspaceId}
          onSaved={() => {
            void finish();
          }}
          onClose={() => {
            setNote(false);
          }}
        />
      ) : (
        <>
          <KeepChoice
            value={choice}
            label="What would you like to keep?"
            onChange={(next) => {
              if (!saving) {
                setChoice(next);
                setError('');
              }
            }}
          />
          {choice === 'discard' ? (
            <Text variant="note">
              Discard the call and pending memories. Completed changes and billing records stay in
              Nix.
            </Text>
          ) : (
            <>
              <Text variant="note" tone="muted">
                {choice === 'note'
                  ? 'Choose who can read the note in the next step.'
                  : choice === 'summary'
                    ? 'Edit these excerpts before saving privately.'
                    : 'Save a private copy of your live captions. Captions can contain errors.'}
              </Text>
              {choice === 'note' ? null : (
                <Textarea
                  rows={6}
                  aria-label={choice === 'summary' ? 'Call summary' : 'Call transcript'}
                  value={content}
                  readOnly={choice === 'transcript' || saving}
                  onChange={(event) => {
                    setExtract(event.currentTarget.value);
                  }}
                />
              )}
              {mode !== 'off' && facts.length ? (
                <div className="flex flex-col gap-2">
                  <Text as="h3" variant="h5">
                    {mode === 'ask' ? 'Remember selected facts' : 'Memories to save with this call'}
                  </Text>
                  {facts.map((fact) =>
                    mode === 'always' ? (
                      <Text variant="note" key={fact}>
                        {fact}
                      </Text>
                    ) : (
                      <Checkbox
                        key={fact}
                        label={fact}
                        checked={checked.includes(fact)}
                        disabled={saving}
                        onChange={(event) => {
                          setChecked(
                            event.currentTarget.checked
                              ? [...checked, fact]
                              : checked.filter((value) => value !== fact),
                          );
                        }}
                      />
                    ),
                  )}
                </div>
              ) : null}
            </>
          )}
          <Button
            disabled={saving || (choice !== 'discard' && choice !== 'note' && !content.trim())}
            variant={choice === 'discard' ? 'secondary' : 'primary'}
            onClick={() => {
              void confirm();
            }}
          >
            {saving ? 'Saving…' : keepChoices[choice]}
          </Button>
          {choice !== 'discard' ? (
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                void discard();
              }}
            >
              Discard call
            </Button>
          ) : null}
          {forgetFailed ? (
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              Close and check later
            </Button>
          ) : null}
        </>
      )}
    </>
  );
}

export function SavedCalls({
  workspaceId,
  petId,
}: {
  readonly workspaceId: string;
  readonly petId: string;
}): ReactElement {
  const client = useApiClient();
  const [history, setHistory] = useState<PetCall['history']>();
  const [selected, setSelected] = useState<PetCall | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void client
      .execute(pets.call({ operation: 'history', workspaceId, petId }), { signal: abort.signal })
      .then(
        (data) => {
          if (!abort.signal.aborted) setHistory(data.history ?? []);
        },
        () => {
          if (!abort.signal.aborted) setError('Could not load call history.');
        },
      );
    return () => {
      abort.abort();
    };
  }, [client, workspaceId, petId]);
  async function open(id: string, remove = false) {
    setBusy(true);
    setError('');
    try {
      const response = await client.execute(
        pets.call({ operation: remove ? 'forget' : 'read', callId: id }),
      );
      setSelected(remove ? null : response);
      if (remove) setHistory((current) => current?.filter((entry) => entry.id !== id));
      setRemoving(false);
    } catch {
      setError('Could not open or update that saved call.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Text as="h3" variant="h5">
        Saved calls with this companion
      </Text>
      {error ? (
        <Text variant="note" role="alert">
          {error}
        </Text>
      ) : null}
      {selected ? (
        <>
          <Text className="whitespace-pre-wrap break-words" variant="bodySmall">
            {selected.content}
          </Text>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setSelected(null);
                setRemoving(false);
              }}
            >
              Back to calls
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (removing && selected.callId) void open(selected.callId, true);
                else setRemoving(true);
              }}
            >
              {removing ? 'Confirm delete' : 'Delete from history'}
            </Button>
          </div>
        </>
      ) : history?.length ? (
        history.map((saved) => (
          <Button
            variant="secondary"
            key={saved.id}
            disabled={busy}
            onClick={() => {
              void open(saved.id);
            }}
          >
            {new Date(saved.createdAt).toLocaleString()} · {saved.kind}
          </Button>
        ))
      ) : (
        <Text variant="note">
          {history ? 'No saved calls in this workspace.' : error ? '' : 'Loading saved calls…'}
        </Text>
      )}
    </>
  );
}
