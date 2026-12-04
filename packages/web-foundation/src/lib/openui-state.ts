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
