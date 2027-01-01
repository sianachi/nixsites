import { draftStorageScope } from '@nix/web-foundation/lib/body-cache';
import { useCompactCollection } from '@nix/web-foundation/layout/zen-presentation';
import { Button, Checkbox, Text, useUndo } from '@nix/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { PropertyInput, isKnownPropertyType } from '@nix/web-collections/properties/property-input';
import type {
  FormBlock,
  PropertyValue,
  PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { resolveLoadState } from '../core/view-chrome';
import type { ViewRendererProps } from '../core/view-kinds';
import { isEmpty, resolveFlow } from './form-flow';
import { reportFormValidity } from './form-validity';
import { FormResults } from './form-results';
import { FormReview, countMissing } from './form-review';

function draftKey(viewId: string): string {
  return `nix:interactive-form-draft:${viewId}`;
}

function readDraft(viewId: string): Record<string, PropertyValue> {
  try {
    const raw = sessionStorage.getItem(draftKey(viewId));
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, PropertyValue>)
      : {};
  } catch {
    return {};
  }
}

function writeDraft(viewId: string, answers: Record<string, PropertyValue>): void {
  try {
    if (Object.keys(answers).length === 0) sessionStorage.removeItem(draftKey(viewId));
    else sessionStorage.setItem(draftKey(viewId), JSON.stringify(answers));
  } catch {
    // Storage can be blocked; the draft is a convenience.
  }
}

