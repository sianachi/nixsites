import { useSyncExternalStore } from 'react';
import { guardUnsavedWork } from './pending-work';

// Unsent messages survive reopening their workspace or item conversation.
// Drafts live in memory and are cleared on reload or sign-out.
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

// Closing the panel unmounts the editor, but the account still owns its unsent drafts.
let release: (() => void) | undefined;
function notify(): void {
  if (drafts.size > 0) release ??= guardUnsavedWork();
  else {
    release?.();
    release = undefined;
  }
  listeners.forEach((listener) => {
    listener();
  });
}

function writeDraft(key: string, next: string): void {
  if (next === (drafts.get(key) ?? '')) return;
  if (next === '') drafts.delete(key);
  else drafts.set(key, next);
  notify();
}

export function usePetDraft(
  workspaceId: string,
  petId: string,
  rootItemId?: string,
): readonly [string, (next: string | ((current: string) => string)) => void] {
  const key = `${workspaceId}:${petId}${rootItemId ? `:${rootItemId}` : ''}`;
  const draft = useSyncExternalStore(
    subscribe,
    () => drafts.get(key) ?? '',
    () => '',
  );
  return [
    draft,
    (next) => {
      writeDraft(key, typeof next === 'function' ? next(drafts.get(key) ?? '') : next);
    },
  ];
}

/** Unsent messages belong to the outgoing account, including on shared workspaces. */
export function clearPetDrafts(): void {
  drafts.clear();
  notify();
}
