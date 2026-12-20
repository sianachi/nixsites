import {
  readPropertyText,
  type Item,
  type PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

export interface CardGroup {
  /** The stored value; empty for the cards that have none. */
  readonly key: string;
  readonly label: string;
  readonly items: readonly Item[];
}

/** Cards bucketed by a select field: its options in order, then stray values, then "No value". */
export function groupCards(items: readonly Item[], property: PropertyDefinition): CardGroup[] {
  const buckets = new Map<string, Item[]>([...property.options, ''].map((key) => [key, []]));
  for (const item of items) {
    const value = readPropertyText(item, property.key);
    const bucket = buckets.get(value);
    if (bucket === undefined) buckets.set(value, [item]);
    else bucket.push(item);
  }
  return [...buckets]
    .filter(([, members]) => members.length > 0)
    .map(([key, members]) => ({
      key,
      label: key === '' ? `No ${property.label.toLowerCase()}` : key,
      items: members,
    }));
}

const PREFIX = 'nix.view.gallery:';

/** Folded groups are this person's reading of the gallery, kept per device like the board's. */
export function readCollapsedGroups(viewId: string, saved: readonly string[]): readonly string[] {
  try {
    const raw = browserStorage()?.getItem(`${PREFIX}${viewId}`);
    if (raw !== null && raw !== undefined) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === 'string');
    }
  } catch {
    /* Unreadable storage reads as nothing stored. */
  }
  return saved;
}

export function writeCollapsedGroups(viewId: string, collapsed: readonly string[]): void {
  try {
    browserStorage()?.setItem(`${PREFIX}${viewId}`, JSON.stringify(collapsed));
  } catch {
    /* The choice still applies for this session. */
  }
}
