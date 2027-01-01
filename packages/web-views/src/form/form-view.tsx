import { ZenPresentationContext } from '@nix/web-foundation/layout/zen-presentation';
import { items as coreItems } from '@nix/api-client';
import { Button, Checkbox, Field, Input, Text, useUndo } from '@nix/ui';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { PropertyInput, isKnownPropertyType } from '@nix/web-collections/properties/property-input';
import { PropertyValueDisplay } from '@nix/web-collections/properties/property-value-display';
import { resolveConfiguredColumns } from '@nix/web-collections/core/columns';
import { isComputedType } from '@nix/web-collections/core/property-types';
import {
  type EffectiveSchema,
  type PropertyDefinition,
  type PropertyValue,
  type View,
} from '@nix/web-collections/core/container-model';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { resolveLoadState } from '../core/view-chrome';
import type { ViewRendererProps } from '../core/view-kinds';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useOptionalApiClient } from '@nix/web-platform/api/api-client-provider';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { rememberSubmission, usualValues, type UsualValue } from './form-memory';
import { MemberNames } from '../suggest/member-name';
import { valueText } from '../suggest/value-text';
import { useViewSuggestionPreference } from '@nix/web-foundation/lib/suggestion-preferences';
import { UsualValueHint, UsualValuesSummary } from './usual-value-hint';
import { FormResults } from './form-results';
import { readKept, writeKept } from './form-keep';
import { reportFormValidity } from './form-validity';

const FORM_LAYOUT =
  'grid min-w-0 gap-6 @3xl/entry:grid-cols-[minmax(0,36rem)_minmax(0,18rem)] @3xl/entry:gap-8'; // design-token-exempt: the form's reading measure beside the added-entries column.

/**
 * The form view: schema inputs and formula results, with a choice to save each entry.
 *
 * The intake shape - a daily tracker whose entries are rows, an inventory log fed line by line.
 * Nothing here is new machinery: the fields are `PropertyInput`, the same control the property
 * panel and the list's cells draw, and saving uses the ordinary create every view offers. What
 * the kind adds is the arrangement - entry first, entries elsewhere - switchable beside the list
 * the submissions land in. ADR-0040 records the two decisions this kind rests on: a write surface
 * offered on the view axis, and required-ness as this form's own promise.
 *
 * **This view does not render children, so it takes only `resolveLoadState` from the chrome.**
 * The chrome's empty, filtered and truncated branches are statements about children this view
 * does not draw - an empty container is exactly what a fresh tracker looks like, and the form is
 * how it stops being empty. Loading and error still hold, from the shared module so they cannot
 * drift.
 *
 * **Required-ness is enforced here, and only here.** On create the server deliberately owes no
 * required value - `PropertyValidator.ValidateSupplied`'s own remark: a required property is a
 * statement about a finished item, not about a first keystroke - and ADR-0016 records the
 * consequence that nothing tells anyone an item is incomplete. This form is the first surface
 * that partially closes that gap, as its own submit-time promise rather than a relay of a server
 * rule; the other create paths (the list's quick add, a board's column create) still owe nothing.
 *
 * **Usual values are offered, not filled.** After each successful submit the choice fields' values
 * are remembered for this form in this browser (`form-memory.ts` says why that is the only
 * honest record of "this person's" submissions), and an empty choice field then shows "Your usual:
 * ..." with a button. The field stays empty until that button is pressed.
 */

export function FormView(props: ViewRendererProps): ReactNode {
  const { container, view } = props;

  // Once the container has been ready, a reload must not tear the form down: `create` reloads the
  // children on success, which flips `status` through 'loading' - and unmounting `EntryForm` then
  // would destroy the draft state mid-submit, so the success sentence, the cleared fields and the
  // returned focus would all act on a component that no longer exists. The loading panel is for
  // the first arrival only; after that, the form's own "Adding" line is the latency signal.
  const [hasBeenReady, setHasBeenReady] = useState(false);
  if (!hasBeenReady && container.status === 'ready') {
    setHasBeenReady(true);
  }

  const loadState = resolveLoadState(container, 'this form');
  if (loadState !== null && !(hasBeenReady && container.status === 'loading')) {
    return loadState;
  }

  return (
    <div className="@container/entry min-w-0">
      <EntryForm container={container} view={view} />
    </div>
  );
}

