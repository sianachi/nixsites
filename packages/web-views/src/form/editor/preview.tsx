import { Button, Text } from '@nix/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { PropertyInput, isKnownPropertyType } from '@nix/web-collections/properties/property-input';
import type {
  InteractiveFormDefinition,
  PropertyDefinition,
  PropertyValue,
} from '@nix/web-collections/core/container-model';
import { isEmpty, resolveFlow } from '../form-flow';
import { FormReview, countMissing } from '../form-review';

export function InteractiveFormRespondentPreview({
  form,
  schema,
}: {
  readonly form: InteractiveFormDefinition;
  readonly schema: readonly PropertyDefinition[];
}): ReactNode {
  const [pageIndex, setPageIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, PropertyValue>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [complete, setComplete] = useState(false);
  // Set while a page is edited from the review, so Continue goes straight back to it.
  const [fromReview, setFromReview] = useState(false);
  const previewRef = useRef<HTMLElement>(null);

  useEffect(() => {
    previewRef.current?.focus();
  }, [pageIndex, complete]);

  const flow = resolveFlow(form.pages, answers);
  const pages = flow.pages;
  const hasReview = pages.length > 1;
  const total = pages.length + (hasReview ? 1 : 0);
  const step = Math.min(pageIndex, total - 1);
  const reviewing = hasReview && step >= pages.length;
  const page = pages[Math.min(step, Math.max(0, pages.length - 1))];

  if (complete) {
    return (
      <aside
        ref={previewRef}
        tabIndex={-1}
        aria-label="Form preview"
        className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-background p-3"
      >
        <Text variant="h3" as="h3" className="wrap-anywhere">
          {form.confirmationTitle}
        </Text>
        <Text tone="muted" className="wrap-anywhere">
          {form.confirmationMessage}
        </Text>
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setComplete(false);
            setPageIndex(0);
          }}
        >
          Preview again
        </Button>
      </aside>
    );
  }

  if (page === undefined) {
    return (
      <aside aria-label="Form preview" className="border border-divider bg-background p-4">
        <Text tone="muted" className="wrap-anywhere">
          No page is currently visible.
        </Text>
      </aside>
    );
  }

  const blocks = page.blocks;
  const last = step >= pages.length - 1;
  function advance(): void {
    if (reviewing) {
      setComplete(true);
      return;
    }
    const missing = Object.fromEntries(
      blocks
        .filter((block) => block.kind === 'field' && block.required && isEmpty(answers[block.id]))
        .map((block) => [block.id, 'This answer is required.']),
    );
    setErrors(missing);
    if (Object.keys(missing).length > 0) {
      requestAnimationFrame(() =>
        previewRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    if (!hasReview && last) setComplete(true);
    else setPageIndex(fromReview || last ? pages.length : step + 1);
    setFromReview(false);
  }

  return (
    <aside
      ref={previewRef}
      tabIndex={-1}
      aria-label="Form preview"
      className="flex min-w-0 flex-col gap-4 rounded-md border border-divider bg-background p-3"
    >
      <header className="flex flex-col gap-1 border-b border-divider pb-3">
        <Text variant="caption" tone="muted">
          Page {String(step + 1)} of {String(total)}
        </Text>
        <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-divider">
          <div
            className="h-full bg-accent-fill transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: `${String(((step + 1) / total) * 100)}%` }} // design-token-exempt: a progress bar's fill is a runtime ratio, not a design-scale value.
          />
        </div>
        <Text variant="h3" as="h3" className="wrap-anywhere">
          {reviewing ? 'Review your answers' : page.title}
        </Text>
        {reviewing ? (
          <Text tone="muted" className="wrap-anywhere">
            {countMissing(pages, flow.answers) === 0
              ? 'Check everything, then send. Nothing is sent until you do.'
              : `${String(countMissing(pages, flow.answers))} required answers are still empty.`}
          </Text>
        ) : page.description === null ? null : (
          <Text tone="muted" className="wrap-anywhere">
            {page.description}
          </Text>
        )}
      </header>
      {reviewing ? (
        <FormReview
          pages={pages}
          answers={flow.answers}
          onEdit={(index) => {
            setErrors({});
            setFromReview(true);
            setPageIndex(index);
          }}
        />
      ) : null}
      {(reviewing ? [] : blocks).map((block) => {
        if (block.kind === 'heading')
          return (
            <Text key={block.id} variant="h4" as="h4" className="wrap-anywhere">
              {block.text}
            </Text>
          );
        if (block.kind === 'paragraph')
          return (
            <Text key={block.id} tone="muted" className="wrap-anywhere">
              {block.text}
            </Text>
          );
        const property = schema.find((candidate) => candidate.key === block.propertyKey);
        if (property === undefined || !isKnownPropertyType(property.type)) return null;
        return (
          <div key={block.id} className="flex flex-col gap-1">
            <PropertyInput
              item={{
                title: '',
                properties:
                  answers[block.id] === undefined ? {} : { [block.id]: answers[block.id] },
              }}
              property={{ ...property, key: block.id, label: block.text, required: block.required }}
              error={errors[block.id] ?? null}
              allowInputStorage={false}
              onCommit={(value) => {
                setAnswers((current) => ({ ...current, [block.id]: value }));
                setErrors((current) =>
                  Object.fromEntries(Object.entries(current).filter(([id]) => id !== block.id)),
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
      <div className="sticky bottom-0 -mx-3 flex min-w-0 flex-wrap gap-2 border-t border-divider bg-background px-3 py-2">
        {step === 0 ? null : (
          <Button
            variant="secondary"
            onClick={() => {
              setFromReview(false);
              setPageIndex(step - 1);
            }}
          >
            Back
          </Button>
        )}
        <Button onClick={advance}>
          {reviewing || (!hasReview && last)
            ? 'Preview confirmation'
            : fromReview && hasReview
              ? 'Back to review'
              : last
                ? 'Review answers'
                : 'Continue'}
        </Button>
      </div>
    </aside>
  );
}