export function InteractiveFormView({ container, view }: ViewRendererProps): ReactNode {
  const compact = useCompactCollection();
  const form = view.interactiveForm;
  const undo = useUndo();
  const [draftScope] = useState(draftStorageScope);
  const draftId = draftScope + JSON.stringify([container.itemId, view.id]);
  const [initial] = useState(() => readDraft(draftId));
  const [restored, setRestored] = useState(() => Object.keys(initial).length > 0);
  const [answers, setAnswers] = useState<Record<string, PropertyValue>>(initial);
  const answersRef = useRef(answers);
  // Remounts the inputs when answers are cleared or restored, so they show the new values.
  const [generation, setGeneration] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pageIndex, setPageIndex] = useState(0);
  // Set while a page is edited from the review, so Continue goes straight back to it.
  const [fromReview, setFromReview] = useState(false);
  const [sending, setSending] = useState(false);
  const [completion, setCompletion] = useState<'saved' | 'temporary' | null>(null);
  const [saveChoice, setSaveChoice] = useState<boolean | null>(null);
  const saveResponse = saveChoice ?? view.mode !== 'temporary';
  // Temporary mode promises nothing is kept, so only saved responses keep a draft.
  useEffect(() => {
    writeDraft(draftId, saveResponse && completion === null ? answers : {});
  }, [draftId, saveResponse, completion, answers]);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [missing, setMissing] = useState<{ id: string; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const pageHeaderRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (completion !== null) pageHeaderRef.current?.focus();
  }, [completion]);

  const definitions = new Map(
    (container.schema?.properties ?? []).map((property) => [property.key, property]),
  );

  const loadState = resolveLoadState(container, 'this interactive form');
  if (loadState !== null) return loadState;
  if (form === null || form === undefined || form.pages.length === 0) {
    return (
      <Text tone="muted" className="wrap-anywhere">
        Configure this interactive form in Views before collecting responses.
      </Text>
    );
  }
  const definition = form;

  const flow = resolveFlow(definition.pages, answers);
  const visiblePages = flow.pages;
  const properties: Record<string, PropertyValue> = {};
  for (const block of visiblePages.flatMap((entry) => entry.blocks)) {
    if (
      block.kind === 'field' &&
      block.propertyKey !== null &&
      flow.answers[block.id] !== undefined
    ) {
      properties[block.propertyKey] = flow.answers[block.id] ?? null;
    }
  }
  const requiredBlocks = visiblePages
    .flatMap((entry) => entry.blocks)
    .filter((block) => block.kind === 'field' && block.required);
  const answeredCount = requiredBlocks.filter((block) => !isEmpty(flow.answers[block.id])).length;
  // One page needs no recap: the answers are already on screen. Several end on a review step.
  const hasReview = visiblePages.length > 1;
  const total = visiblePages.length + (hasReview ? 1 : 0);
  const step = Math.min(pageIndex, Math.max(0, total - 1));
  const reviewing = hasReview && step >= visiblePages.length;
  const page = visiblePages[Math.min(step, Math.max(0, visiblePages.length - 1))];
  const returning = fromReview && hasReview && !reviewing;

  if (completion !== null) {
    return (
      <section
        ref={pageHeaderRef}
        tabIndex={-1}
        aria-live="polite"
        className="flex min-w-0 w-full max-w-xl flex-col gap-2 rounded-md border border-divider bg-view-row p-3"
      >
        <Text variant="h3" as="h2" className="wrap-anywhere">
          {completion === 'saved' ? definition.confirmationTitle : 'Results ready'}
        </Text>
        <Text tone="muted" className="wrap-anywhere">
          {completion === 'saved'
            ? definition.confirmationMessage
            : 'No response was saved. These answers stay here until you leave or clear them.'}
        </Text>
        <FormResults properties={container.schema?.properties ?? []} values={properties} />
        {completion === 'temporary' ? (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => {
              setCompletion(null);
            }}
          >
            Edit answers
          </Button>
        ) : null}
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setAnswers({});
            answersRef.current = {};
            setGeneration((current) => current + 1);
            setPageIndex(0);
            setFromReview(false);
            setCompletion(null);
          }}
        >
          {completion === 'saved' ? 'Add another response' : 'Clear inputs and start again'}
        </Button>
      </section>
    );
  }

  if (page === undefined)
    return (
      <Text tone="muted" className="wrap-anywhere">
        No page currently matches these answers.
      </Text>
    );

  function setAll(next: Record<string, PropertyValue>): void {
    answersRef.current = next;
    setAnswers(next);
    setErrors({});
    setOutcome(null);
    setRestored(false);
    setGeneration((current) => current + 1);
  }

  function clearAnswers(): void {
    const previous = answersRef.current;
    if (Object.keys(previous).length === 0) return;
    setAll({});
    setPageIndex(0);
    // Answers typed after the clear win over the ones brought back.
    undo.push('Cleared your answers', () => {
      setAll({ ...previous, ...answersRef.current });
    });
  }

  function focusField(id: string): void {
    requestAnimationFrame(() => {
      const target = formRef.current?.querySelector<HTMLElement>(`[data-block="${id}"]`);
      const input = target?.querySelector<HTMLElement>('input, select, textarea') ?? target;
      // jsdom has no scrollIntoView, so it is checked rather than assumed.
      if (typeof input?.scrollIntoView === 'function') input.scrollIntoView({ block: 'center' });
      input?.focus();
    });
  }

  function validate(blocks: readonly FormBlock[]): boolean {
    if (!reportFormValidity(formRef.current)) return false;
    const currentAnswers = answersRef.current;
    const required = Object.fromEntries(
      blocks
        .filter(
          (candidate) =>
            candidate.kind === 'field' &&
            candidate.required &&
            isEmpty(currentAnswers[candidate.id]),
        )
        .map((candidate) => [candidate.id, 'This answer is required.']),
    );
    setErrors(required);
    if (Object.keys(required).length === 0) return true;
    setOutcome(
      `${String(Object.keys(required).length)} required ${
        Object.keys(required).length === 1 ? 'answer is' : 'answers are'
      } still empty: ${blocks
        .filter((block) => block.id in required)
        .map((block) => block.text)
        .join(', ')}.`,
    );
    const firstMissing = blocks.find((block) => block.id in required);
    if (firstMissing !== undefined) {
      setMissing({ id: firstMissing.id, text: firstMissing.text });
      goToField(firstMissing.id);
    }
    return false;
  }

  /** Steps to the page that holds the block, then focuses it. */
  function goToField(id: string): void {
    const index = visiblePages.findIndex((entry) => entry.blocks.some((block) => block.id === id));
    if (index >= 0 && index !== step) {
      if (reviewing) setFromReview(true);
      setPageIndex(index);
    }
    focusField(id);
  }

  function goNext(): void {
    if (!validate(page?.blocks ?? [])) return;
    setPageIndex(returning || step >= visiblePages.length - 1 ? visiblePages.length : step + 1);
    setFromReview(false);
    setOutcome(null);
    setMissing(null);
  }

  async function finish(): Promise<void> {
    // `aria-disabled` on the submit button below is a hint, not a lock - it does not stop a second
    // Enter or a second tap from reaching this handler, and without this guard both would race to
    // `container.create` and leave two responses where the reader asked for one. `form-view.tsx`
    // guards the same way for the same reason.
    if (sending) return;

    const currentAnswers = answersRef.current;
    const flow = resolveFlow(definition.pages, currentAnswers);
    const shownBlocks = flow.pages.flatMap((entry) => entry.blocks);
    if (!validate(shownBlocks)) return;
    setMissing(null);

    if (!saveResponse) {
      setOutcome(null);
      setCompletion('temporary');
      return;
    }

    const properties: Record<string, PropertyValue> = {};
    for (const block of shownBlocks) {
      if (
        block.kind === 'field' &&
        block.propertyKey !== null &&
        flow.answers[block.id] !== undefined
      ) {
        properties[block.propertyKey] = flow.answers[block.id] ?? null;
      }
    }
    const titleBlock = visiblePages
      .flatMap((entry) => entry.blocks)
      .find((block) => block.id === definition.titleFieldBlockId);
    const title =
      definition.titleMode === 'field' && titleBlock !== undefined
        ? String(flow.answers[titleBlock.id] ?? '').trim()
        : `${view.name} — ${new Date().toISOString()}`;

    setSending(true);
    setOutcome(null);
    try {
      const refusal = await container.create(title || `${view.name} response`, properties);
      if (refusal !== null) {
        setOutcome(refusal);
        return;
      }
      setCompletion('saved');
    } catch {
      setOutcome('The response could not be sent. Check the connection and try again.');
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      ref={formRef}
      aria-label={view.name}
      className="flex min-w-0 w-full max-w-xl flex-col gap-5 rounded-md border border-accent/20 bg-surface-raised bg-linear-to-b from-accent/8 to-transparent to-40% p-3 shadow-sm sm:p-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (reviewing || !hasReview) void finish();
        else goNext();
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <Checkbox
          label="Save this response"
          checked={saveResponse}
          disabled={sending}
          onChange={(event) => {
            setSaveChoice(event.target.checked);
            setOutcome(null);
          }}
        />
        <Text variant="note" tone="muted" className="wrap-anywhere">
          {saveResponse
            ? 'Saves a new entry inside this note.'
            : 'Answers stay in this view. Uploads and history are off.'}
        </Text>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        {hasReview ? (
          <Text as="p" variant="caption" tone="muted">
            {reviewing ? 'Review' : `Page ${String(step + 1)} of ${String(visiblePages.length)}`}
          </Text>
        ) : null}
        <Text as="p" variant="caption" tone="muted" role="status">
          {restored ? 'Draft restored. ' : ''}
          {requiredBlocks.length === 0
            ? 'No required answers.'
            : `${String(answeredCount)} of ${String(requiredBlocks.length)} required answered`}
        </Text>
        {compact || requiredBlocks.length === 0 ? null : (
          <progress
            aria-label="Required answers"
            className="h-1.5 w-full"
            max={requiredBlocks.length}
            value={answeredCount}
          />
        )}
      </div>

      {reviewing ? (
        <section aria-label="Review your answers" className="flex min-w-0 flex-col gap-3">
          <header className="flex min-w-0 flex-col gap-1 border-b border-divider pb-2">
            <Text variant="h3" as="h2">
              Review your answers
            </Text>
            <Text tone="muted" className="wrap-anywhere">
              {countMissing(visiblePages, flow.answers) === 0
                ? 'Check everything, then send. Nothing is sent until you do.'
                : `${String(countMissing(visiblePages, flow.answers))} required ${countMissing(visiblePages, flow.answers) === 1 ? 'answer is' : 'answers are'} still empty.`}
            </Text>
          </header>
          <FormReview
            pages={visiblePages}
            answers={flow.answers}
            onEdit={(index) => {
              setErrors({});
              setOutcome(null);
              setMissing(null);
              setFromReview(true);
              setPageIndex(index);
            }}
          />
        </section>
      ) : (
        <section
          key={page.id}
          aria-labelledby={`form-page-${page.id}`}
          className="flex min-w-0 flex-col gap-4"
        >
          <header className="flex min-w-0 flex-col gap-1 border-b border-divider pb-2">
            <Text variant="h3" as="h2" id={`form-page-${page.id}`} className="wrap-anywhere">
              {page.title}
            </Text>
            {page.description === null ? null : (
              <Text tone="muted" className="wrap-anywhere">
                {page.description}
              </Text>
            )}
          </header>
          {page.blocks.map((block) => (
            <div key={`${block.id}:${String(generation)}`} data-block={block.id} data-enter="">
              <InteractiveBlock
                block={block}
                definition={
                  block.propertyKey === null ? undefined : definitions.get(block.propertyKey)
                }
                value={answers[block.id]}
                error={errors[block.id] ?? null}
                allowInputStorage={saveResponse}
                parentId={container.itemId}
                onValue={(value) => {
                  const next = { ...answersRef.current, [block.id]: value };
                  answersRef.current = next;
                  setAnswers(next);
                  setRestored(false);
                  const remaining = Object.fromEntries(
                    Object.entries(errors).filter(([id]) => id !== block.id),
                  );
                  setErrors(remaining);
                  // The "still empty" alert goes once the last missing answer is given.
                  if (missing !== null && Object.keys(remaining).length === 0) {
                    setOutcome(null);
                    setMissing(null);
                  }
                }}
              />
            </div>
          ))}
        </section>
      )}

      {outcome === null ? null : (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md border border-divider bg-view-row p-3"
        >
          <Text variant="bodySmall" className="min-w-0 flex-1 wrap-anywhere">
            {outcome}
          </Text>
          {missing === null ? null : (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                goToField(missing.id);
              }}
            >
              Go to {missing.text}
            </Button>
          )}
        </div>
      )}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-divider bg-surface-raised py-2">
        {step === 0 ? null : (
          <Button
            type="button"
            variant="secondary"
            disabled={sending}
            onClick={() => {
              setFromReview(false);
              setPageIndex(step - 1);
            }}
          >
            Back
          </Button>
        )}
        <Button type="submit" aria-disabled={sending}>
          {sending ? (
            <>
              <span
                aria-hidden
                className="mr-2 inline-block size-3 animate-spin rounded-full border-2 border-current border-r-transparent"
              />
              Sending…
            </>
          ) : reviewing || !hasReview ? (
            saveResponse ? (
              'Send response'
            ) : (
              'Show results'
            )
          ) : returning ? (
            'Back to review'
          ) : step >= visiblePages.length - 1 ? (
            'Review answers'
          ) : (
            'Continue'
          )}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={sending || Object.keys(answers).length === 0}
          onClick={clearAnswers}
        >
          Clear answers
        </Button>
      </div>
    </form>
  );
}

