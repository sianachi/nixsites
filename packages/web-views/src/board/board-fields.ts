import { addDays, dayFromText, dayText } from '@nix/web-collections/core/calendar-dates';
import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

import type { BoardColumn } from './board-grouping';

/** The fields of a board that its cues, quick filters and complete button act on, found by type. */
export interface BoardFields {
  readonly completion: PropertyDefinition | null;
  readonly priority: PropertyDefinition | null;
  readonly owner: PropertyDefinition | null;
  readonly due: PropertyDefinition | null;
}

export function boardFields(schema: readonly PropertyDefinition[], groupKey: string): BoardFields {
  return {
    completion: schema.find((p) => p.type === 'completion') ?? null,
    priority:
      schema.find(
        (p) =>
          p.type === 'priority' ||
          (p.type === 'select' && p.key === 'priority' && p.key !== groupKey),
      ) ?? null,
    owner:
      schema.find((p) => p.type === 'assignee' || (p.type === 'text' && p.key === 'owner')) ?? null,
    due: schema.find((p) => p.type === 'due_date') ?? null,
  };
}

const HIGH_WORD = /^(urgent|high)$/i;

/** Priority 1 or 2 on the numeric scale, or an option called urgent or high on a select. */
export function isHighPriority(item: Item, fields: BoardFields): boolean {
  if (fields.priority === null) return false;
  const value = item.properties[fields.priority.key];
  return typeof value === 'number'
    ? value <= 2
    : typeof value === 'string' && HIGH_WORD.test(value);
}

/** Whether the board can say "High priority" at all: the scale is numeric, or an option is named so. */
export function canFilterHigh(fields: BoardFields): boolean {
  const { priority } = fields;
  return (
    priority !== null &&
    (priority.type === 'priority' || priority.options.some((o) => HIGH_WORD.test(o)))
  );
}

/** Not finished, and due by the end of the coming week (late counts: it is still due). */
export function isDueThisWeek(
  item: Item,
  fields: BoardFields,
  today: string,
  done: boolean,
): boolean {
  if (fields.due === null || done) return false;
  const raw = item.properties[fields.due.key];
  const start = dayFromText(today);
  if (typeof raw !== 'string' || start === null) return false;
  return dayFromText(raw.slice(0, 10)) !== null && raw.slice(0, 10) <= dayText(addDays(start, 7));
}

/**
 * The column a finished card goes to: the last real column, when it is called "done" - the same
 * convention the list's Mark done uses. Any other board has no column that can be told apart.
 */
export function doneColumnValue(columns: readonly BoardColumn[]): string | null {
  const last = columns.filter((c) => c.value !== null).at(-1)?.value ?? null;
  return last !== null && last.toLowerCase() === 'done' ? last : null;
}

/** What the person set on this board in this browser: folded columns and chosen quick filters. */
export interface BoardPrefs {
  /** Null: nothing kept on this device, so the view's saved folded columns apply. */
  readonly collapsed: readonly string[] | null;
  readonly quick: readonly string[];
}

const PREFIX = 'nix.view.board:';

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function readBoardPrefs(viewId: string): BoardPrefs {
  try {
    const raw = browserStorage()?.getItem(`${PREFIX}${viewId}`);
    if (raw !== null && raw !== undefined) {
      const parsed = JSON.parse(raw) as { collapsed?: unknown; quick?: unknown };
      return {
        collapsed: Array.isArray(parsed.collapsed) ? strings(parsed.collapsed) : null,
        quick: strings(parsed.quick),
      };
    }
  } catch {
    /* Unreadable storage reads as nothing stored. */
  }
  return { collapsed: null, quick: [] };
}

export function writeBoardPrefs(viewId: string, prefs: BoardPrefs): void {
  try {
    browserStorage()?.setItem(`${PREFIX}${viewId}`, JSON.stringify(prefs));
  } catch {
    /* The choice still applies for this session. */
  }
}
