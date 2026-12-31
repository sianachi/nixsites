import { type CellRef, parseCellKey, rangeContains } from '@nix/sheet';
import { ContextMenu, Text, cn, focusRingInset, gridRangeCell } from '@nix/ui';
import {
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';

import { FILL_SERIES_SHORTCUT } from '@nix/web-foundation/keyboard/shortcut-registry';
import { formatShortcut } from '@nix/web-foundation/lib/shortcuts';
import { type Item, type PropertyDefinition } from '@nix/web-collections/core/container-model';
import type { PlanOutcome, PlanWrite } from '@nix/web-collections/core/use-container';
import { type SortDirection } from '@nix/web-collections/core/view-state';
import { CellEditor } from '../sheet/cell-editor';
import {
  INITIAL_SELECTION,
  clamp,
  selectedRange,
  selectionReducer,
  type GridBounds,
} from '@nix/web-collections/sheet/selection';
import { FillSeriesOffer } from './fill-series-offer';
import { gridCellMenuItems } from './grid-cell-menu';
import { gridClipboardHandlers } from './grid-clipboard';
import { GridCell } from './grid-cell';
import { GUTTER_WIDTH, SCROLLER_HEIGHT_CLASS, cellId, pickRowHeight } from './grid-geometry';
import { GridHeader } from './grid-header';
import { TITLE_COLUMN_KEY } from '@nix/web-collections/core/columns';
import { cellFilterValues, cellText, summarizeRange, type SpreadsheetColumn } from './grid-model';
import { GridPropertyPanel } from './grid-property-panel';
import { GridToolbar } from './grid-toolbar';
import { canEditProperty, useGridEdit, usesPicker } from './use-grid-edit';
import { useGridKeys } from './use-grid-keys';
import { useFillOffer } from './use-fill-offer';
import { useGridViewport } from './use-grid-viewport';
import { useSelectionFollowsItem } from './use-selection-follows-item';

interface SpreadsheetGridProps {
  readonly items: readonly Item[];
  readonly columns: readonly SpreadsheetColumn[];
  readonly properties: readonly PropertyDefinition[];
  readonly sortBy: string | null;
  readonly direction: SortDirection;
  readonly onSort: (key: string, direction: SortDirection) => void;

  /** Writes one cell's edit and answers with the refusal, or null when stored. */
  readonly onWrite: (itemId: string, bag: Record<string, unknown>) => Promise<string | null>;

  /** Writes one gesture's worth of rows - paste, fill, clear - and answers for all of them. */
  readonly onWriteMany: (writes: readonly PlanWrite[]) => Promise<PlanOutcome>;

  readonly onOpen: (itemId: string) => void;

  /** Column menu: keep only the rows whose column holds this value. */
  readonly onFilterTo: (column: SpreadsheetColumn, values: readonly string[]) => void;

  /** Column menu: take a column out of the grid (it can be shown again from the chip above). */
  readonly onHide: (column: SpreadsheetColumn) => void;

  /** The view whose dragged column widths are kept per device (column-widths.ts). */
  readonly viewId: string;
}

export function SpreadsheetGrid(props: SpreadsheetGridProps): ReactNode {
  const {
    items,
    columns,
    properties,
    sortBy,
    direction,
    onSort,
    onWrite,
    onWriteMany,
    onOpen,
    onFilterTo,
    onHide,
    viewId,
  } = props;

  const [selection, dispatch] = useReducer(selectionReducer, INITIAL_SELECTION);

  // Fixed for this mount: a window moved between a mouse and a touch screen re-opens the view.
  const [rowHeight] = useState(pickRowHeight);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Tap-select mode for touch: no Shift key, so the first tap anchors and later taps extend.
  const [selecting, setSelecting] = useState(false);
  const anchoredRef = useRef(false);
  const editorRef = useRef<HTMLInputElement>(null);
  const menuCellRef = useRef<CellRef | null>(null);
  // The cell last reached while the mouse button is held after pressing a cell: a drag selection.
  const dragRef = useRef<CellRef | null>(null);

  const bounds: GridBounds = { rows: items.length, cols: columns.length };
  const active = clamp(selection.active, bounds);
  const {
    notice,
    setNotice,
    propertyEdit,
    propertyRefusal,
    propertyPanelRef,
    editedItem,
    editedProperty,
    closePropertyEdit,
    commitProperty,
    applyPlan,
    commitDraft,
    cancelEdit,
    beginEdit,
  } = useGridEdit({
    items,
    columns,
    properties,
    selection,
    dispatch,
    bounds,
    active,
    scrollerRef,
    onWrite,
    onWriteMany,
    onOpen,
  });
  const activeColumn = columns[active.col];
  const activeItem = items[active.row];
  const activeProperty = properties.find((property) => property.key === activeColumn?.key);

  useSelectionFollowsItem({
    items,
    active,
    bounds,
    navigating: selection.mode === 'nav',
    dispatch,
    setNotice,
  });

  const {
    scroll,
    setScroll,
    viewport,
    widths,
    offsets,
    totalWidth,
    totalHeight,
    visibleRows,
    visibleCols,
    activeTop,
    activeLeft,
    activeWidth,
  } = useGridViewport({ viewId, columns, rowCount: items.length, rowHeight, active, scrollerRef });

  const range = selectedRange(selection);
  const rangeIsCell = range.startRow === range.endRow && range.startCol === range.endCol;

  const summary = rangeIsCell ? null : summarizeRange(range, items, columns);
  const selectedCount = (range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1);
  const selectionSummary =
    summary === null
      ? null
      : [
          `${String(summary.filled)} filled`,
          ...(summary.numbers === 0
            ? []
            : [
                ...(summary.numbers === selectedCount
                  ? []
                  : [
                      String(summary.numbers) +
                        ' of ' +
                        String(selectedCount) +
                        ' cells included (' +
                        summary.contributors.join(', ') +
                        (summary.numbers > summary.contributors.length ? ', …' : '') +
                        ')',
                    ]),
                `Sum ${roundTo2(summary.sum)}`,
                `Avg ${roundTo2(summary.sum / summary.numbers)}`,
                `Min ${roundTo2(summary.min)}`,
                `Max ${roundTo2(summary.max)}`,
              ]),
        ].join(' · ');

  const { fillOffer, patternedColumn, dismiss } = useFillOffer(
    range,
    selection.mode === 'nav',
    items,
    columns,
  );

  /** Selects the rectangle between two cells; a draft that cannot be stored keeps its editor. */
  function selectBlock(from: CellRef, to: CellRef): void {
    if (bounds.rows === 0 || bounds.cols === 0) return;
    scrollerRef.current?.focus({ preventScroll: true });
    if (selection.mode === 'edit' && !commitDraft('stay')) return;
    dispatch({ type: 'moveTo', ref: from, extend: false });
    dispatch({ type: 'moveTo', ref: to, extend: true });
  }
  function selectAll(): void {
    selectBlock({ row: 0, col: 0 }, { row: bounds.rows - 1, col: bounds.cols - 1 });
  }

  const { onGridKeyDown, fillSeries, fillDown } = useGridKeys({
    items,
    columns,
    selection,
    dispatch,
    bounds,
    active,
    range,
    viewportHeight: viewport.height,
    rowHeight,
    applyPlan,
    beginEdit,
    setNotice,
    selectAll,
  });

  const clipboard = gridClipboardHandlers(
    items,
    columns,
    range,
    selection.mode === 'edit',
    setNotice,
    applyPlan,
  );

  const gridId = useId();
  const hintId = `${gridId}-hint`;

  // The editor overlay takes focus when an edit begins; focus returns to the scroller on commit.
  useEffect(() => {
    if (selection.mode === 'edit') {
      editorRef.current?.focus();
      editorRef.current?.select();
    }
  }, [selection.mode]);

  // Releasing the button anywhere ends a drag selection, even outside the grid.
  useEffect(() => {
    const end = (): void => {
      dragRef.current = null;
    };
    window.addEventListener('mouseup', end);
    return () => {
      window.removeEventListener('mouseup', end);
    };
  }, []);

  function dragOver(event: ReactMouseEvent<HTMLDivElement>): void {
    if (dragRef.current === null) return;
    if (event.buttons !== 1) {
      dragRef.current = null;
      return;
    }
    const ref = parseCellKey(
      event.target instanceof Element
        ? (event.target.closest('[data-sheet-cell]')?.getAttribute('data-sheet-cell') ?? '')
        : '',
    );
    if (ref === null || (ref.row === dragRef.current.row && ref.col === dragRef.current.col)) {
      return;
    }
    dragRef.current = ref;
    dispatch({ type: 'moveTo', ref, extend: true });
  }

  function captureMenuCell(target: EventTarget | null): void {
    menuCellRef.current =
      target instanceof Element
        ? parseCellKey(target.closest('[data-sheet-cell]')?.getAttribute('data-sheet-cell') ?? '')
        : null;
  }

  /**
   * Mouse down rather than click so a shift-click extends the range from the pressed corner, and a
   * drag from here (`dragOver`) extends it to the cell under the pointer.
   *
   * Whether the grid already held focus, checked before we take it below, is what tells a tap that
   * lands on the already-active cell apart from the tap that first brought that cell to life: the
   * former is a person asking to edit or open what they can already see is selected, the latter is
   * the ordinary first touch that only selects. Without this, a touch or mouse user could select a
   * cell but never edit or open one without a double-click or the keyboard.
   */
  function pressCell(
    event: ReactMouseEvent<HTMLDivElement>,
    item: Item,
    column: SpreadsheetColumn,
    row: number,
    col: number,
  ): void {
    if (event.button !== 0) return;
    const isActive = row === active.row && col === active.col;
    const isTitle = column.key === TITLE_COLUMN_KEY;
    const alreadyFocused =
      scrollerRef.current !== null && document.activeElement === scrollerRef.current;
    event.preventDefault();
    scrollerRef.current?.focus({ preventScroll: true });
    // A draft that fails coercion keeps its editor open: moving the selection
    // out from under it would throw away the typed text with the notice still
    // claiming it can be corrected.
    if (selection.mode === 'edit' && !commitDraft('stay')) {
      return;
    }
    if (selecting) {
      dispatch({ type: 'moveTo', ref: { row, col }, extend: anchoredRef.current });
      anchoredRef.current = true;
      return;
    }
    if (alreadyFocused && isActive && !event.shiftKey) {
      if (isTitle) {
        onOpen(item.id);
      } else {
        beginEdit('open', cellText(item, column));
      }
      return;
    }
    dispatch({ type: 'moveTo', ref: { row, col }, extend: event.shiftKey });
    // A press only selects, picker cells included; the second press, Enter or typing opens it.
    if (!event.shiftKey) dragRef.current = { row, col };
  }

  function openCell(item: Item, column: SpreadsheetColumn): void {
    if (column.key === TITLE_COLUMN_KEY) {
      onOpen(item.id);
    } else {
      beginEdit('open', cellText(item, column));
    }
  }

  // design-token-exempt: the editor overlay, header strip and scrollable canvas sit at grid
  // geometry computed at runtime.
  const editorStyle = {
    top: `${String(activeTop)}px`,
    left: `${String(activeLeft)}px`,
    width: `${String(activeWidth)}px`,
    height: `${String(rowHeight)}px`,
  };
  const headerStripStyle = {
    width: `${String(totalWidth)}px`,
    height: `${String(rowHeight)}px`,
    transform: `translateX(-${String(scroll.left)}px)`,
  };
  // The gutter cell is a row tall and the gutter wide: grid geometry, not a design-scale value.
  const gutterCellStyle = (row: number) => ({
    top: `${String(row * rowHeight)}px`,
    width: `${String(GUTTER_WIDTH)}px`,
    height: `${String(rowHeight)}px`,
    transform: `translateX(${String(scroll.left)}px)`,
  });
  const canvasStyle = { width: `${String(totalWidth)}px`, height: `${String(totalHeight)}px` };

  return (
    <div className="min-w-0 max-w-full">
      <GridToolbar
        hintId={hintId}
        editing={selection.mode === 'edit'}
        onApply={() => {
          commitDraft('stay');
        }}
        onCancel={cancelEdit}
        activeColumnLabel={activeColumn?.label}
        activeItemTitle={activeItem?.title}
        canEdit={canEditProperty(activeProperty)}
        usesPopover={usesPicker(activeProperty) || propertyEdit !== null}
        popoverOpen={
          propertyEdit !== null && editedItem !== undefined && editedProperty !== undefined
        }
        popoverLabel={`Edit ${editedProperty?.label ?? activeColumn?.label ?? 'property'} for ${
          range.endRow > range.startRow
            ? `${String(range.endRow - range.startRow + 1)} rows`
            : (editedItem?.title ?? activeItem?.title ?? '') || 'Untitled'
        }`}
        selecting={selecting}
        onToggleSelecting={() => {
          anchoredRef.current = false;
          setSelecting((on) => !on);
        }}
        canFillDown={range.endRow > range.startRow}
        onFillDown={fillDown}
        selectionLabel={
          rangeIsCell
            ? null
            : `${String(range.endRow - range.startRow + 1)} × ${String(range.endCol - range.startCol + 1)} selected`
        }
        selectionSummary={selectionSummary}
        onPopoverOpenChange={(open) => {
          if (!open) closePropertyEdit();
          else if (activeColumn !== undefined && activeItem !== undefined) {
            beginEdit('open', cellText(activeItem, activeColumn));
          }
        }}
        popoverContent={({ close }) => (
          <GridPropertyPanel
            panelRef={propertyPanelRef}
            item={editedItem}
            property={editedProperty}
            refusal={propertyRefusal}
            onCommit={commitProperty}
            onEscape={() => {
              closePropertyEdit(false);
              requestAnimationFrame(() => scrollerRef.current?.focus({ preventScroll: true }));
            }}
            onDone={() => {
              close();
              requestAnimationFrame(() => scrollerRef.current?.focus({ preventScroll: true }));
            }}
          />
        )}
        onEdit={() => {
          if (activeColumn !== undefined && activeItem !== undefined)
            beginEdit('open', cellText(activeItem, activeColumn));
        }}
      />

      {totalWidth > viewport.width ? (
        <Text
          as="p"
          variant="caption"
          tone="muted"
          className="hidden py-1 any-pointer-coarse:block"
        >
          Scroll sideways to see more columns.
        </Text>
      ) : null}

      <GridHeader
        columns={columns}
        visibleCols={visibleCols}
        offsets={offsets}
        widths={widths}
        headerStripStyle={headerStripStyle}
        sortBy={sortBy}
        direction={direction}
        onSort={onSort}
        viewId={viewId}
        rowHeight={rowHeight}
        pinShift={scroll.left}
        valuesOf={(column) =>
          activeItem === undefined ? [] : cellFilterValues(activeItem, column)
        }
        onSelectAll={selectAll}
        onSelectColumn={(col) => {
          selectBlock({ row: 0, col }, { row: bounds.rows - 1, col });
        }}
        onFilterTo={onFilterTo}
        onHide={onHide}
      />

      {/* The body: the one real scroller, and the keyboard's home. */}
      <ContextMenu
        label="Spreadsheet cell actions"
        items={() =>
          gridCellMenuItems(menuCellRef.current ?? active, items, columns, properties, {
            onOpen,
            commitDraft,
            dispatch,
            beginEdit,
            applyPlan,
          })
        }
      >
        {(target) => (
          <div
            {...target}
            ref={scrollerRef}
            role="grid"
            aria-label="Spreadsheet of items"
            aria-describedby={hintId}
            aria-rowcount={bounds.rows}
            aria-colcount={bounds.cols}
            aria-activedescendant={selection.mode === 'edit' ? undefined : cellId(gridId, active)}
            aria-multiselectable="true"
            tabIndex={0}
            onContextMenuCapture={(event) => {
              captureMenuCell(event.target);
            }}
            onPointerDownCapture={(event) => {
              captureMenuCell(event.target);
            }}
            onKeyDownCapture={() => {
              menuCellRef.current = null;
            }}
            onKeyDown={onGridKeyDown}
            onMouseMove={dragOver}
            onScroll={(event) => {
              // Identity-guarded: scroll events between window boundaries, overscroll bounce and
              // single-axis wheels must not re-render a few hundred cells to change nothing.
              const { scrollTop, scrollLeft } = event.currentTarget;
              setScroll((current) =>
                current.top === scrollTop && current.left === scrollLeft
                  ? current
                  : { top: scrollTop, left: scrollLeft },
              );
            }}
            {...clipboard}
            className={cn(
              'relative min-w-0 max-w-full overflow-auto overscroll-contain outline-none',
              SCROLLER_HEIGHT_CLASS,
              focusRingInset,
            )}
          >
            <div className="relative" role="presentation" style={canvasStyle}>
              {visibleRows.map((row) => {
                const item = items[row];
                if (item === undefined) {
                  return null;
                }
                return (
                  <div key={item.id} role="row" aria-rowindex={row + 1} className="contents">
                    {/* The row number selects the row; pinned like the title column. */}
                    <div
                      role="rowheader"
                      className={cn(
                        'absolute left-0 z-[2] border-b border-r border-divider',
                        row >= range.startRow && row <= range.endRow
                          ? gridRangeCell
                          : 'bg-view-header text-muted',
                      )}
                      style={gutterCellStyle(row)}
                    >
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`Select row ${String(row + 1)}: ${item.title || 'Untitled'}`}
                        className="h-full w-full text-xs tabular-nums"
                        onMouseDown={(event) => {
                          event.preventDefault();
                          selectBlock({ row, col: 0 }, { row, col: bounds.cols - 1 });
                        }}
                        onClick={(event) => {
                          // A keyboard or assistive click carries no mousedown.
                          if (event.detail === 0) {
                            selectBlock({ row, col: 0 }, { row, col: bounds.cols - 1 });
                          }
                        }}
                      >
                        {row + 1}
                      </button>
                    </div>
                    {visibleCols.map((col) => {
                      const column = columns[col];
                      if (column === undefined) {
                        return null;
                      }
                      return (
                        <GridCell
                          key={column.key}
                          gridId={gridId}
                          item={item}
                          column={column}
                          row={row}
                          col={col}
                          rowHeight={rowHeight}
                          left={offsets[col] ?? 0}
                          width={widths[col] ?? 0}
                          isActive={row === active.row && col === active.col}
                          inRange={!rangeIsCell && rangeContains(range, { row, col })}
                          onMouseDown={(event) => {
                            pressCell(event, item, column, row, col);
                          }}
                          onDoubleClick={() => {
                            openCell(item, column);
                          }}
                          onOpen={() => {
                            onOpen(item.id);
                          }}
                          pinShift={col === 0 ? scroll.left : 0}
                        />
                      );
                    })}
                  </div>
                );
              })}

              {selection.mode === 'edit' &&
              activeColumn !== undefined &&
              activeItem !== undefined ? (
                <CellEditor
                  ref={editorRef}
                  ariaLabel={`Edit ${activeColumn.label} for ${activeItem.title || 'Untitled'}`}
                  value={selection.draft}
                  onChange={(event) => {
                    dispatch({ type: 'setDraft', draft: event.target.value });
                  }}
                  onCommit={commitDraft}
                  onCancel={cancelEdit}
                  onBlur={() => {
                    // A genuine click-away commits, as in every spreadsheet. This blur fires
                    // synchronously inside the cell handler's focus() call, BEFORE that handler's own
                    // commitDraft - so this is the call that commits on a click-away, and the settled
                    // flag is what keeps the cell handler's later call from committing twice.
                    if (selection.mode === 'edit') {
                      commitDraft('stay');
                    }
                  }}
                  position={editorStyle}
                  // Chosen from the stored value, so the editor never swaps element mid-edit.
                  multiline={
                    activeColumn.type === 'long_text' ||
                    /[\r\n]/.test(cellText(activeItem, activeColumn))
                  }
                />
              ) : null}
            </div>
          </div>
        )}
      </ContextMenu>

      {fillOffer === null || patternedColumn === null ? null : (
        <FillSeriesOffer
          columnLabel={patternedColumn.column.label}
          describe={patternedColumn.describe}
          preview={patternedColumn.preview}
          rows={fillOffer.rows}
          otherColumns={fillOffer.columns.length - 1}
          shortcut={formatShortcut(FILL_SERIES_SHORTCUT)}
          onFill={() => {
            fillSeries();
            dismiss();
            scrollerRef.current?.focus({ preventScroll: true });
          }}
          onDismiss={() => {
            dismiss();
            scrollerRef.current?.focus({ preventScroll: true });
          }}
        />
      )}

      {/* Always mounted so the announcement fires the moment a sentence appears; the visible
          chrome only draws when there is something to read, so an empty region is not a stray
          rule under the grid. */}
      <Text
        variant="note"
        as="p"
        role="status"
        className={notice === null ? '' : 'border-t border-divider px-3 py-1'}
      >
        {notice}
      </Text>
    </div>
  );
}

function roundTo2(value: number): string {
  return String(Math.round(value * 100) / 100);
}
