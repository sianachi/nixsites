import { Button, Text } from '@nix/ui';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';

import { isCanceledError, isNixApiError } from '@nix/api-client';

import { draftStorageScope } from '@nix/web-foundation/lib/body-cache';
import { browserSessionStorage, browserStorage } from '@nix/web-foundation/lib/browser-storage';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { PropertyInput, isKnownPropertyType } from '@nix/web-collections/properties/property-input';
import { type PropertyValue } from '@nix/web-collections/core/container-model';
import { isEmpty, resolveFlow } from '@nix/web-views/form/form-flow';
import { reportFormValidity } from '@nix/web-views/form/form-validity';
import { FormReview, countMissing, showAnswer } from '@nix/web-views/form/form-review';
import { ErrorPanel, LoadingPanel } from '@nix/web-foundation/components/states/status-panels';
import { claimZenSurface, toggleZenMode, useZenActive } from '@nix/web-foundation/lib/zen-mode';
import {
  publicFormByToken,
  submitPublicForm,
  type PublicForm,
  type PublicFormPage as PublicFormPageContract,
} from './public-form-api';

const SENT_GRID = 'm-0 grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(0,14rem)_1fr]'; // design-token-exempt: the question column's cap in the sent summary, so long questions wrap instead of crowding answers.

const WIDE_TYPES = ['long_text', 'multi_select', 'checkbox'];

// An anonymous visitor has no stable account to prove ownership on a later visit.
function formDraft(token: string) {
  const scope = draftStorageScope();
  return {
    key: `nix.public-form.${scope}${token}`,
    storage: scope === '' ? browserSessionStorage() : browserStorage(),
    anonymous: scope === '',
  };
}

type FormDraft = ReturnType<typeof formDraft>;

// Reads back only what this visitor typed: known field ids with plain values, nothing else.
function readDraft(
  draft: FormDraft,
  allowed: ReadonlySet<string>,
): { answers: Record<string, PropertyValue>; page: number } | null {
  try {
    const raw: unknown = JSON.parse(draft.storage?.getItem(draft.key) ?? 'null');
    if (typeof raw !== 'object' || raw === null || !('answers' in raw)) return null;
    const { answers: stored, page } = raw as { answers: unknown; page?: unknown };
    if (typeof stored !== 'object' || stored === null) return null;
    const answers: Record<string, PropertyValue> = {};
    for (const [id, value] of Object.entries(stored)) {
      const plain =
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        (Array.isArray(value) && value.every((entry) => typeof entry === 'string'));
      if (allowed.has(id) && plain) answers[id] = value as PropertyValue;
    }
    return {
      answers,
      page: typeof page === 'number' && Number.isInteger(page) && page > 0 ? page : 0,
    };
  } catch {
    return null;
  }
}

function writeDraft(
  draft: FormDraft,
  answers: Record<string, PropertyValue>,
  page: number,
): boolean {
  try {
    if (!draft.storage) return false;
    if (Object.keys(answers).length === 0) draft.storage.removeItem(draft.key);
    else draft.storage.setItem(draft.key, JSON.stringify({ answers, page }));
    return true;
  } catch {
    return false;
  }
}

