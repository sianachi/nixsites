import { createContext, useContext } from 'react';
import type { PetProfile } from '@nix/api-client';
import type { DemoOrganizer } from './demo-note-items';
import { DOCUMENT_VIEW, type View } from '@nix/web-collections/core/container-model';
import type { ViewStateControl } from '@nix/web-collections/core/view-state';

/** The offline demo uses scripted replies and must never ask visitors for a provider key. */
export const DemoContext = createContext(false);

export type DemoMode = 'simple' | 'full' | 'note-tools' | 'tour';

export interface DemoTour {
  readonly step: 'note' | 'checklist' | 'board';
  readonly back: (() => void) | null;
  readonly next: () => void;
  readonly finish: () => void;
}

/** The demo holds its presentation only for the life of the sample workspace. */
export const DemoProjectContext = createContext<{
  readonly itemId: string;
  readonly noteId: string;
  readonly organizer: DemoOrganizer;
  readonly pet: Pick<PetProfile, 'name' | 'appearance'>;
  readonly mode: DemoMode;
  readonly setMode: (mode: DemoMode) => void;
  readonly startTour: (replay: boolean) => void;
} | null>(null);

export interface DemoPresentation {
  readonly note: boolean;
  readonly simple: boolean;
  readonly toggle: () => void;
  readonly tour: DemoTour | null;
}

/** Follow the note's real views. Back, a replay and edits all use the same item and children. */
export function useDemoPresentation(
  itemId: string | null,
  visibleViews: readonly View[],
  unrenderable: readonly string[],
  selectedViewId: string | null,
  documentHidden: boolean,
  { filters, search, selectView }: ViewStateControl,
): DemoPresentation | null {
  const project = useContext(DemoProjectContext);
  if (
    !project ||
    selectedViewId === null ||
    (itemId !== project.noteId && itemId !== project.itemId)
  )
    return null;

  const usable = (view: View): boolean =>
    !view.companionViewId && view.filters.length === 0 && !unrenderable.includes(view.id);
  if (itemId === project.noteId) {
    const list = visibleViews.find((view) => view.kind === 'checklist' && usable(view));
    const board = visibleViews.find(
      (view) => view.kind === 'board' && view.groupBy === 'group' && usable(view),
    );
    // Leave the ordinary tools available if the visitor customizes or filters these views.
    if (documentHidden || !list || !board || filters.length || search) return null;
    const finish = () => {
      project.setMode('simple');
    };
    const show = (id: string) => () => {
      selectView(id);
    };
    const steps: Record<string, DemoTour> = {
      [DOCUMENT_VIEW]: { step: 'note', back: null, next: show(list.id), finish },
      [list.id]: { step: 'checklist', back: show(DOCUMENT_VIEW), next: show(board.id), finish },
      [board.id]: { step: 'board', back: show(list.id), next: finish, finish },
    };
    const current = steps[selectedViewId];
    if (!current) return null;
    const simple = project.mode !== 'note-tools';
    return {
      note: true,
      simple,
      toggle: () => {
        project.setMode(simple ? 'note-tools' : 'simple');
      },
      tour: project.mode === 'tour' ? current : null,
    };
  }

  // The larger example keeps its simple board and an explicit way into the full project.
  const board = visibleViews.find((view) => view.id === 'board');
  if (board?.kind !== 'board' || board.groupBy !== 'status' || !usable(board)) return null;
  const onBoard = selectedViewId === board.id;
  if (onBoard && (filters.length > 0 || search)) return null;
  const simple = onBoard && project.mode !== 'full';
  return {
    note: false,
    simple,
    tour: null,
    toggle: () => {
      if (!onBoard) selectView(board.id);
      project.setMode(simple ? 'full' : 'simple');
    },
  };
}
