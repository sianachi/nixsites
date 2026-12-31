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

/** The kind of items that hold no value for the property. */
export const NO_KIND = '';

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

/**
 * The property key the view is coloured by on this device: null for no colour, which is stored as an
 * empty string, and the fallback until the person has chosen.
 */
export function useColourBy(
  viewId: string,
  fallback: string | null,
): readonly [string | null, (key: string | null) => void] {
  const [key, setKey] = useState<string | undefined>(() => {
    try {
      return browserStorage()?.getItem(`${PREFIX}${viewId}`) ?? undefined;
    } catch {
      return undefined;
    }
  });

  return [
    key === undefined ? fallback : key === '' ? null : key,
    (next) => {
      setKey(next ?? '');
      try {
        browserStorage()?.setItem(`${PREFIX}${viewId}`, next ?? '');
      } catch {
        /* The choice still applies for this session. */
      }
    },
  ];
}
