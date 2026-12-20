import { useCallback, useState } from 'react';

import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

/** Per-device choices for the properties view, like column widths: how one screen is read. */
export interface PropertiesPrefs {
  readonly hideEmpty: boolean;
  readonly oneAtATime: boolean;
}

const PREFIX = 'nix.view.properties:';

function read(viewId: string): PropertiesPrefs {
  try {
    const raw = browserStorage()?.getItem(`${PREFIX}${viewId}`);
    const value = (raw === null || raw === undefined ? null : JSON.parse(raw)) as Record<
      string,
      unknown
    > | null;
    return { hideEmpty: value?.hideEmpty === true, oneAtATime: value?.oneAtATime === true };
  } catch {
    return { hideEmpty: false, oneAtATime: false };
  }
}

export function usePropertiesPrefs(
  viewId: string,
): readonly [PropertiesPrefs, (next: Partial<PropertiesPrefs>) => void] {
  const [prefs, setPrefs] = useState(() => read(viewId));
  const update = useCallback(
    (next: Partial<PropertiesPrefs>) => {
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
