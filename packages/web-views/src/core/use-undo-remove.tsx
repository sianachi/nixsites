import { useUndo } from '@nix/ui';
import { useEffect, useRef } from 'react';

export function insertAt<T>(list: readonly T[], index: number, item: T): T[] {
  return [...list.slice(0, index), item, ...list.slice(index)];
}

/**
 * Puts a removal on the shared undo history (status line Undo and Ctrl/Cmd+Z). `undo` rebuilds
 * from the state at undo time, not a snapshot, so later edits survive.
 */
export function useUndoRemove<S>(
  current: S,
  set: (next: S) => void,
): { track: (label: string, undo: (state: S) => S) => void } {
  const history = useUndo();
  const latest = useRef({ current, set });
  useEffect(() => {
    latest.current = { current, set };
  });
  return {
    track: (label, undo) => {
      history.push(`Removed ${label}`, () => {
        latest.current.set(undo(latest.current.current));
      });
    },
  };
}
