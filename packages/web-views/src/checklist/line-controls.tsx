import { Icon, Input, Text, cn, focusRing } from '@nix/ui';
import type { LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { dueSignal } from '@nix/web-collections/properties/due-signal';
import { readerToday } from '@nix/web-collections/core/timestamps';

/** A quiet icon button on a line: shown on hover or focus, always on touch. */
export function LineButton(props: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly onClick: () => void;
  readonly disabled?: boolean | undefined;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cn(
        'inline-flex size-(--control-sm) shrink-0 items-center justify-center rounded-sm text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-0 any-pointer-coarse:size-(--control-lg) any-pointer-coarse:opacity-100 any-pointer-coarse:disabled:opacity-40',
        focusRing,
      )}
    >
      <Icon icon={props.icon} size="sm" />
    </button>
  );
}

function shortDay(day: string): string {
  const at = new Date(`${day}T00:00:00`);
  return Number.isNaN(at.getTime())
    ? day
    : at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * The due date of a line: a chip that says late, today or soon (never by colour alone), and opens a
 * date field with Clear. `day` is a plain yyyy-MM-dd or null; `editable` is false for a stored
 * moment with a time, which this chip would flatten.
 */
export function DueChip(props: {
  readonly title: string;
  readonly day: string | null;
  readonly done: boolean;
  readonly editable: boolean;
  readonly onChange: (day: string | null) => void;
}): ReactNode {
  const { title, day, done, editable, onChange } = props;
  const [open, setOpen] = useState(false);
  const signal = day === null ? null : dueSignal(day, readerToday(), done);

  if (open) {
    return (
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape and focus-leaving close the date field from any control inside it
      <div
        className="flex shrink-0 items-center gap-1"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setOpen(false);
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}
      >
        <Input
          // eslint-disable-next-line jsx-a11y/no-autofocus -- Justification: the person just chose the date chip.
          autoFocus
          type="date"
          aria-label={`Due date for ${title}`}
          value={day ?? ''}
          onChange={(event) => {
            onChange(event.target.value.length === 0 ? null : event.target.value);
          }}
        />
        {day === null ? null : (
          <button
            type="button"
            className={cn(
              'rounded-sm px-2 text-sm text-muted any-pointer-coarse:min-h-(--control-lg)',
              focusRing,
            )}
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
          >
            Clear
          </button>
        )}
      </div>
    );
  }

  const text = day === null ? 'Set date' : signal === null ? shortDay(day) : signal.label;
  const content = (
    <Text
      as="span"
      variant="caption"
      tone={signal?.kind === 'overdue' || signal?.kind === 'today' ? 'accent' : 'muted'}
      className={cn(
        'tabular-nums',
        day === null &&
          'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 any-pointer-coarse:opacity-100',
      )}
    >
      {signal?.kind === 'overdue' ? <span aria-hidden="true">! </span> : null}
      {text}
    </Text>
  );
  if (!editable) return <span className="shrink-0">{content}</span>;
  return (
    <button
      type="button"
      aria-label={
        day === null
          ? `Set due date for ${title}`
          : `Due ${shortDay(day)}${signal === null ? '' : `, ${signal.label.toLowerCase()}`}: change date for ${title}`
      }
      className={cn('shrink-0 rounded-sm px-1 any-pointer-coarse:min-h-(--control-lg)', focusRing)}
      onClick={() => {
        setOpen(true);
      }}
    >
      {content}
    </button>
  );
}
