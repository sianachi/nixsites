import { dayFromText } from '../core/calendar-dates';

export interface DueSignal {
  readonly kind: 'overdue' | 'today' | 'soon';
  readonly label: string;
}

/** Calendar days from `from` to `to`, by UTC day numbers so no zone or daylight shift can move it. */
function daysBetween(from: string, to: string): number | null {
  const a = dayFromText(from);
  const b = dayFromText(to);
  if (a === null || b === null) return null;
  return Math.round(
    (Date.UTC(b.year, b.month, b.day) - Date.UTC(a.year, a.month, a.day)) / 86_400_000,
  );
}

/**
 * What a due day says about itself next to `today` (both `yyyy-MM-dd`): overdue, today, or due in
 * one to three days. Null for anything further out, for unreadable days, and for a finished item.
 */
export function dueSignal(day: string, today: string, done: boolean): DueSignal | null {
  if (done) return null;
  const ahead = daysBetween(today, day);
  if (ahead === null) return null;
  if (ahead < 0) return { kind: 'overdue', label: `Overdue ${String(-ahead)}d` };
  if (ahead === 0) return { kind: 'today', label: 'Today' };
  if (ahead <= 3) return { kind: 'soon', label: `In ${String(ahead)}d` };
  return null;
}
