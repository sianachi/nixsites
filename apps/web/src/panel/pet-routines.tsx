import { automations, type AutomationRuleResponse, type NixClient } from '@nix/api-client';
import { Button, Checkbox, Field, Input, Text, focusRing } from '@nix/ui';
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router';

export type RoutineTrigger =
  'schedule' | 'date_arrives' | 'property_changed' | 'item_created' | 'comment_added';

export interface RoutineDraft {
  readonly name: string;
  readonly trigger: RoutineTrigger;
  /** The date or property the event trigger watches. */
  readonly key: string;
  /** Minutes before the date, for `date_arrives`. */
  readonly minutesBefore: string;
  readonly time: string;
  readonly autoRename: boolean;
  readonly from: string;
  readonly to: string;
  /** Notify the owner when the pet run finishes. */
  readonly thenNotify: boolean;
  /** A property to set on the item when the pet run finishes; empty for none. */
  readonly thenKey: string;
  readonly thenValue: string;
}

export function routineDraft(title: string): RoutineDraft {
  return {
    name: '',
    trigger: 'schedule',
    key: '',
    minutesBefore: '0',
    time: '09:00',
    autoRename: false,
    from: title,
    to: '',
    // On by default: the result should come to the owner, not wait to be looked for.
    thenNotify: true,
    thenKey: '',
    thenValue: '',
  };
}

/**
 * The actions that run after the pet run finishes (never when it fails, is cancelled or waits for
 * review). A schedule has no triggering item, so it names the scoped task.
 */
export function routineFollowUps(draft: RoutineDraft, taskId: string): Record<string, unknown>[] {
  const key = draft.thenKey.trim();
  return [
    ...(key === ''
      ? []
      : [
          {
            type: 'set_property',
            target: draft.trigger === 'schedule' ? { itemId: taskId } : 'triggering_item',
            key,
            value: draft.thenValue,
          },
        ]),
    ...(draft.thenNotify
      ? [{ type: 'notify', title: 'Done: {item.title}', body: '{run.summary}' }]
      : []),
  ];
}

/** Starting points for the form; every field stays editable. The brief goes to the message box. */
export const routinePresets = [
  {
    label: 'Prepare me before a meeting',
    draft: { name: 'Meeting prep', trigger: 'date_arrives', key: 'start', minutesBefore: '30' },
    brief:
      'Gather the notes linked to this item and list the open questions I should settle before it starts.',
  },
  {
    label: 'Check what is missing before a due date',
    draft: {
      name: 'Due date check',
      trigger: 'date_arrives',
      key: 'due_date',
      minutesBefore: '1440',
    },
    brief: 'Check what is still missing on this item before it is due and list what to finish.',
  },
] as const;

/** The trigger document Core stores for the draft, or null while its fields are incomplete. */
export function routineTrigger(draft: RoutineDraft): Record<string, unknown> | null {
  if (draft.trigger === 'schedule') {
    return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.time)
      ? { type: 'schedule', freq: 'daily', interval: 1, time: draft.time }
      : null;
  }
  // A pet runs on a note, so only the note-shaped events are offered here.
  if (draft.trigger === 'item_created' || draft.trigger === 'comment_added') {
    return { type: draft.trigger };
  }
  const key = draft.key.trim();
  if (key === '') return null;
  if (draft.trigger === 'property_changed') return { type: 'property_changed', key };
  const minutes = Number(draft.minutesBefore);
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 10_080
    ? { type: 'date_arrives', key, offsetMinutes: -minutes }
    : null;
}

