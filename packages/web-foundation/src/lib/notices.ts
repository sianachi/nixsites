/**
 * A short, passing notice for the person - "Link copied", "3 tabs closed" - published from
 * wherever the action happened and said by the shell on its one status line. A channel rather
 * than a context so a control deep in a list, a menu built when it opens, or a module with no
 * React tree can all say something, and so the shell stays the only thing that decides how.
 */
export interface Notice {
  /** Names the notice for tests and logs; the status line always shows only the newest one. */
  readonly key: string;
  readonly message: string;
  /** The one thing to do about it, when there is one. */
  readonly action?: { readonly label: string; readonly onAction: () => void };
}

const listeners = new Set<(notice: Notice) => void>();

export function publishNotice(notice: Notice): void {
  for (const listener of listeners) listener(notice);
}

export function onNotice(listener: (notice: Notice) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
