import { createContext } from 'react';
import { create } from 'zustand';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';
import { writeStored } from '@nix/web-foundation/lib/stored-setting';

// Measure the dock, since a sidebar or a split pane can leave less space than the viewport.
export const WritingDock = createContext<{
  readonly width?: number;
  readonly vertical?: boolean;
  readonly minimal?: boolean;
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

const POSITION_KEY = 'nix.writing-toolbar-position';
export type ToolbarPosition = 'up' | 'down' | 'left' | 'right';

function readPosition(): ToolbarPosition {
  try {
    const value = browserStorage()?.getItem(POSITION_KEY);
    if (value === 'left' || value === 'right' || value === 'up') return value;
  } catch {
    // Storage may be disabled.
  }
  return 'down';
}

export const useToolbarPosition = create<{
  position: ToolbarPosition;
  move: (position: ToolbarPosition) => void;
}>((set) => ({
  position: readPosition(),
  move: (position) => {
    writeStored(POSITION_KEY, position === 'down' ? null : position);
    set({ position });
  },
}));
