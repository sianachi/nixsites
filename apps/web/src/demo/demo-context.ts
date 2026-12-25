import { createContext, useContext } from 'react';
import type { View } from '@nix/web-collections/core/container-model';
import type { ViewStateControl } from '@nix/web-collections/core/view-state';

/** The offline demo uses scripted replies and must never ask visitors for a provider key. */
export const DemoContext = createContext(false);

export type DemoMode = 'simple' | 'full' | 'guide-board' | 'guide-list';

export interface DemoTour {
  readonly inList: boolean;
  readonly showList: () => void;
  readonly finish: () => void;
}

/** The demo holds its presentation only for the life of the sample workspace. */
export const DemoProjectContext = createContext<{
  readonly itemId: string;
  readonly mode: DemoMode;
  readonly setMode: (mode: DemoMode) => void;
  readonly startTour: (replay: boolean) => void;
} | null>(null);

export interface DemoBoard {
  readonly simple: boolean;
  readonly listPreview: View | null;
  readonly toggle: () => void;
  readonly tour: DemoTour | null;
}

/** The sample project's header can always take someone back from exploring a different view. */
export function useDemoBoard(
  itemId: string | null,
  visibleViews: readonly View[],
  unrenderable: readonly string[],
  selectedViewId: string | null,
  { filters, search, selectView }: ViewStateControl,
): DemoBoard | null {
  const project = useContext(DemoProjectContext);
  if (project?.itemId !== itemId || selectedViewId === null) return null;

  // A customized, hidden or broken board needs its normal tools. Never hide an active filter.
  const board = visibleViews.find((view) => view.id === 'board');
  if (
    board?.kind !== 'board' ||
    board.groupBy !== 'status' ||
    board.companionViewId ||
    board.filters.length > 0 ||
    unrenderable.includes(board.id)
  )
    return null;

  const onBoard = selectedViewId === board.id;
  if (onBoard && (filters.length > 0 || search)) return null;
  const simple = onBoard && project.mode !== 'full';
  const walking = onBoard && (project.mode === 'guide-board' || project.mode === 'guide-list');
  const list = walking
    ? visibleViews.find((view) => view.id === 'list' && view.kind === 'list')
    : null;
  // Show the real project rows with just their status for this step. Leave saved columns,
  // the active tab and navigation history alone when returning to the board.
  const tour =
    list && !list.companionViewId && list.filters.length === 0 && !unrenderable.includes(list.id)
      ? {
          inList: project.mode === 'guide-list',
          showList: () => {
            project.setMode('guide-list');
          },
          finish: () => {
            project.setMode('simple');
          },
        }
      : null;
  return {
    simple,
    tour,
    listPreview: tour?.inList && list ? { ...list, columns: ['status'] } : null,
    toggle: () => {
      if (!onBoard) selectView(board.id);
      project.setMode(simple ? 'full' : 'simple');
    },
  };
}
