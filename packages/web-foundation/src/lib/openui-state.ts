import { browserSessionStorage, browserStorage } from './browser-storage';

/** Key prefix for a generated-UI block's saved state; shared so sign-out can sweep it. */
export const OPENUI_STATE_PREFIX = 'nix.openui.state.';

/** Generated-UI block state belongs to the outgoing account, so sign-out removes every key. */
export function clearOpenUiState(): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith(OPENUI_STATE_PREFIX)) localStorage.removeItem(key);
  } catch {
    // Storage can be blocked; there is nothing saved to clear then.
  }
}

const DRAFT_PREFIXES = [
  'nix:interactive-form-draft:',
  'nix.chat.draft:',
  'nix:create:',
  'nix.public-form.',
];

/** Typed but unsent content must not reach the next person on this browser. */
export function clearUnsentDrafts(): void {
  for (const storage of [browserStorage(), browserSessionStorage()]) {
    if (storage === undefined) continue;
    try {
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
      for (const key of keys)
        if (key !== null && DRAFT_PREFIXES.some((prefix) => key.startsWith(prefix)))
          storage.removeItem(key);
    } catch {
      // Storage can be blocked; there is nothing saved to clear then.
    }
  }
}
