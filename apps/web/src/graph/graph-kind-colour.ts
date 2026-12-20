import { KNOWN_ITEM_TYPES } from '@nix/api-client';

// Whole class names, so Tailwind sees them; the series tokens are the house categorical set.
const FILLS = [
  'fill-series-1/30',
  'fill-series-2/30',
  'fill-series-3/30',
  'fill-series-4/30',
  'fill-series-5/30',
  'fill-series-6/30',
] as const;

/** A kind's tint: the same kind always gets the same series colour; an unknown kind stays plain. */
export function kindFill(type: string): string {
  const index = (KNOWN_ITEM_TYPES as readonly string[]).indexOf(type);
  return index < 0 ? 'fill-surface' : (FILLS[index % FILLS.length] ?? 'fill-surface');
}