/** How the fields resolve: the shared column rule, with this view's answer for the gaps. */
function resolveFields(
  view: View,
  schema: EffectiveSchema | null,
): { offered: readonly PropertyDefinition[]; unavailable: readonly string[] } {
  const { keys, definitions } = resolveConfiguredColumns(view, schema);

  const offered: PropertyDefinition[] = [];
  const unavailable: string[] = [];

  for (const key of keys) {
    const definition = definitions.get(key);

    // A configured field the schema does not describe, or whose type this build has no control
    // for, cannot be offered as an input - there is nothing to type into. Named rather than
    // silently dropped, so a renamed property is a stated gap instead of a field that vanished.
    if (definition === undefined || !isKnownPropertyType(definition.type)) {
      unavailable.push(key);
      continue;
    }

    // A computed property is skipped rather than named as unavailable, and the difference is the
    // sentence a person reads. "Unavailable" is for a field that was meant to be an input and is
    // not one - a renamed property, a type this build cannot draw. A formula is working exactly as
    // declared and simply is not an input: a form writes children, and nothing writes a computed
    // value. Listing it would report a fault that does not exist.
    if (isComputedType(definition.type)) {
      continue;
    }

    offered.push(definition);
  }

  return { offered, unavailable };
}

function EntryForm({
  container,
  view,
}: {
  readonly container: ContainerData;
  readonly view: View;
}): ReactNode {
  const presentation = useContext(ZenPresentationContext);
  const compact = presentation?.collectionTools === false;
  const [title, setTitle] = useState('');
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [bag, setBag] = useState<Record<string, PropertyValue>>({});
  const [saveChoice, setSaveChoice] = useState<boolean | null>(null);
  const saveResponse = saveChoice ?? view.mode !== 'temporary';
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  /** The one sentence about the last submit: saved, blocked by required fields, or refused. */
  const [outcome, setOutcome] = useState<{
    kind: 'saved' | 'temporary' | 'blocked' | 'refused';
    text: string;
  } | null>(null);

  const [sending, setSending] = useState(false);

  /**
   * Counts successful submissions, and does two jobs: as a `key` on the fields it remounts every
   * control clean after a success - a draft a field held but never committed (an unparseable
   * number, a half-typed date) would otherwise survive under the "added" message, looking stored
   * when it was not - and it leaves the required check honest about what was actually sent.
   */
  const [submissions, setSubmissions] = useState(0);

  /** Bumped on a blocked submit, so the focus effect runs again even when the text is identical. */
  const [blockedAt, setBlockedAt] = useState(0);

  const undo = useUndo();
  const client = useOptionalApiClient();
  // Entries added in this sitting, shown beside the form so each add is confirmed where it happened.
  const [added, setAdded] = useState<
    readonly {
      id: string;
      title: string;
      values: Readonly<Record<string, PropertyValue>>;
      leaving: boolean;
    }[]
  >([]);
  // Fields held for the next entry; remembered on this device so a batch session survives a reload.
  const [kept, setKept] = useState<ReadonlySet<string>>(() => readKept(view.id));
  const titleRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);

  const { offered, unavailable } = resolveFields(view, container.schema);

  // The remembered habits, read once when the form mounts and again after each submission that
  // added to them - not per keystroke, since they cannot change in between. Without a workspace
  // (nothing to scope the memory to) there are none.
  const workspace = useOptionalWorkspace();
  const viewSuggestions = useViewSuggestionPreference((state) => state.setting);
  // The member list is read once for the whole form, and only when a field holds a person.
  const canName =
    useOptionalApiClient() !== null &&
    workspace !== null &&
    offered.some((definition) => definition.type === 'assignee');
  const [usual, setUsual] = useState<ReadonlyMap<string, UsualValue>>(() =>
    workspace === null || !saveResponse
      ? new Map()
      : usualValues(workspace.workspaceId, view.id, offered),
  );

  // Each field's wrapper, so a usual value that is used can hand focus to the control it filled -
  // the hint's button unmounts the moment it is pressed (WCAG 2.4.3).
  const fieldBoxes = useRef(new Map<string, HTMLDivElement>());
  function focusField(key: string | undefined): void {
    if (key === undefined) {
      return;
    }
    const box = fieldBoxes.current.get(key);
    const details = box?.closest('details');
    if (details !== null && details !== undefined) details.open = true;
    box?.querySelector<HTMLElement>('select, input, textarea, button')?.focus();
  }

  function pendingHabit(key: string): UsualValue | undefined {
    return saveResponse && bag[key] === undefined && viewSuggestions === 'on'
      ? usual.get(key)
      : undefined;
  }

  // Three or more waiting values become one summary line rather than a hint under every field.
  const pending = offered.flatMap((definition) => {
    const habit = pendingHabit(definition.key);
    return habit === undefined ? [] : [{ definition, habit }];
  });
  const summarise = pending.length >= 3;

  // A blocked submit whose sentence has not changed re-renders nothing, so a live region says
  // nothing the second time - focus is the feedback that works on every attempt, and it also
  // answers "which field" in a way the summary sentence deliberately does not.
  useEffect(() => {
    if (blockedAt === 0) {
      return;
    }
    const invalid = fieldsRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    invalid?.focus();
  }, [blockedAt]);

  // Focus returns to the title after the fields have remounted, not before: the success path
  // remounts them (the `submissions` key) to shed uncommitted drafts, so a focus call made inside
  // submit() would land on an input that is about to be unmounted and follow it to the body.
  useEffect(() => {
    if (submissions > 0) {
      titleRef.current?.focus();
    }
  }, [submissions]);

  function toggleKept(key: string): void {
    const next = new Set(kept);
    if (!next.delete(key)) next.add(key);
    setKept(next);
    writeKept(view.id, next);
  }

  /** Replaces the draft, and gives it back through Undo: a prefill or a clear must never cost typing. */
  function replaceDraft(
    label: string,
    nextTitle: string,
    nextBag: Record<string, PropertyValue>,
  ): void {
    const before = { title, bag };
    setTitle(nextTitle);
    setBag(nextBag);
    setFieldErrors({});
    setOutcome(null);
    setSubmissions((current) => current + 1);
    undo.push(label, () => {
      setTitle(before.title);
      setBag(before.bag);
      setSubmissions((current) => current + 1);
    });
  }

  const hasDraft = title.length > 0 || Object.keys(bag).length > 0;
  const shortcutHint = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘↵' : 'Ctrl+↵';

  /** An answer being corrected is no longer wrong, and neither is the sentence about it. */
  function clearFieldError(key: string): void {
    if (!(key in fieldErrors)) return;
    setFieldErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([entry]) => entry !== key)),
    );
    setOutcome(null);
  }

  function setValue(key: string, value: PropertyValue): void {
    setBag((current) => {
      if (value === null) {
        // Absent, not null: the create sends this bag verbatim, and an explicit null is a clear
        // instruction the merge contract acts on - meaningless for an item that does not exist.
        return Object.fromEntries(Object.entries(current).filter(([entry]) => entry !== key));
      }
      return { ...current, [key]: value };
    });
    clearFieldError(key);
  }

  async function submit(): Promise<void> {
    if (sending) {
      return;
    }
    if (!reportFormValidity(formRef.current)) return;

    // The form's own required check - see the header for whose rule this is and is not.
    const blockers: Record<string, string> = {};

    if (saveResponse && title.trim().length === 0) {
      blockers.title = 'An entry needs a title.';
    }

    for (const definition of offered) {
      // A checkbox is exempt from the check because unanswered and unchecked are indistinguishable
      // in the control; the bag is completed below instead, so what is sent still carries a value.
      if (!definition.required || definition.type === 'checkbox') {
        continue;
      }
      if (bag[definition.key] === undefined) {
        blockers[definition.key] = saveResponse
          ? 'Required before the entry is added.'
          : 'Required before calculating.';
      }
    }

    if (Object.keys(blockers).length > 0) {
      setFieldErrors(blockers);
      const count = Object.keys(blockers).length;
      setOutcome({
        kind: 'blocked',
        text: !saveResponse
          ? 'Some required inputs are still empty.'
          : count === 1
            ? 'The entry was not added: one field still needs a value.'
            : `The entry was not added: ${String(count)} fields still need values.`,
      });
      setBlockedAt((current) => current + 1);
      return;
    }

    // An untouched checkbox never commits, so its key is absent - but unchecked is a value, not
    // an absence ("true or false, never null" is the control's own contract), so the sent bag
    // says `false` explicitly rather than shipping the incomplete item this form promises not to.
    const sent: Record<string, PropertyValue> = { ...bag };
    for (const definition of offered) {
      if (definition.type === 'checkbox' && sent[definition.key] === undefined) {
        sent[definition.key] = false;
      }
    }

    setFieldErrors({});
    if (!saveResponse) {
      setBag(sent);
      setOutcome({ kind: 'temporary', text: 'Calculated here. No entry was saved.' });
      return;
    }
    setOutcome(null);
    setSending(true);

    try {
      const receipt: { id?: string } = {};
      let refused: Readonly<Record<string, readonly string[]>> = {};
      const refusal = await container.create(
        title.trim(),
        sent,
        (id) => {
          receipt.id = id;
        },
        (fields) => {
          refused = fields;
        },
      );

      if (refusal !== null) {
        const wrong = offered.filter((definition) => definition.key in refused);
        // Beside the inputs when they are all here; a field this form does not show needs the sentence.
        if (wrong.length > 0 && wrong.length === Object.keys(refused).length) {
          setFieldErrors(
            Object.fromEntries(wrong.map(({ key }) => [key, (refused[key] ?? []).join(' ')])),
          );
          setOutcome({
            kind: 'blocked',
            text: `The entry was not added. Check ${wrong.map(({ label }) => label).join(', ')}.`,
          });
          setBlockedAt((current) => current + 1);
          return;
        }
        setOutcome({ kind: 'refused', text: refusal });
        return;
      }

      // A clean slate for the next entry, with focus back at the top (via the effect above): the
      // whole point of the shape is the second submission.
      if (workspace !== null) {
        rememberSubmission(workspace.workspaceId, view.id, offered, sent);
        setUsual(usualValues(workspace.workspaceId, view.id, offered));
      }
      const label = title.trim();

      setTitle('');
      setBag(Object.fromEntries(Object.entries(sent).filter(([field]) => kept.has(field))));
      setSubmissions((current) => current + 1);
      setOutcome({ kind: 'saved', text: 'Entry added.' });
      const id = receipt.id;
      if (id !== undefined) {
        setAdded((current) => [{ id, title: label, values: sent, leaving: false }, ...current]);
        if (client !== null && workspace !== null) {
          const { workspaceId } = workspace;
          undo.push(`Added ${label}`, async () => {
            await client.execute(coreItems.deleteItem(workspaceId, id));
            notifyItemChildrenChanged(workspaceId, container.itemId, {
              removedItemIds: [id],
            });
            setAdded((current) =>
              current.map((entry) => (entry.id === id ? { ...entry, leaving: true } : entry)),
            );
            window.setTimeout(() => {
              setAdded((current) => current.filter((entry) => entry.id !== id));
            }, 150);
            titleRef.current?.focus();
          });
        }
      }
    } catch {
      setOutcome({
        kind: 'refused',
        text: 'The entry could not be sent. Check the connection and try again.',
      });
    } finally {
      setSending(false);
    }
  }

  // Typed properties commit on blur. Finish that render before submitting so the form's
  // submit handler sees the same answers as a click, even for a multiline input.
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || sending) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && fieldsRef.current?.contains(active)) {
        flushSync(() => {
          active.blur();
        });
      }
      form.requestSubmit();
    };
    form.addEventListener('keydown', onKeyDown);
    return () => {
      form.removeEventListener('keydown', onKeyDown);
    };
  }, [sending]);

  return (
    <div className={FORM_LAYOUT}>
      <form
        ref={formRef}
        aria-label={view.name}
        className="flex min-w-0 w-full max-w-xl flex-col gap-4 rounded-md border border-accent/20 bg-surface-raised bg-linear-to-b from-accent/8 to-transparent to-40% p-3 shadow-sm sm:p-4"
        // The form owns its validation - the per-field sentences below - and the design language
        // never shows browser default bubbles. Without this the controls' own `required` attributes
        // would block submission before the handler could say anything.
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <Checkbox
            label="Save this entry"
            checked={saveResponse}
            disabled={sending}
            onChange={(event) => {
              setSaveChoice(event.target.checked);
              setOutcome(null);
              setFieldErrors({});
            }}
          />
          <Text variant="note" tone="muted" className="wrap-anywhere">
            {saveResponse
              ? 'Saves a new entry inside this note.'
              : 'Answers stay in this view. Uploads and history are off.'}
          </Text>
        </div>
        <div ref={fieldsRef} key={submissions} className="flex flex-col gap-4">
          {saveResponse ? (
            <Field label="Title" required error={fieldErrors.title ?? null}>
              {(control) => (
                <Input
                  {...control}
                  ref={titleRef}
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    // Cleared on the keystroke that answers it, the same trigger every
                    // other field uses - one rule, not two.
                    clearFieldError('title');
                  }}
                />
              )}
            </Field>
          ) : null}

          {summarise ? (
            <UsualValuesSummary
              fieldLabels={pending.map(({ definition }) => definition.label)}
              onUseAll={() => {
                for (const { definition, habit } of pending) {
                  setValue(definition.key, habit.stored);
                }
                // The summary goes as soon as it is used; focus moves to the first field it filled.
                focusField(pending[0]?.definition.key);
              }}
            />
          ) : null}

          <MemberNames enabled={canName}>
            {(memberName) => {
              const field = (definition: PropertyDefinition): ReactNode => {
                const habit = summarise ? undefined : pendingHabit(definition.key);
                return (
                  <div
                    key={definition.key}
                    ref={(node) => {
                      if (node === null) {
                        fieldBoxes.current.delete(definition.key);
                      } else {
                        fieldBoxes.current.set(definition.key, node);
                      }
                    }}
                    className="flex flex-col gap-1"
                    onInput={() => {
                      // Typed fields commit on blur; the error goes as soon as typing starts.
                      clearFieldError(definition.key);
                    }}
                  >
                    <PropertyInput
                      item={{ title, properties: bag, parentId: container.itemId }}
                      property={definition}
                      density="panel"
                      error={fieldErrors[definition.key] ?? null}
                      allowInputStorage={saveResponse}
                      onCommit={(value) => {
                        setValue(definition.key, value);
                      }}
                    />
                    {saveResponse ? (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-pressed={kept.has(definition.key)}
                        aria-label={`Keep ${definition.label} for the next entry`}
                        className="self-start pointer-coarse:min-h-(--control-lg)"
                        onClick={() => {
                          toggleKept(definition.key);
                        }}
                      >
                        {kept.has(definition.key) ? 'Kept' : 'Keep'}
                      </Button>
                    ) : null}
                    {habit === undefined ? null : (
                      <UsualValueHint
                        fieldLabel={definition.label}
                        valueText={valueText(definition, habit.key, memberName)}
                        value={valueText(definition, habit.key, memberName)}
                        onUse={() => {
                          setValue(definition.key, habit.stored);
                          // The hint unmounts with its button; focus goes to the field it just filled.
                          focusField(definition.key);
                        }}
                      />
                    )}
                  </div>
                );
              };
              if (presentation === null) return offered.map(field);
              const required = offered.filter((definition) => definition.required);
              const optional = offered.filter((definition) => !definition.required);
              return (
                <>
                  {required.map(field)}
                  {optional.length === 0 ? null : (
                    <details
                      open={
                        !compact ||
                        !saveResponse ||
                        optionalOpen ||
                        optional.some((definition) => fieldErrors[definition.key])
                      }
                      onToggle={(event) => {
                        if (compact && saveResponse) setOptionalOpen(event.currentTarget.open);
                      }}
                      onInvalidCapture={(event) => {
                        event.currentTarget.open = true;
                      }}
                    >
                      <summary
                        className={
                          compact
                            ? 'mb-3 min-h-(--control-md) cursor-pointer pointer-coarse:min-h-(--control-lg)'
                            : 'hidden'
                        }
                      >
                        <Text as="span" variant="note" tone="muted">
                          More fields
                        </Text>
                      </summary>
                      <div className="flex flex-col gap-4">{optional.map(field)}</div>
                    </details>
                  )}
                </>
              );
            }}
          </MemberNames>
        </div>

        <FormResults properties={container.schema?.properties ?? []} values={bag} />

        {offered.length === 0 ? (
          <Text tone="muted">
            {saveResponse
              ? 'This one has no properties yet, so entries carry only a title. Add properties under Properties to build the form out.'
              : 'This form has no editable properties. Add properties under Properties to supply inputs.'}
          </Text>
        ) : null}

        {unavailable.length > 0 ? (
          <Text variant="note" tone="muted">
            {unavailable.length === 1
              ? `The configured field "${unavailable[0] ?? ''}" cannot be offered as an input here.`
              : `Some configured fields cannot be offered as inputs here: ${unavailable.join(', ')}.`}
          </Text>
        ) : null}

        {/* aria-disabled rather than disabled: disabling the focused element throws focus to the
          body, and each outcome decides where focus goes instead. The double-submit guard is the
          early return in submit(). */}
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 bg-surface-raised py-2 @3xl/entry:static @3xl/entry:py-0">
          <Button
            type="submit"
            aria-disabled={sending}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            {saveResponse ? 'Add entry' : 'Calculate'}
            <span aria-hidden="true" className="ms-2 pointer-coarse:hidden">
              <Text as="span" variant="caption" className="text-inherit">
                {shortcutHint}
              </Text>
            </span>
          </Button>
          {saveResponse && hasDraft ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                replaceDraft('Cleared the form', '', {});
              }}
            >
              Clear form
            </Button>
          ) : null}
          {!saveResponse ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setBag({});
                setTitle('');
                setFieldErrors({});
                setOutcome(null);
                setSubmissions((current) => current + 1);
              }}
            >
              Clear inputs
            </Button>
          ) : null}
        </div>

        {/* Two always-mounted regions, so an announcement fires the moment a sentence appears. The
          alert interrupts and is reserved for a refusal; saved, blocked and in-flight inform via
          status - the blocked summary informs rather than interrupts because focus (above) is
          what carries the interruption to the field itself. Not one region with a switched role,
          which assistive technology would not re-announce. */}
        <div
          className={
            outcome?.kind === 'refused' || outcome?.kind === 'blocked'
              ? 'rounded-md border border-divider p-3'
              : undefined
          }
        >
          <Text variant="bodySmall" role="alert" as="p">
            {outcome?.kind === 'refused' ? outcome.text : null}
          </Text>
          <Text variant="bodySmall" role="status" as="p">
            {sending ? 'Adding the entry.' : outcome?.kind === 'refused' ? null : outcome?.text}
          </Text>
        </div>
      </form>
      {added.length > 0 ? (
        <aside aria-label="Added this session" className="flex min-w-0 flex-col gap-2">
          <Text variant="note" tone="muted">
            Added ({String(added.length)})
          </Text>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {added.map((entry) => (
              <li
                key={entry.id}
                data-enter=""
                data-leave={entry.leaving ? '' : undefined}
                className="rounded-md border border-divider bg-view-row px-3 py-2"
              >
                <Text variant="bodySmall">{entry.title}</Text>
                {offered
                  .filter((definition) => entry.values[definition.key] !== undefined)
                  .slice(0, 3)
                  .map((definition) => (
                    <PropertyValueDisplay
                      key={definition.key}
                      item={{
                        title: entry.title,
                        properties: entry.values,
                        parentId: container.itemId,
                      }}
                      property={definition}
                    />
                  ))}
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={`Add another like ${entry.title}`}
                  className="pointer-coarse:min-h-(--control-lg)"
                  onClick={() => {
                    replaceDraft(`Prefilled from ${entry.title}`, entry.title, { ...entry.values });
                  }}
                >
                  Add another like this
                </Button>
              </li>
            ))}
          </ul>
        </aside>
      ) : null}
    </div>
  );
}
