import { Button, Text, cn, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';

export interface QuickFilter {
  readonly id: string;
  readonly label: string;
}

/** One-tap chips above the board, with how many cards they leave and a way back. */
export function BoardQuickFilters(props: {
  readonly filters: readonly QuickFilter[];
  readonly active: ReadonlySet<string>;
  readonly shown: number;
  readonly total: number;
  readonly onToggle: (id: string) => void;
  readonly onClear: () => void;
}): ReactNode {
  const { filters, active, shown, total, onToggle, onClear } = props;
  if (filters.length === 0) return null;
  return (
    <div role="group" aria-label="Quick filters" className="flex flex-wrap items-center gap-2">
      {filters.map((filter) => (
        <button
          key={filter.id}
          type="button"
          aria-pressed={active.has(filter.id)}
          onClick={() => {
            onToggle(filter.id);
          }}
          className={cn(
            focusRing,
            'rounded-full border border-divider px-2.5 py-0.5 text-sm hover:bg-foreground/7 pointer-coarse:min-h-(--control-lg)',
            active.has(filter.id) && 'border-accent bg-accent/18',
          )}
        >
          {filter.label}
        </button>
      ))}
      <span aria-live="polite">
        <Text as="span" variant="caption" tone="muted">
          {String(shown)} of {String(total)} cards
        </Text>
      </span>
      {active.size === 0 ? null : (
        <Button variant="subtle" onClick={onClear}>
          Clear
        </Button>
      )}
    </div>
  );
}
