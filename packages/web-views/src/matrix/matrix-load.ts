import type { Item, PropertyDefinition } from '@nix/web-collections/core/container-model';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

/** The number property a group's load is summed over: an Estimate (or Hours) field, if there is one. */
export function loadField(properties: readonly PropertyDefinition[]): PropertyDefinition | null {
  return (
    properties.find(
      (property) => property.type === 'number' && /^(estimate|hours|effort)$/i.test(property.key),
    ) ?? null
  );
}

export function sumOf(items: readonly Item[], field: PropertyDefinition): number {
  return items.reduce((total, item) => {
    const value = item.properties[field.key];
    return typeof value === 'number' && Number.isFinite(value) ? total + value : total;
  }, 0);
}

const PREFIX = 'nix.view.matrix-empty:';

/** Whether this person left "show empty rows and columns" on, kept per device like column widths. */
export function readShowEmpty(viewId: string): boolean {
  try {
    return browserStorage()?.getItem(`${PREFIX}${viewId}`) === '1';
  } catch {
    return false;
  }
}

export function writeShowEmpty(viewId: string, on: boolean): void {
  try {
    if (on) browserStorage()?.setItem(`${PREFIX}${viewId}`, '1');
    else browserStorage()?.removeItem(`${PREFIX}${viewId}`);
  } catch {
    /* The choice still applies for this session. */
  }
}