function clearDraft(draft: FormDraft): void {
  try {
    draft.storage?.removeItem(draft.key);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

export function PublicFormPage(): ReactNode {
  const { token = '' } = useParams();
  // This public route can mount before the session cookie is checked. Never restore
  // another visitor's answers during that check or keep them in memory across accounts.
  const owner = useSessionStore(
    (state) =>
      state.profile?.subject ??
      (state.status === 'unknown' || state.status === 'authenticating' ? undefined : null),
  );
  if (owner === undefined)
    return (
      <PublicFrame framed={false}>
        <LoadingPanel label="the form" />
      </PublicFrame>
    );
  return <PublicFormResponse key={JSON.stringify([owner, token])} token={token} />;
}

function PublicFormResponse({ token }: { readonly token: string }): ReactNode {
  useLayoutEffect(claimZenSurface, []);
  const zen = useZenActive();
  const client = useApiClient();
  const [draftStore] = useState(() => formDraft(token));
  const draftLocation = draftStore.anonymous ? 'in this tab' : 'on this device';
  const [form, setForm] = useState<PublicForm | null>(null);
  const [failed, setFailed] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  // Set while someone edits a page from the review, so Continue goes straight back to it.
  const [fromReview, setFromReview] = useState(false);
  const [answers, setAnswers] = useState<Record<string, PropertyValue>>({});
  const answersRef = useRef(answers);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [complete, setComplete] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saved, setSaved] = useState<boolean>();
  const [editing, setEditing] = useState(false);
  const [restored, setRestored] = useState(false);
  const [sent, setSent] = useState<{
    at: string;
    rows: readonly (readonly [string, string])[];
  } | null>(null);
  const pendingSubmit = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const pageHeaderRef = useRef<HTMLElement>(null);

  useEffect(() => {
    pageHeaderRef.current?.focus();
  }, [pageIndex, complete]);

  useEffect(() => {
    const controller = new AbortController();
    void client
      .query(publicFormByToken(token), { signal: controller.signal, forceRefresh: true })
      .then((loaded) => {
        const draft = readDraft(draftStore, new Set(loaded.fields.map((field) => field.blockId)));
        if (draft !== null && Object.keys(draft.answers).length > 0) {
          answersRef.current = draft.answers;
          setAnswers(draft.answers);
          setPageIndex(draft.page);
          setRestored(true);
          setSaved(true);
        }
        setForm(loaded);
      })
      .catch((reason: unknown) => {
        if (!isCanceledError(reason)) setFailed(true);
      });
    return () => {
      controller.abort();
      pendingSubmit.current?.abort();
    };
  }, [client, token, draftStore]);

  function changePage(index: number): void {
    setPageIndex(index);
    const latest = answersRef.current;
    if (Object.keys(latest).length > 0) setSaved(writeDraft(draftStore, latest, index));
  }

  const fields = new Map((form?.fields ?? []).map((field) => [field.blockId, field]));

  if (failed) {
    return (
      <PublicFrame framed={false}>
        <ErrorPanel
          title="This form is unavailable"
          detail="The link may have expired or been revoked. Ask the sender for a new link."
        />
      </PublicFrame>
    );
  }
  if (form === null)
    return (
      <PublicFrame framed={false}>
        <LoadingPanel label="the form" />
      </PublicFrame>
    );
  if (complete) {
    return (
      <PublicFrame>
        <section
          ref={pageHeaderRef}
          tabIndex={-1}
          aria-live="polite"
          className="flex flex-col gap-2"
        >
          <SentTick />
          <Text variant="h3" as="h1" className="wrap-anywhere">
            {form.form.confirmationTitle}
          </Text>
          <Text tone="muted" className="wrap-anywhere">
            {form.form.confirmationMessage}
          </Text>
          {sent === null ? null : (
            <>
              <Text variant="note" tone="muted">
                Sent {sent.at}. Your response was received; you can close this page.
              </Text>
              {sent.rows.length === 0 ? null : (
                <>
                  <Text variant="h3" as="h2">
                    What you sent
                  </Text>
                  <dl className={SENT_GRID}>
                    {sent.rows.map(([question, answer]) => (
                      <Fragment key={question}>
                        <Text as="dt" variant="caption" tone="muted">
                          {question}
                        </Text>
                        <dd className="m-0 mb-2 wrap-anywhere sm:mb-0">{answer}</dd>
                      </Fragment>
                    ))}
                  </dl>
                </>
              )}
            </>
          )}
        </section>
      </PublicFrame>
    );
  }

  const flow = resolveFlow(form.form.pages, answers);
  const pages = flow.pages;
  // One page needs no recap: the answers are already on screen. Several end on a review step.
  const hasReview = pages.length > 1;
  const total = pages.length + (hasReview ? 1 : 0);
  const step = Math.min(pageIndex, total - 1);
  const reviewing = hasReview && step >= pages.length;
  const page = pages[Math.min(step, Math.max(0, pages.length - 1))];
  if (page === undefined)
    return (
      <PublicFrame>
        <Text tone="muted" className="wrap-anywhere">
          No questions are available.
        </Text>
      </PublicFrame>
    );
  const blocks = page.blocks;
  const current = pages.indexOf(page);
  const last = current >= pages.length - 1;
  const returning = fromReview && hasReview && !reviewing;
  const missingHere = blocks.filter((block) => block.id in errors);
  const missingElsewhere = pages
    .map((candidate, index) =>
      index !== current && candidate.blocks.some((b) => b.id in errors) ? index + 1 : 0,
    )
    .filter((number) => number > 0);

  function jumpTo(blockId: string): void {
    const wrapper = Array.from(
      formRef.current?.querySelectorAll<HTMLElement>('[data-block]') ?? [],
    ).find((element) => element.dataset.block === blockId);
    wrapper?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
  }

  function validate(candidates: readonly PublicFormPageContract['blocks'][number][]): boolean {
    if (!reportFormValidity(formRef.current)) return false;
    const currentAnswers = answersRef.current;
    const next = Object.fromEntries(
      candidates
        .filter(
          (block) => block.kind === 'field' && block.required && isEmpty(currentAnswers[block.id]),
        )
        .map((block) => [block.id, 'This answer is required.']),
    );
    setErrors(next);
    if (Object.keys(next).length === 0) return true;
    const firstMissingPage = pages.findIndex((candidate) =>
      candidate.blocks.some((block) => block.id in next),
    );
    if (firstMissingPage >= 0) {
      if (reviewing) setFromReview(true);
      changePage(firstMissingPage);
    }
    requestAnimationFrame(() =>
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
    );
    return false;
  }

  async function submit(): Promise<void> {
    if (form === null || pendingSubmit.current !== null) return;
    const currentAnswers = answersRef.current;
    const flow = resolveFlow(form.form.pages, currentAnswers);
    const shown = flow.pages.flatMap((candidate) => candidate.blocks);
    if (!validate(shown)) return;
    const controller = new AbortController();
    pendingSubmit.current = controller;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await client.execute(submitPublicForm(token, flow.answers), { signal: controller.signal });
      setSent({
        at: new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }),
        rows: shown.flatMap((block) => {
          const value = flow.answers[block.id];
          return block.kind !== 'field'
            ? []
            : [
                [
                  block.text,
                  value === undefined || isEmpty(value) ? 'Unanswered' : showAnswer(value),
                ] as const,
              ];
        }),
      });
      clearDraft(draftStore);
      setComplete(true);
    } catch (reason) {
      if (!isCanceledError(reason)) {
        setSubmitError(
          isNixApiError(reason) && reason.detail
            ? reason.detail
            : 'The response could not be sent. Your answers are still here. Check the connection and try again.',
        );
      }
    } finally {
      if (pendingSubmit.current === controller) pendingSubmit.current = null;
      setSubmitting(false);
    }
  }

  return (
    <PublicFrame>
      <form
        ref={formRef}
        aria-label={form.name}
        className="flex min-w-0 flex-col gap-5"
        noValidate
        onChange={(event) => {
          // Text fields keep a local draft until blur. An earlier saved answer no
          // longer describes what is visible while a newer value is being typed.
          const field = event.target;
          if (
            field instanceof HTMLTextAreaElement ||
            (field instanceof HTMLInputElement &&
              ['text', 'url', 'number', 'email'].includes(field.type))
          )
            setEditing(true);
        }}
        onBlur={() => {
          setEditing(false);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (reviewing || (!hasReview && last)) void submit();
          else if (validate(blocks)) {
            changePage(returning || last ? pages.length : current + 1);
            setFromReview(false);
          }
        }}
      >
        <header
          ref={pageHeaderRef}
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-1 border-b border-divider pb-3"
        >
          <Text variant="caption" tone="muted">
            {zen ? null : `${form.name} · `}Step {String(step + 1)} of {String(total)}
          </Text>
          <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-divider">
            <div
              data-testid="form-progress"
              className="h-full bg-accent-fill transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${String(((step + 1) / total) * 100)}%` }} // design-token-exempt: a progress bar's fill is a runtime ratio, not a design-scale value.
            />
          </div>
          <Text variant="h3" as="h1" className={zen ? 'sr-only' : 'wrap-anywhere'}>
            {reviewing ? 'Review your answers' : page.title}
          </Text>
          {reviewing ? (
            <Text tone="muted" className={zen ? 'sr-only' : 'wrap-anywhere'}>
              {countMissing(pages, flow.answers) === 0
                ? 'Check everything, then send. Nothing is sent until you do.'
                : `${String(countMissing(pages, flow.answers))} required ${countMissing(pages, flow.answers) === 1 ? 'answer is' : 'answers are'} still empty.`}
            </Text>
          ) : page.description === null ? null : (
            <Text tone="muted" className={zen ? 'sr-only' : 'wrap-anywhere'}>
              {page.description}
            </Text>
          )}
          {restored && !reviewing && current === 0 && missingHere.length === 0 ? (
            <Text variant="note" tone="muted">
              We kept your earlier answers {draftLocation}.
            </Text>
          ) : null}
        </header>
        {reviewing ? (
          <FormReview
            pages={pages}
            answers={flow.answers}
            onEdit={(index) => {
              setErrors({});
              setSubmitError(null);
              setFromReview(true);
              changePage(index);
            }}
          />
        ) : (
          <>
            <div role="alert">
              {missingHere.length === 0 && missingElsewhere.length === 0 ? null : (
                <div className="rounded-md border border-danger p-3">
                  {missingHere.length === 0 ? null : (
                    <>
                      <Text variant="bodySmall" className="block font-semibold">
                        {missingHere.length === 1
                          ? '1 answer needs your attention'
                          : `${String(missingHere.length)} answers need your attention`}
                      </Text>
                      <ul className="m-0 list-disc pl-5">
                        {missingHere.map((block) => (
                          <li key={block.id}>
                            <button
                              type="button"
                              className="min-h-11 text-left underline wrap-anywhere"
                              onClick={() => {
                                jumpTo(block.id);
                              }}
                            >
                              {block.kind === 'field' ? block.text : ''}: {errors[block.id]}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {missingElsewhere.length === 0 ? null : (
                    <Text variant="bodySmall" className="block">
                      Also needs an answer on page {missingElsewhere.join(', ')}.
                    </Text>
                  )}
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {blocks.map((block) => {
                if (block.kind === 'heading')
                  return (
                    <Text
                      key={block.id}
                      variant="h3"
                      as="h2"
                      className="wrap-anywhere md:col-span-full"
                    >
                      {block.text}
                    </Text>
                  );
                if (block.kind === 'paragraph')
                  return (
                    <Text key={block.id} tone="muted" className="wrap-anywhere md:col-span-full">
                      {block.text}
                    </Text>
                  );
                const field = fields.get(block.id);
                if (field === undefined || !isKnownPropertyType(field.type)) return null;
                return (
                  <div
                    key={block.id}
                    data-block={block.id}
                    className={`flex min-w-0 flex-col gap-1${WIDE_TYPES.includes(field.type) ? ' md:col-span-full' : ''}`}
                  >
                    <PropertyInput
                      item={{
                        title: '',
                        properties:
                          answers[block.id] === undefined ? {} : { [block.id]: answers[block.id] },
                      }}
                      property={{
                        key: block.id,
                        label: block.text,
                        type: field.type,
                        options: field.options,
                        required: block.required,
                      }}
                      error={errors[block.id] ?? null}
                      onCommit={(value) => {
                        const next = { ...answersRef.current, [block.id]: value };
                        answersRef.current = next;
                        setAnswers(next);
                        setEditing(false);
                        setSaved(writeDraft(draftStore, next, pageIndex));
                        setErrors((current) =>
                          Object.fromEntries(
                            Object.entries(current).filter(([id]) => id !== block.id),
                          ),
                        );
                      }}
                    />
                    {block.help === null ? null : (
                      <Text variant="note" tone="muted">
                        {block.help}
                      </Text>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
        {/* Kept off-screen from people, present for unsophisticated form bots. */}
        <input
          name="website"
          tabIndex={-1}
          autoComplete="off"
          className="hidden"
          aria-hidden="true"
        />
        <div role="alert">
          {submitError === null ? null : (
            <Text variant="bodySmall" className="block rounded-md border border-divider p-3">
              {submitError}
            </Text>
          )}
        </div>
        <div className="sticky bottom-0 z-10 -mx-3 flex flex-col gap-1.5 border-t border-divider bg-background px-3 py-2 sm:-mx-6 sm:px-6">
          <div className="flex flex-wrap justify-between gap-2">
            {step === 0 ? (
              <span />
            ) : (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setErrors({});
                  setSubmitError(null);
                  setFromReview(false);
                  changePage(step - 1);
                }}
              >
                Back
              </Button>
            )}
            <Button type="submit" aria-disabled={submitting} className="min-w-36">
              {submitting ? (
                <>
                  <span
                    aria-hidden="true"
                    className="mr-2 inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none"
                  />
                  Sending…
                </>
              ) : reviewing || (!hasReview && last) ? (
                submitError === null ? (
                  'Send response'
                ) : (
                  'Try again'
                )
              ) : returning ? (
                'Back to review'
              ) : last ? (
                'Review answers'
              ) : (
                'Continue'
              )}
            </Button>
          </div>
          <Text variant="note" tone="muted" className="text-right" aria-live="polite">
            {!reviewing && blocks.some((block) => block.kind === 'field' && block.required)
              ? '* required · '
              : ''}
            {editing
              ? `Leave the field to save this answer ${draftLocation}.`
              : saved === true
                ? `Draft saved ${draftLocation}.`
                : saved === false
                  ? 'Your latest answers are only in this tab. Keep it open.'
                  : `Drafts are saved ${draftLocation} when storage is available.`}
          </Text>
          {saved === false && !editing ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setSaved(writeDraft(draftStore, answersRef.current, pageIndex));
              }}
            >
              Retry saving draft
            </Button>
          ) : null}
        </div>
      </form>
    </PublicFrame>
  );
}

function PublicFrame({
  children,
  framed = true,
}: {
  readonly children: ReactNode;
  readonly framed?: boolean;
}): ReactNode {
  const zen = useZenActive();
  return (
    <main className="mx-auto flex min-h-dvh min-w-0 w-full max-w-2xl lg:max-w-4xl flex-col gap-3 px-2 py-4 sm:justify-center sm:px-5 sm:py-8">
      {framed ? (
        <Button variant="subtle" className="self-end" onClick={toggleZenMode} aria-pressed={zen}>
          {zen ? 'Exit Zen' : 'Enter Zen'}
        </Button>
      ) : null}
      <section
        className={framed ? 'min-w-0 rounded-md border border-divider p-3 sm:p-6' : 'min-w-0'}
      >
        {children}
      </section>
    </main>
  );
}

function SentTick(): ReactNode {
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setDrawn(true);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <svg viewBox="0 0 56 56" aria-hidden="true" className="size-14 text-accent">
      {['M28 3a25 25 0 1 1 0 50a25 25 0 1 1 0-50', 'M16 29l8 8 16-17'].map((d) => (
        <path
          key={d}
          d={d}
          pathLength={1}
          fill="none"
          stroke="currentColor"
          strokeWidth={3}
          strokeDasharray={1}
          strokeDashoffset={drawn ? 0 : 1}
          className="transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
        />
      ))}
    </svg>
  );
}
