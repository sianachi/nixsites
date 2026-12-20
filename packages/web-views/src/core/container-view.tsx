import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  Suspense,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Button, Text } from '@nix/ui';
import {
  useCoarsePointer,
  useNarrowViewport,
  useRoomForAnotherPane,
} from '@nix/web-foundation/layout/viewport';
import { ZenPresentationContext } from '@nix/web-foundation/layout/zen-presentation';
import { useOptionalItemCommands } from '@nix/web-collections/items/item-commands-context';
import { useItemDialog } from '@nix/web-foundation/lib/item-dialog-context';

import { EmptyPanel, ErrorPanel } from '@nix/web-foundation/components/states/status-panels';
import type { View } from '@nix/web-collections/core/container-model';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { VIEW_GUTTER } from '@nix/web-collections/core/view-gutter';
import { ClickSelectsContext } from '@nix/web-collections/core/item-open-click';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { resolveOpenMode } from '@nix/web-collections/core/open-policy';
import { ruleConditions } from '@nix/web-collections/core/filter-rules';
import { CleanUpTitles } from './clean-up-titles';
import { SelectionBar } from './selection-bar';
import {
  useItemSelection,
  useSelectionShortcuts,
} from '@nix/web-collections/core/use-item-selection';
import { capabilitiesOf, DRAG_EFFECT_COPY } from '@nix/web-collections/core/view-capabilities';
import { findViewKind } from './view-kinds';
import { ViewItemVisibility } from './view-item-visibility';
import { ViewTools, type ViewToolsPlacement } from './view-tools';
import { useViewState } from '@nix/web-collections/core/view-state';

/**
 * An item's children, drawn the way the chosen view says.
 *
 * Only the contents. The switcher, the configuration buttons and the item's own heading belong to
 * the screen around this, because that screen also has to offer the item's *body* - and a control
 * that chose between the body and a view could not live inside the thing it chooses.
 */

export interface ContainerViewProps {
  readonly container: ContainerData;

  /** The chosen view, or null when the item offers none. */
  readonly view: View | null;

  readonly onOpen: (itemId: string) => void;

  /** Opens in another pane, when the screen around this view offers one. */
  readonly onOpenBeside?: ((itemId: string) => void) | undefined;

  /** Opens as a pinned document tab, for views set to open in a new tab. */
  readonly onOpenPinned?: ((itemId: string) => void) | undefined;

  /** The screen around this view draws its search and options in the view switcher's row. */
  readonly toolsInRow?: boolean;
}

