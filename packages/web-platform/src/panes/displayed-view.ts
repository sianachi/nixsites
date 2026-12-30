import { useLayoutEffect, useSyncExternalStore } from 'react';

interface DisplayedView {
  readonly workspaceId: string;
  readonly itemId: string;
  readonly pane: number;
  readonly viewId: string | null;
}

// The editor resolves defaults, local tab visibility, previews and locks.
// Other panes and overlays must not guess the result from a saved default.
const editors = new Set<DisplayedView>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReportDisplayedView(
  workspaceId: string | undefined,
  itemId: string,
  pane: number,
  viewId: string | null,
): void {
  useLayoutEffect(() => {
    if (!workspaceId) return;
    const current = { workspaceId, itemId, pane, viewId };
    editors.add(current);
    for (const listener of listeners) listener();
    return () => {
      editors.delete(current);
      for (const listener of listeners) listener();
    };
  }, [workspaceId, itemId, pane, viewId]);
}

/** Undefined means no editor is reporting. Null means there is no single saved view to share. */
export function useDisplayedView(
  workspaceId: string,
  itemId: string | null,
  pane: number,
): string | null | undefined {
  return useSyncExternalStore(
    subscribe,
    () => {
      let found: string | null | undefined;
      for (const editor of editors) {
        if (editor.workspaceId !== workspaceId || editor.itemId !== itemId || editor.pane !== pane)
          continue;
        if (found !== undefined) return null;
        found = editor.viewId;
      }
      return found;
    },
    () => undefined,
  );
}
