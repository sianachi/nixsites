import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

/**
 * Which branches are open and which one the view is zoomed into, kept per device and per view: how
 * one person reads the tree, not a property of the view somebody else opens later.
 */
export interface OutlinePrefs {
  readonly open: readonly string[];
  readonly zoom: string | null;
}

const key = (viewId: string): string => `nix.view.outline-state:${viewId}`;

export function readOutlinePrefs(viewId: string): OutlinePrefs {
  try {
    const raw = browserStorage()?.getItem(key(viewId));
    const value: unknown = raw === null || raw === undefined ? null : JSON.parse(raw);
    if (value !== null && typeof value === 'object') {
      const { open, zoom } = value as { open?: unknown; zoom?: unknown };
      return {
        open: Array.isArray(open) ? open.filter((id): id is string => typeof id === 'string') : [],
        zoom: typeof zoom === 'string' ? zoom : null,
      };
    }
  } catch {
    /* Unreadable storage reads as nothing stored. */
  }
  return { open: [], zoom: null };
}

export function writeOutlinePrefs(viewId: string, prefs: OutlinePrefs): void {
  try {
    const storage = browserStorage();
    if (prefs.open.length === 0 && prefs.zoom === null) storage?.removeItem(key(viewId));
    else storage?.setItem(key(viewId), JSON.stringify(prefs));
  } catch {
    /* It still applies for this session. */
  }
}