export function RoutineFields({
  draft,
  onChange,
  disabled,
  canRename,
}: {
  readonly draft: RoutineDraft;
  readonly onChange: (draft: RoutineDraft) => void;
  readonly disabled: boolean;
  readonly canRename: boolean;
}): ReactElement {
  return (
    <fieldset aria-label="Schedule" className="flex min-w-0 flex-col gap-2">
      <Field label="Routine name">
        {(control) => (
          <Input
            {...control}
            value={draft.name}
            maxLength={200}
            required
            disabled={disabled}
            onChange={(event) => {
              onChange({ ...draft, name: event.target.value });
            }}
          />
        )}
      </Field>
      <Field label="Run">
        {(control) => (
          <select
            {...control}
            className="min-h-11 rounded-md border border-divider bg-transparent px-2"
            value={draft.trigger}
            disabled={disabled}
            onChange={(event) => {
              onChange({ ...draft, trigger: event.target.value as RoutineTrigger });
            }}
          >
            <option value="schedule">On a schedule</option>
            <option value="date_arrives">When a date arrives</option>
            <option value="property_changed">When a property changes</option>
            <option value="item_created">When an item is created</option>
            <option value="comment_added">When a comment is added</option>
          </select>
        )}
      </Field>
      {draft.trigger === 'schedule' ? (
        <Field label="Daily time" hint="Uses the time zone in your Nix settings.">
          {(control) => (
            <Input
              {...control}
              type="time"
              value={draft.time}
              required
              disabled={disabled}
              onChange={(event) => {
                onChange({ ...draft, time: event.target.value });
              }}
            />
          )}
        </Field>
      ) : draft.trigger === 'item_created' || draft.trigger === 'comment_added' ? null : (
        <Field
          label={draft.trigger === 'date_arrives' ? 'Date property' : 'Property'}
          hint="The property key, for example due_date or status."
        >
          {(control) => (
            <Input
              {...control}
              value={draft.key}
              maxLength={100}
              required
              disabled={disabled}
              onChange={(event) => {
                onChange({ ...draft, key: event.target.value });
              }}
            />
          )}
        </Field>
      )}
      {draft.trigger === 'date_arrives' ? (
        <Field label="Minutes before">
          {(control) => (
            <Input
              {...control}
              type="number"
              min={0}
              max={10_080}
              value={draft.minutesBefore}
              required
              disabled={disabled}
              onChange={(event) => {
                onChange({ ...draft, minutesBefore: event.target.value });
              }}
            />
          )}
        </Field>
      ) : null}
      {canRename && draft.trigger === 'schedule' ? (
        <Checkbox
          label="Allow this exact title change without review"
          checked={draft.autoRename}
          disabled={disabled}
          onChange={(event) => {
            onChange({ ...draft, autoRename: event.target.checked });
          }}
        />
      ) : null}
      {canRename && draft.trigger === 'schedule' && draft.autoRename ? (
        <>
          <Field label="Current title">
            {(control) => (
              <Input
                {...control}
                value={draft.from}
                maxLength={500}
                required
                disabled={disabled}
                onChange={(event) => {
                  onChange({ ...draft, from: event.target.value });
                }}
              />
            )}
          </Field>
          <Field label="New title">
            {(control) => (
              <Input
                {...control}
                value={draft.to}
                maxLength={500}
                required
                disabled={disabled}
                onChange={(event) => {
                  onChange({ ...draft, to: event.target.value });
                }}
              />
            )}
          </Field>
        </>
      ) : null}
      <Checkbox
        label="Tell me when it is done"
        checked={draft.thenNotify}
        disabled={disabled}
        onChange={(event) => {
          onChange({ ...draft, thenNotify: event.target.checked });
        }}
      />
      <Field label="When it finishes, set property" hint="Optional. Leave empty to set nothing.">
        {(control) => (
          <Input
            {...control}
            value={draft.thenKey}
            maxLength={100}
            placeholder="Property key, for example status"
            disabled={disabled}
            onChange={(event) => {
              onChange({ ...draft, thenKey: event.target.value });
            }}
          />
        )}
      </Field>
      {draft.thenKey.trim() === '' ? null : (
        <Field label="Value">
          {(control) => (
            <Input
              {...control}
              value={draft.thenValue}
              maxLength={500}
              disabled={disabled}
              onChange={(event) => {
                onChange({ ...draft, thenValue: event.target.value });
              }}
            />
          )}
        </Field>
      )}
      <Text variant="note" tone="muted">
        {draft.trigger === 'schedule'
          ? 'Nix will ask you to review other changes on this task.'
          : 'Each run starts on the item that changed and waits for your review.'}
      </Text>
    </fieldset>
  );
}

type RoutineFeed =
  | { readonly status: 'loading' | 'error' }
  | { readonly status: 'ready'; readonly rules: readonly AutomationRuleResponse[] };

const readRoutine = (rule: AutomationRuleResponse) =>
  automations.petRoutineRuleInputSchema.safeParse(rule);

const writeLabels: Record<string, string> = {
  'records.upsert': 'add or update records (up to 25 a run)',
  'properties.set': 'set properties on existing items',
  'note.append': 'append to notes',
};

