import { useState } from 'react';

import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

/** "Hide done" is how one person's screen reads the list, so it is kept per device, per view. */
const key = (viewId: string): string => `nix.view.checklist-hide-done:${viewId}`;

export function useHideDone(viewId: string): readonly [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => {
    try {
      return browserStorage()?.getItem(key(viewId)) === '1';
    } catch {
      return false;
    }
  });
  return [
    hidden,
    (next) => {
      setHidden(next);
      try {
        if (next) browserStorage()?.setItem(key(viewId), '1');
        else browserStorage()?.removeItem(key(viewId));
      } catch {
        /* It still applies for this session. */
      }
    },
  ];
}