export function ContainerView({
  container,
  view,
  onOpen,
  onOpenBeside,
  onOpenPinned,
  toolsInRow = false,
}: ContainerViewProps): ReactNode {
  const openDialog = useItemDialog();
  const narrow = useNarrowViewport();
  const coarse = useCoarsePointer();
  const roomForPane = useRoomForAnotherPane();
  // One policy decides how an activated row opens; see open-policy.ts.
  const mode = resolveOpenMode({
    view,
    narrow,
    canOpenBeside: roomForPane && onOpenBeside !== undefined,
  });
  const recordView = view?.kind === 'list' || view?.kind === 'sheet' || view?.kind === 'query';
  const calendarView = view?.kind === 'calendar' && view.dateProperty !== null;
  const timelineView = view?.kind === 'timeline' && view.dateProperty !== null;
  const galleryView = view?.kind === 'gallery' && container.itemId !== null;
  const [grid, setGrid] = useState(false);

  // One selection for whatever the view draws (requirement 7). Rows that leave the container -
  // moved, deleted, filtered by somebody else - leave the selection with them.
  const capabilities = capabilitiesOf(view?.kind ?? 'list');
  const selection = useItemSelection();
  const commands = useOptionalItemCommands();
  const childIds = container.children.map((child) => child.id);
  const childKey = childIds.join('\u0000');
  useEffect(() => {
    selection.prune(childKey.length === 0 ? [] : childKey.split('\u0000'));
    // `prune` is stable; the join is what changes when the children do.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `prune` is stable; the joined child ids change when the children do.
  }, [childKey]);
  const selecting = capabilities.select && !container.locked;
  // What the view says it draws, for Select all and Cmd/Ctrl-A: filters live in the view, so it reports.
  const [shown, setShown] = useState<readonly string[]>([]);
  // A mode whose host is absent (`tab` inside a dialog, say) falls back to `onOpen`.
  const openInDialog: (itemId: string, rows?: readonly string[]) => void = (itemId, rows) => {
    if (openDialog === null) onOpen(itemId);
    else if (view?.kind === 'board') openDialog(itemId, { kind: 'comments' });
    else if (recordView) {
      const fields =
        view.kind === 'query' && view.columns.length === 0
          ? [...new Set(ruleConditions(view.filters).map((rule) => rule.property))]
          : view.columns;
      openDialog(itemId, { kind: 'record', fields, rows: rows ?? shown });
    } else if (calendarView && view.dateProperty !== null) {
      openDialog(itemId, {
        kind: 'event',
        startKey: view.dateProperty,
        endKey: view.endDateProperty,
      });
    } else if (timelineView && view.dateProperty !== null && container.itemId !== null) {
      openDialog(itemId, {
        kind: 'dependencies',
        containerId: container.itemId,
        startKey: view.dateProperty,
        endKey: view.endDateProperty,
      });
    } else if (galleryView) {
      openDialog(itemId, {
        kind: 'review',
        containerId: container.itemId,
        coverKey: view.coverProperty,
        rows: rows ?? shown,
      });
    } else openDialog(itemId);
  };
  const open = {
    page:
      narrow && (recordView || calendarView || timelineView || galleryView) && view.open == null
        ? openInDialog
        : onOpen,
    dialog: openInDialog,
    beside: onOpenBeside ?? onOpen,
    tab: onOpenPinned ?? onOpen,
    // Not what a click does (it selects); the double-click, Enter and menu Open target.
    none: onOpen,
  }[mode];
  const [trayActions, setTrayActions] = useState<ReactNode>(null);
  const show = useCallback((ids: readonly string[]): void => {
    setShown((current) =>
      current.length === ids.length && current.every((id, index) => id === ids[index])
        ? current
        : ids,
    );
  }, []);
  const paneRef = useRef<HTMLDivElement>(null);
  // Identity matters: the shortcut listener re-attaches whenever this changes.
  const shownIds = useCallback(() => shown, [shown]);
  useSelectionShortcuts(paneRef, selection, shownIds);
  const allShownSelected = shown.every((id) => selection.selected.has(id));
  const dropDeleted = (deleted: readonly string[]): void => {
    const gone = new Set(deleted);
    selection.setAll([...selection.selected].filter((id) => !gone.has(id)));
  };
  const selectionBar = selecting ? (
    <SelectionBar
      count={selection.selected.size}
      shownCount={allShownSelected ? 0 : shown.length}
      onSelectAll={() => {
        selection.setAll(shown);
      }}
      onMove={
        commands === null || !capabilities.move
          ? undefined
          : () => {
              commands.moveItems(
                [...selection.selected],
                new Map(
                  container.children
                    .filter((child) => selection.selected.has(child.id))
                    .map((child) => [child.id, child.parentId]),
                ),
              );
            }
      }
      onDelete={
        commands === null || !capabilities.delete
          ? undefined
          : () => {
              void commands
                .deleteItems(
                  container.children
                    .filter((item) => selection.selected.has(item.id))
                    .map((item) => ({ ...item, seq: Number(item.seq) })),
                )
                .then(dropDeleted);
            }
      }
      onClear={selection.clear}
    >
      {trayActions}
    </SelectionBar>
  ) : null;
  // What a drop does here, said before it happens rather than discovered afterwards.
  const presentation = useContext(ZenPresentationContext);
  const dragHint =
    capabilities.drag === null ||
    container.locked ||
    coarse ||
    presentation?.collectionTools === false ? null : (
      <Text as="p" variant="caption" tone="muted">
        {DRAG_EFFECT_COPY[capabilities.drag]}
      </Text>
    );
  const selectionValue = {
    selected: selection.selected,
    toggle: selection.toggle,
    capabilities,
    shown,
    show,
    openBeside: roomForPane ? onOpenBeside : undefined,
    setTrayActions,
  };
  // One view-level tool beside search and filters, never a row of its own: in this view's tools
  // row, or in the screen's when it draws the tools beside the view switcher.
  const toolSlot = useContext(ViewToolSlot);
  const cleanUp = selecting ? (
    <CleanUpTitles container={container} shown={shown} selected={selection.selected} />
  ) : null;
  const tools = toolsInRow ? null : (
    <ContainerViewTools container={container} view={view} placement="inline" extra={cleanUp} />
  );
  if (narrow && view?.kind === 'sheet')
    return (
      <div className={VIEW_GUTTER}>
        {tools}
        <Button
          variant="ghost"
          onClick={() => {
            setGrid(!grid);
          }}
        >
          {grid ? 'Show record list' : 'Show spreadsheet grid'}
        </Button>
        {grid ? (
          <ViewItemVisibility container={container} view={view}>
            {(visible) =>
              renderContent(visible, view, open, open === openInDialog ? open : undefined)
            }
          </ViewItemVisibility>
        ) : (
          <ViewItemVisibility container={container} view={view}>
            {(visible) =>
              findViewKind('list')?.render({
                container: visible,
                view,
                onOpen: open,
                onOpenWithRows: open === openInDialog ? open : undefined,
              })
            }
          </ViewItemVisibility>
        )}
      </div>
    );
  return (
    <ClickSelectsContext value={mode === 'none'}>
      <ItemSelectionContext value={selecting ? selectionValue : null}>
        <div
          ref={paneRef}
          className={view?.kind === 'chat' ? `${VIEW_GUTTER} h-full` : VIEW_GUTTER}
        >
          {tools}
          {toolsInRow && toolSlot !== null && cleanUp !== null
            ? createPortal(cleanUp, toolSlot)
            : null}
          {dragHint}
          <ViewItemVisibility container={container} view={view}>
            {(visible) =>
              renderContent(visible, view, open, open === openInDialog ? open : undefined)
            }
          </ViewItemVisibility>
          {selectionBar}
        </div>
      </ItemSelectionContext>
    </ClickSelectsContext>
  );
}

