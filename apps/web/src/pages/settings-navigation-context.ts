import { createContext } from 'react';

export const SettingsNavigationContext = createContext<{
  readonly close: (() => void) | undefined;
  readonly openPreferences: (section: 'theme' | 'sidebar') => void;
} | null>(null);
