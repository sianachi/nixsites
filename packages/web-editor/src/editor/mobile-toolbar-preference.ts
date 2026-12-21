import { createContext } from 'react';
import { create } from 'zustand';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import { writeStored } from '@nix/web-foundation/lib/stored-setting';

// Measure the dock, since a sidebar or a split pane can leave less space than the viewport.
export const WritingDock = createContext<{
  readonly width?: number;
  readonly wide: boolean;
  readonly tight: boolean;
  readonly selected: boolean;
}>({ wide: false, tight: false, selected: false });

const COLLAPSED = 'nix.mobile-toolbar-collapsed';
function readCollapsed(): boolean {
  try {
    return browserStorage()?.getItem(COLLAPSED) === 'true';
  } catch {
    return false;
  }
}

const KEY = 'nix.mobile-toolbar-visibility';
export type ToolbarVisibility = 'always' | 'while-writing';
export function readToolbarVisibility(storage: Storage | undefined): ToolbarVisibility {
  try {
    return storage?.getItem(KEY) === 'while-writing' ? 'while-writing' : 'always';
  } catch {
    return 'always';
  }
}
export const useMobileToolbarPreference = create<{
  visibility: ToolbarVisibility;
  saved: boolean;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  setVisibility: (value: ToolbarVisibility) => void;
}>((set) => ({
  visibility: readToolbarVisibility(browserStorage()),
  saved: true,
  collapsed: readCollapsed(),
  setCollapsed: (collapsed) => {
    writeStored(COLLAPSED, collapsed ? 'true' : null);
    set({ collapsed });
  },
  setVisibility: (visibility) => {
    set({ visibility, saved: writeStored(KEY, visibility) });
  },
}));
