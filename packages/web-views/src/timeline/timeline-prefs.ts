import { useCallback, useState } from 'react';

import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import type { GroupBy } from './timeline-fields';

/**
 * How a person has set up their timeline rows, kept per device like column widths: it is how one
 * screen is read, not a property of the shared view, and the view record has no field for it.
 */
export interface TimelinePrefs {
  readonly group: GroupBy;
  /** Group keys folded shut. */
  readonly collapsed: readonly string[];
}

const PREFIX = 'nix.view.timeline:';
const NONE: TimelinePrefs = { group: 'none', collapsed: [] };

function read(viewId: string): TimelinePrefs {
  try {
    const raw = browserStorage()?.getItem(`${PREFIX}${viewId}`);
    const value: unknown = raw === null || raw === undefined ? null : JSON.parse(raw);
    if (value === null || typeof value !== 'object') return NONE;
    const { group, collapsed } = value as Record<string, unknown>;
    return {
      group: group === 'status' || group === 'owner' ? group : 'none',
      collapsed: Array.isArray(collapsed)
        ? collapsed.filter((key): key is string => typeof key === 'string')
        : [],
    };
  } catch {
    return NONE;
  }
}

export function useTimelinePrefs(
  viewId: string,
): readonly [TimelinePrefs, (next: Partial<TimelinePrefs>) => void] {
  const [prefs, setPrefs] = useState(() => read(viewId));
  const update = useCallback(
    (next: Partial<TimelinePrefs>) => {
      setPrefs((current) => {
        const merged = { ...current, ...next };
        try {
          browserStorage()?.setItem(`${PREFIX}${viewId}`, JSON.stringify(merged));
        } catch {
          /* Still applies for this session. */
        }
        return merged;
      });
    },
    [viewId],
  );
  return [prefs, update];
}
