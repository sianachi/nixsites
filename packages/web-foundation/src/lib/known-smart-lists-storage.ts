import { browserStorage } from './browser-storage';

/** Smart-list titles this browser has seen: another person's content once signed out. */
export const KNOWN_SMART_LISTS_KEY = 'nix.known-smart-lists';

export function clearKnownSmartLists(): void {
  try {
    browserStorage()?.removeItem(KNOWN_SMART_LISTS_KEY);
  } catch {
    // Refused storage must not prevent sign-out.
  }
}