/** What an owner agrees to by turning on a proposed routine, in plain words. */
function proposalSummary(rule: AutomationRuleResponse): string {
  const pet = rule.actions[0] as {
    brief?: string;
    autoWrites?: readonly string[];
    webDomains?: readonly string[];
  };
  const writes = pet.autoWrites?.map((write) => writeLabels[write] ?? write) ?? [];
  return [
    `Task: ${pet.brief ?? ''}`,
    writes.length > 0
      ? `May change without asking, inside this item only: ${writes.join(', ')}.`
      : 'Every change waits for your approval.',
    pet.webDomains?.length ? `May read: ${pet.webDomains.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function PetRoutines({
  client,
  itemId,
  workspaceId,
  revision,
}: {
  readonly client: NixClient;
  readonly itemId: string;
  readonly workspaceId: string;
  readonly revision: number;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<RoutineFeed>({ status: 'loading' });
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void client
      .query(automations.list(workspaceId), { signal: controller.signal, forceRefresh: true })
      .then(({ items }) => {
        if (controller.signal.aborted) return;
        setFeed({
          status: 'ready',
          rules: items.filter((rule) => rule.scopeItemId === itemId && readRoutine(rule).success),
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFeed({ status: 'error' });
      });
    return () => {
      controller.abort();
    };
  }, [client, itemId, workspaceId, open, revision, refresh]);

  // Turning on a pet's draft is the owner's call: the card lists what it may do before saving.
  async function setEnabled(rule: AutomationRuleResponse, enabled: boolean): Promise<void> {
    if (busy !== null) return;
    const parsed = readRoutine(rule);
    if (!parsed.success) return;
    setFailure(false);
    setBusy(rule.id);
    try {
      const saved = await client.execute(
        automations.update(rule.id, rule.revision, { ...parsed.data, enabled }),
      );
      setFeed((shown) =>
        shown.status === 'ready'
          ? { ...shown, rules: shown.rules.map((prior) => (prior.id === saved.id ? saved : prior)) }
          : shown,
      );
    } catch {
      setFailure(true);
      setRefresh((current) => current + 1);
    } finally {
      setBusy(null);
    }
  }

  return (
    <details
      className="min-w-0"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary
        className={`min-h-11 cursor-pointer py-2 any-pointer-coarse:min-h-(--control-lg) ${focusRing}`}
      >
        <Text variant="bodySmall" as="span">
          Scheduled routines
        </Text>
      </summary>
      {open ? (
        <div className="flex min-w-0 flex-col gap-2 pb-2 ps-4">
          {feed.status === 'ready' ? (
            feed.rules.length === 0 ? (
              <Text variant="note" tone="muted">
                No routines scheduled for this task.
              </Text>
            ) : (
              <ul className="flex min-w-0 flex-col gap-2">
                {feed.rules.map((rule) => (
                  <li key={rule.id} className="flex flex-wrap items-baseline justify-between gap-2">
                    <Text variant="note" className="wrap-anywhere">
                      {rule.name} ·{' '}
                      {rule.enabled
                        ? 'Active'
                        : rule.disabledReason === 'proposed'
                          ? 'Proposed by your pet, off until you turn it on'
                          : 'Paused'}
                    </Text>
                    {rule.disabledReason === 'proposed' ? (
                      <Text variant="note" tone="muted" className="w-full wrap-anywhere">
                        {proposalSummary(rule)}
                      </Text>
                    ) : null}
                    {rule.enabled ? (
                      <Button
                        variant="secondary"
                        aria-label={`Pause ${rule.name}`}
                        disabled={busy !== null}
                        onClick={() => void setEnabled(rule, false)}
                      >
                        {busy === rule.id ? 'Pausing…' : 'Pause'}
                      </Button>
                    ) : rule.disabledReason === 'proposed' ? (
                      <Button
                        aria-label={`Turn on ${rule.name}`}
                        disabled={busy !== null}
                        onClick={() => void setEnabled(rule, true)}
                      >
                        {busy === rule.id ? 'Turning on…' : 'Turn on'}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )
          ) : feed.status === 'loading' ? (
            <Text variant="note" role="status">
              Loading routines…
            </Text>
          ) : (
            <Text variant="note" role="status">
              Could not load routines. Close and open this list to try again.
            </Text>
          )}
          <Link
            to={`/w/${workspaceId}/chats?tab=automations`}
            className={`self-start underline ${focusRing}`}
          >
            <Text variant="note" as="span">
              See all automations
            </Text>
          </Link>
          {failure ? (
            <Text variant="note" role="alert">
              The routine could not be changed. Open Nix in your signed-in browser and try again.
            </Text>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
