import { useSyncExternalStore } from 'react';

import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

/**
 * Columns a person hid from the grid's column menu, kept per device like dragged widths
 * (column-widths.ts): hiding is how one screen is read, and the view record has no field for it.
 * The view's own configured columns are untouched, so "Show" is just removing the key here.
 */
const PREFIX = 'nix.view.hidden-columns:';

const listeners = new Set<() => void>();
const cache = new Map<string, readonly string[]>();
const EMPTY: readonly string[] = [];

export function readHiddenColumns(viewId: string): readonly string[] {
  const cached = cache.get(viewId);
  if (cached !== undefined) return cached;
  let parsed: readonly string[] = EMPTY;
  try {
    const raw = browserStorage()?.getItem(`${PREFIX}${viewId}`);
    const value: unknown = raw === null || raw === undefined ? null : JSON.parse(raw);
    if (Array.isArray(value))
      parsed = value.filter((key): key is string => typeof key === 'string');
  } catch {
    parsed = EMPTY;
  }
  cache.set(viewId, parsed);
  return parsed;
}

export function setHiddenColumns(viewId: string, keys: readonly string[]): void {
  cache.set(viewId, keys);
  try {
    const storage = browserStorage();
    if (keys.length === 0) storage?.removeItem(`${PREFIX}${viewId}`);
    else storage?.setItem(`${PREFIX}${viewId}`, JSON.stringify(keys));
  } catch {
    /* Still hidden for this session. */
  }
  for (const listener of listeners) listener();
}

export function useHiddenColumns(viewId: string): readonly string[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => readHiddenColumns(viewId),
    () => EMPTY,
  );
}
