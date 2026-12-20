import { Text, cn, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';

import type { Totals } from './list-fields';

const chip =
  'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs pointer-coarse:min-h-(--control-lg)';

/**
 * Quick filter chips: one per status value plus Overdue, each with a live count. Status chips write
 * the same address filter View options does; Overdue is held by the list, which has no address
 * filter for "before today".
 */
export function QuickFilters(props: {
  readonly statusLabel: string;
  readonly options: readonly { readonly name: string; readonly count: number }[];
  readonly active: readonly string[];
  readonly onToggle: (option: string) => void;
  readonly overdue: {
    readonly count: number;
    readonly on: boolean;
    readonly toggle: () => void;
  } | null;
}): ReactNode {
  const { statusLabel, options, active, onToggle, overdue } = props;
  const style = (on: boolean): string =>
    cn(
      chip,
      focusRing,
      on
        ? 'border-accent bg-accent/10 text-foreground'
        : 'border-divider text-muted hover:text-foreground',
    );
  return (
    <div
      role="group"
      aria-label="Quick filters"
      className="mb-2 flex flex-wrap items-center gap-1.5"
    >
      {options.map(({ name, count }) => (
        <button
          key={name}
          type="button"
          aria-pressed={active.includes(name)}
          aria-label={`${statusLabel} ${name}, ${String(count)}`}
          className={style(active.includes(name))}
          onClick={() => {
            onToggle(name);
          }}
        >
          {name}
          <span className="tabular-nums text-muted">{count}</span>
        </button>
      ))}
      {overdue === null ? null : (
        <button
          type="button"
          aria-pressed={overdue.on}
          aria-label={`Overdue, ${String(overdue.count)}`}
          className={style(overdue.on)}
          onClick={overdue.toggle}
        >
          Overdue
          <span className="tabular-nums text-muted">{overdue.count}</span>
        </button>
      )}
    </div>
  );
}

/** The footer line: counts and column sums for the rows now shown. */
export function ListTotals(props: {
  readonly totals: Totals;
  readonly showDone: boolean;
  readonly showOverdue: boolean;
}): ReactNode {
  const { totals, showDone, showOverdue } = props;
  const parts = [
    `${String(totals.count)} ${totals.count === 1 ? 'item' : 'items'}`,
    ...(showDone ? [`${String(totals.done)} done`] : []),
    ...totals.sums.map((entry) => `${entry.label} ${String(Math.round(entry.sum * 100) / 100)}`),
    ...(showOverdue ? [`${String(totals.overdue)} overdue`] : []),
  ];
  return (
    <Text as="p" variant="caption" tone="muted" className="mt-1 px-2 tabular-nums">
      {parts.join(' · ')}
    </Text>
  );
}
