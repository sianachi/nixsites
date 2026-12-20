import { Button, Text } from '@nix/ui';
import { Fragment, type ReactNode } from 'react';

import type { PropertyValue } from '@nix/web-collections/core/container-model';
import { isEmpty } from './form-flow';

const REVIEW_GRID = 'm-0 grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(0,14rem)_1fr]'; // design-token-exempt: the question column's cap, so long questions wrap instead of crowding answers.

interface ReviewBlock {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly required: boolean;
}

interface ReviewPage {
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly ReviewBlock[];
}

export function showAnswer(value: PropertyValue): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return Array.isArray(value) ? value.join(', ') : String(value);
}

export function countMissing(
  pages: readonly ReviewPage[],
  answers: Readonly<Record<string, PropertyValue>>,
): number {
  return pages
    .flatMap((page) => page.blocks)
    .filter((block) => block.kind === 'field' && block.required && isEmpty(answers[block.id]))
    .length;
}

/** The answers by page, each page with an Edit control, so a mistake is caught before sending. */
export function FormReview({
  pages,
  answers,
  onEdit,
}: {
  readonly pages: readonly ReviewPage[];
  readonly answers: Readonly<Record<string, PropertyValue>>;
  readonly onEdit: (pageIndex: number) => void;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {pages.map((page, index) => (
        <section key={page.id} aria-label={page.title} className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center justify-between gap-2 border-b border-divider pb-1">
            <Text variant="h4" as="h3" className="wrap-anywhere">
              {page.title}
            </Text>
            <Button
              type="button"
              variant="secondary"
              aria-label={`Edit ${page.title}`}
              onClick={() => {
                onEdit(index);
              }}
            >
              Edit
            </Button>
          </div>
          <dl className={REVIEW_GRID}>
            {page.blocks
              .filter((block) => block.kind === 'field')
              .map((block) => {
                const value = answers[block.id];
                const missing = block.required && isEmpty(value);
                return (
                  <Fragment key={block.id}>
                    <Text as="dt" variant="caption" tone="muted">
                      {block.text}
                    </Text>
                    <dd
                      className={`m-0 mb-2 wrap-anywhere sm:mb-0${missing ? ' text-danger' : ''}`}
                    >
                      {missing
                        ? 'Required: add an answer'
                        : value === undefined || isEmpty(value) || value === false
                          ? '—'
                          : showAnswer(value)}
                    </dd>
                  </Fragment>
                );
              })}
          </dl>
        </section>
      ))}
    </div>
  );
}
