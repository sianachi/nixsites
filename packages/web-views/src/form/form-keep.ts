import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

/** Which fields a person keeps for the next entry, per device: a habit of this screen, not of the view. */
const key = (viewId: string): string => `nix.view.form-keep:${viewId}`;

export function readKept(viewId: string): ReadonlySet<string> {
  try {
    const raw = browserStorage()?.getItem(key(viewId));
    const value: unknown = raw === null || raw === undefined ? null : JSON.parse(raw);
    return new Set(Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []);
  } catch {
    return new Set();
  }
}

export function writeKept(viewId: string, kept: ReadonlySet<string>): void {
  try {
    if (kept.size === 0) browserStorage()?.removeItem(key(viewId));
    else browserStorage()?.setItem(key(viewId), JSON.stringify([...kept]));
  } catch {
    /* Kept for this session only. */
  }
}