function InteractiveBlock({
  block,
  definition,
  value,
  error,
  allowInputStorage,
  parentId,
  onValue,
}: {
  readonly block: FormBlock;
  readonly definition: PropertyDefinition | undefined;
  readonly parentId: string | null;
  readonly value: PropertyValue | undefined;
  readonly error: string | null;
  readonly allowInputStorage: boolean;
  readonly onValue: (value: PropertyValue) => void;
}): ReactNode {
  if (block.kind === 'heading')
    return (
      <Text variant="h4" as="h3" className="wrap-anywhere">
        {block.text}
      </Text>
    );
  if (block.kind === 'paragraph')
    return (
      <Text tone="muted" className="wrap-anywhere">
        {block.text}
      </Text>
    );
  if (definition === undefined || !isKnownPropertyType(definition.type)) {
    return <Text role="alert">“{block.text}” refers to a field that is no longer available.</Text>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <PropertyInput
        item={{
          parentId,
          title: '',
          properties: value === undefined ? {} : { [definition.key]: value },
        }}
        property={{ ...definition, label: block.text, required: block.required }}
        error={error}
        allowInputStorage={allowInputStorage}
        onCommit={onValue}
      />
      {block.help === null ? null : (
        <Text variant="note" tone="muted">
          {block.help}
        </Text>
      )}
    </div>
  );
}
