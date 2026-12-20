import { useState } from 'react';

import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';

/**
 * Colouring a calendar's items by one select property.
 *
 * The choice is kept per device and per view, like column widths: it is how one person reads their
 * week, not something the next person who opens the view should inherit.
 */
const PREFIX = 'nix.view.calendar-colour:';

/** The chart series colours, written out whole so the stylesheet scan finds every class. */
const PALETTE = [
  { dot: 'bg-series-1', edge: 'border-l-2 border-l-series-1' },
  { dot: 'bg-series-2', edge: 'border-l-2 border-l-series-2' },
  { dot: 'bg-series-3', edge: 'border-l-2 border-l-series-3' },
  { dot: 'bg-series-4', edge: 'border-l-2 border-l-series-4' },
] as const;
const NO_COLOUR = { dot: 'bg-foreground/40', edge: '' };

/** The kind of items that hold no value for the property. */
export const NO_KIND = '';

export function colourOf(index: number): { readonly dot: string; readonly edge: string } {
  return PALETTE[index] ?? NO_COLOUR;
}

/** The properties a calendar can be coloured by. */
export function colourable(
  properties: readonly PropertyDefinition[] | undefined,
): readonly PropertyDefinition[] {
  return (properties ?? []).filter((property) => property.type === 'select');
}

export function kindOf(item: Item, key: string): string {
  const value = item.properties[key];
  return typeof value === 'string' ? value : NO_KIND;
}

/** The property key the view is coloured by on this device, or null for no colour. */
export function useColourBy(
  viewId: string,
): readonly [string | null, (key: string | null) => void] {
  const [key, setKey] = useState<string | null>(() => {
    try {
      return browserStorage()?.getItem(`${PREFIX}${viewId}`) ?? null;
    } catch {
      return null;
    }
  });

  return [
    key,
    (next) => {
      setKey(next);
      try {
        const storage = browserStorage();
        if (next === null) storage?.removeItem(`${PREFIX}${viewId}`);
        else storage?.setItem(`${PREFIX}${viewId}`, next);
      } catch {
        /* The choice still applies for this session. */
      }
    },
  ];
}
