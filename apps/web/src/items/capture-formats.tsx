import { Button, Icon, Text, cn, focusRingInset } from '@nix/ui';
import type { StructuredRecipeId } from '@nix/web-views/wizard/structured-recipes';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';

export const captureLayouts = [
  'list',
  'board',
  'habit-tracker',
] as const satisfies readonly StructuredRecipeId[];
export type CaptureFormat = 'note' | (typeof captureLayouts)[number];

export const formatLabels = {
  note: 'Note',
  list: 'List',
  board: 'Board',
  'habit-tracker': 'Tracker',
} as const;

export function CaptureIllustration({ format }: { readonly format: CaptureFormat }): ReactNode {
  switch (format) {
    case 'note':
      return (
        <span className="flex h-9 w-7 -rotate-6 flex-col gap-1 rounded-sm border border-accent/50 bg-accent/15 px-1 py-1.5 shadow-sm">
          <span className="h-1 w-2/3 rounded-full bg-accent-text" />
          <span className="h-0.5 rounded-full bg-accent-text/60" />
          <span className="h-0.5 rounded-full bg-accent-text/60" />
          <span className="h-0.5 w-3/4 rounded-full bg-accent-text/60" />
        </span>
      );
    case 'board':
      return (
        <span className="flex h-9 w-full gap-0.5">
          {['text-series-1', 'text-series-2', 'text-series-3'].map((tone, index) => (
            <span
              key={tone}
              className={cn('flex flex-1 flex-col gap-1 rounded-sm bg-current/20 p-0.5', tone)}
            >
              <span className="h-1 w-2/3 rounded-full bg-current" />
              <span className="h-2 rounded-sm bg-surface-raised shadow-sm" />
              {index !== 1 ? <span className="h-2 rounded-sm bg-surface-raised shadow-sm" /> : null}
            </span>
          ))}
        </span>
      );
    case 'list':
    case 'habit-tracker':
      return (
        <span className="flex w-full flex-col gap-1">
          {['bg-series-4', 'bg-series-3', 'bg-series-2'].map((tone) =>
            format === 'list' ? (
              <span
                key={tone}
                className="flex h-2.5 items-center gap-1 rounded-sm bg-series-3/15 px-1"
              >
                <span className="size-1.5 rounded-sm bg-series-3" />
                <span className="h-0.5 w-2/3 rounded-full bg-series-3/75" />
              </span>
            ) : (
              <span key={tone} className="flex items-center justify-between">
                <span className="h-1 w-1/2 rounded-full bg-series-4/60" />
                <span className={cn('h-2 w-1/3 rounded-full', tone)} />
              </span>
            ),
          )}
        </span>
      );
  }
}

export function CaptureFormats({
  selected,
  onChoose,
  onMore,
}: {
  readonly selected: CaptureFormat;
  readonly onChoose: (format: CaptureFormat) => void;
  readonly onMore: () => void;
}): ReactNode {
  return (
    <div role="group" aria-label="Choose a format" className="flex flex-col gap-1">
      <div className="grid grid-cols-4 gap-1 sm:gap-2">
        {(['note', ...captureLayouts] as const).map((format) => (
          <button
            key={format}
            type="button"
            aria-pressed={format === selected}
            aria-label={format === 'habit-tracker' ? 'Habit tracker' : formatLabels[format]}
            className={cn(
              'flex min-w-0 flex-col items-center gap-1 rounded-md border border-divider bg-surface-raised px-1 py-2 text-muted',
              'hover:bg-accent/10 active:bg-accent/20 motion-safe:transition-colors',
              'aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-accent',
              focusRingInset,
            )}
            onClick={() => {
              onChoose(format);
            }}
          >
            <span
              aria-hidden="true"
              className="flex h-11 w-full max-w-14 items-center justify-center"
            >
              <CaptureIllustration format={format} />
            </span>
            <Text as="span" variant="caption" className="font-semibold">
              {formatLabels[format]}
            </Text>
          </button>
        ))}
      </div>
      <Button variant="subtle" className="self-end" onClick={onMore}>
        More options <Icon icon={ArrowRight} size="sm" />
      </Button>
    </div>
  );
}