/**
 * Where a screen that draws the tools in the view switcher's row (`toolsInRow`) wants the view's
 * own extra tool: an element in that row. The view portals into it, since the row and the view
 * are siblings on the screen. Null everywhere else.
 */
export const ViewToolSlot = createContext<HTMLElement | null>(null);

/**
 * Search, sort and saved filters for a view. Drawn inline above the contents, or - with
 * `placement="row"` - handed to the view switcher so they share its row.
 */
export function ContainerViewTools({
  container,
  view,
  placement,
  extra = null,
}: {
  readonly container: ContainerData;
  readonly view: View | null;
  readonly placement: ViewToolsPlacement;
  /** One more view-level tool for the same row (Clean up titles). */
  readonly extra?: ReactNode;
}): ReactNode {
  const viewState = useViewState();
  const descriptor = view === null ? null : findViewKind(view.kind);
  if (container.status !== 'ready' || container.locked) return null;
  if (!(view === null || descriptor?.appliesSavedFilters === true || view.kind === 'query')) {
    // A view with no search or filters still gets the extra tool, in the same row shape.
    return placement === 'row' || extra === null ? (
      extra
    ) : (
      <div className="flex min-w-0 flex-wrap items-center gap-2 pb-3 empty:hidden">{extra}</div>
    );
  }
  return (
    <ViewTools
      extra={extra}
      key={`${container.itemId ?? 'root'}:${view?.id ?? 'default'}`}
      placement={placement}
      view={view}
      schema={container.schema?.properties ?? []}
      viewState={viewState}
      onSave={async (filters) => {
        const stored = container.views?.views ?? [];
        if (view === null || !stored.some((candidate) => candidate.id === view.id)) {
          return 'This view is no longer available. Reload it before saving filters.';
        }
        return container.setViews(
          stored.map((candidate) =>
            candidate.id === view.id ? { ...candidate, filters: [...filters] } : candidate,
          ),
        );
      }}
    />
  );
}

function renderContent(
  container: ContainerData,
  view: View | null,
  onOpen: (itemId: string) => void,
  onOpenWithRows?: (itemId: string, rows: readonly string[]) => void,
): ReactNode {
  // Before any view: a lock withholds the children every view draws from, and a view drawn over
  // nothing would read as an empty item.
  if (container.locked) {
    return (
      <EmptyPanel
        title="This is locked"
        detail="What is inside is hidden until you unlock it with its password."
      />
    );
  }

  // No views configured at all is not a broken state: it is every item nobody has set one up on,
  // which is most of them. A list is the sensible default because it needs no configuration - it
  // has titles to show even with no schema.
  if (view === null) {
    return findViewKind('list')?.renderUnconfigured?.({ container, onOpen });
  }

  // The registry decides, rather than a switch with a default arm. That arm used to catch 'list'
  // and therefore also caught anything new, so a kind added to the type but not to the dispatch
  // rendered as a list and looked like it had worked.
  const descriptor = findViewKind(view.kind);

  if (descriptor === null) {
    // The shared error panel rather than a local shape of this file's own. A view that cannot be
    // drawn is the same fact whether the kind is unknown to this build or the configuration has
    // drifted, and the two used to be drawn differently for no reason but where they were written.
    return (
      <ErrorPanel
        title="This build cannot render that view"
        detail={`"${view.name}" is a ${view.kind} view, which this version of Nix does not know how to draw. It has not been changed or removed.`}
      />
    );
  }

  return (
    <Suspense fallback={null}>
      {descriptor.render({ container, view, onOpen, onOpenWithRows })}
    </Suspense>
  );
}
