import { checkUndo } from '../core/property-undo';
import { ScrollRegion, Button, Icon, Text, cn, focusRing, UndoRefusal, useUndo } from '@nix/ui';
import { ArrowRightLeft, CircleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';

import { useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import type { Item, View } from '@nix/web-collections/core/container-model';
import {
  ShownItems,
  useOptionalItemSelection,
} from '@nix/web-collections/core/item-selection-context';
import { CreateItemControl } from '../core/create-item-control';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { groupItems, type AxisGroup } from '@nix/web-collections/core/view-axis';
import { drawable, undrawable, useViewChrome } from '../core/view-chrome';
import { useViewState } from '@nix/web-collections/core/view-state';
import {
  cellValue,
  quadrantTint,
  resolveAxes,
  type CellAddress,
  type MatrixAxes,
} from './matrix-axes';
import { MatrixCard, type CellChoice } from './matrix-card';
import { BulkMove } from './matrix-bulk';
import { isDone, listFields } from '../list/list-fields';
import { CellCards, ColumnHeader, LoadLine } from './matrix-cells';
import { loadField, readShowEmpty, writeShowEmpty } from './matrix-load';

/**
 * The matrix (plan 3.5): cards in a grid of cells, placed by two properties at once - rows by the
 * view's `rowBy`, columns by its `groupBy`, the board's own field.
 *
 * **A cell is two property values, never a placement.** Exactly as a board's column is its
 * property value, a card's cell here is its row value and its column value and nothing stored
 * against the view. Dragging a card to another cell writes both properties in one update, so the
 * move is a single edit everybody sees, and it can never land half-done with one axis moved.
 *
 * **Drag is never the only way.** Every card carries a "Move to" select naming each cell, which
 * writes the same two values the drag does: a keyboard, a screen reader and a touch screen with
 * assistive technology all reach it, and the two gestures cannot drift apart.
 *
 * **A real table.** Row and column headers are `<th>`s, so a screen reader announces "Urgent,
 * Important" on entering a cell rather than leaving somebody to count. On a phone the table would
 * not fit, so it is drawn as one section per row instead, each listing its cells by column name.
 */

export interface MatrixViewProps {
  readonly container: ContainerData;
  readonly view: View;
  readonly onOpen: (itemId: string) => void;
}

export function MatrixView(props: MatrixViewProps): ReactNode {
  const { container, view, onOpen } = props;
  const viewState = useViewState();
  const narrow = useNarrowViewport();
  const [showEmpty, setShowEmpty] = useState(() => readShowEmpty(view.id));
  const [dragged, setDragged] = useState<string | null>(null);
  const selection = useOptionalItemSelection();
  const latestSelection = useRef(selection);
  useEffect(() => {
    latestSelection.current = selection;
  });
  const [moveError, setMoveError] = useState<{
    readonly reason: string;
    readonly moved: number;
    readonly failed: ReadonlySet<string>;
    readonly to: CellAddress;
    readonly bulk: boolean;
  } | null>(null);
  const [dropCell, setDropCell] = useState<string | null>(null);
  // After a move the card is drawn in its new cell as a new element, so focus is put back on its
  // title once that render lands - the way the outline keeps focus on a moved row.
  const undo = useUndo();
  // The cards that just landed in a cell, drawn in with an entrance.
  const [landed, setLanded] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef(container);
  useEffect(() => {
    latest.current = container;
  });
  const titleRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    const element = titleRefs.current.get(target);
    if (element !== undefined) {
      pendingFocus.current = null;
      element.focus();
    }
  });
  const properties = container.schema?.properties ?? [];
  const doneFields = listFields(properties);
  const resolution = resolveAxes(properties, view);

  const chrome = useViewChrome({
    container,
    viewState,
    subject: 'this matrix',
    drawable:
      resolution.kind === 'ready'
        ? drawable(resolution.axes)
        : undrawable<MatrixAxes>({ title: resolution.title, detail: resolution.detail }),
    emptyTitle: 'Nothing in here yet',
    emptyDetail: 'Items added to this one appear in the matrix as cards.',
    emptyAction: <CreateItemControl label="Add the first item" onCreate={container.create} />,
    filtered: (total) => ({
      title: 'No items match the filters',
      detail: `This holds ${String(total)} items. The filters in the address are hiding all of them.`,
    }),
    savedRules: view.filters,
    view,
    sortBy: viewState.sortBy ?? view.sortBy,
    descending:
      viewState.sortBy === null ? view.sortDescending : viewState.direction === 'descending',
  });

  if (chrome.kind === 'chrome') {
    return chrome.node;
  }

  const { rows, columns } = chrome.drawable;
  const rowGroups = groupItems(rows, chrome.items, [], showEmpty);
  const columnGroups = groupItems(columns, chrome.items, view.groupOrder, showEmpty);
  const cellItems = (address: CellAddress): readonly Item[] =>
    chrome.items.filter(
      (item) => rows.groupOf(item) === address.row && columns.groupOf(item) === address.column,
    );
  const cardFields = view.columns.flatMap((key) => {
    if (key === rows.key || key === columns.key) return [];
    const definition = properties.find((candidate) => candidate.key === key);
    return definition === undefined ? [] : [definition];
  });

  const rowAll = groupItems(rows, chrome.items, [], true);
  const columnAll = groupItems(columns, chrome.items, view.groupOrder, true);
  const labelOf = (address: CellAddress): string =>
    `${rowAll.find((g) => g.group === address.row)?.label ?? ''}, ${columnAll.find((g) => g.group === address.column)?.label ?? ''}`;
  const tintOf = (address: CellAddress): string =>
    quadrantTint(
      rowAll.findIndex((g) => g.group === address.row),
      columnAll.findIndex((g) => g.group === address.column),
    );

  function moveMany(list: readonly Item[], to: CellAddress, bulk = false): void {
    const writeRow = rows.valueFor;
    const writeColumn = columns.valueFor;
    if (writeRow === undefined || writeColumn === undefined) return;
    const moving = list
      .map((item) => ({ item, from: { row: rows.groupOf(item), column: columns.groupOf(item) } }))
      .filter(({ from }) => from.row !== to.row || from.column !== to.column);
    if (moving[0] === undefined) return;
    setMoveError(null);
    pendingFocus.current = moving[0].item.id;
    // Both axes in one write per card: a move is one edit, and it either lands whole or not at all.
    void Promise.all(
      moving.map(async (entry) => ({
        ...entry,
        failure: await container.setProperties(entry.item.id, {
          [rows.key]: writeRow(to.row),
          [columns.key]: writeColumn(to.column),
        }),
      })),
    ).then((results) => {
      const landedCards = results.filter((result) => result.failure === null);
      const failed = results.filter((result) => result.failure !== null);
      const reason = failed[0]?.failure;
      if (reason != null) {
        setMoveError({
          reason,
          moved: landedCards.length,
          failed: new Set(failed.map(({ item }) => item.id)),
          to,
          bulk,
        });
      }
      if (bulk) {
        const current = latestSelection.current;
        for (const { item } of landedCards) {
          if (current?.selected.has(item.id)) current.toggle(item.id, current.shown);
        }
      }
      const first = landedCards[0];
      if (first === undefined) return;
      const ids = landedCards.map((result) => result.item.id);
      setLanded(new Set(ids));
      const what =
        landedCards.length === 1
          ? first.item.title || 'Untitled'
          : `${String(landedCards.length)} cards`;
      const remaining = new Set(landedCards);
      undo.push(`Moved ${what} to ${labelOf(to)}`, async () => {
        pendingFocus.current = first.item.id;
        setLanded(new Set([...remaining].map(({ item }) => item.id)));
        const failures = await Promise.all(
          [...remaining].map(async (result) => {
            const refusal = await latest.current.setProperties(result.item.id, {
              [rows.key]: writeRow(result.from.row),
              [columns.key]: writeColumn(result.from.column),
            });
            if (refusal === null) remaining.delete(result);
            return refusal;
          }),
        );
        const error = failures.find((failure) => failure !== null);
        if (error != null) throw new UndoRefusal(error);
      });
    });
  }
  const move = (item: Item, to: CellAddress): void => {
    moveMany([item], to);
  };

  const stored = container.views?.views ?? [];
  const canSwap = !container.locked && stored.some((candidate) => candidate.id === view.id);
  // Swapping writes the view's saved configuration, so everybody sees the same grid; Undo swaps back.
  function swapAxes(): void {
    const before = stored.find((candidate) => candidate.id === view.id);
    if (before === undefined) return;
    const write = (groupBy: string | null, rowBy: string | null): Promise<string | null> =>
      latest.current.setViews(
        (latest.current.views?.views ?? []).map((candidate) =>
          candidate.id === before.id ? { ...candidate, groupBy, rowBy } : candidate,
        ),
      );
    void write(before.rowBy ?? null, before.groupBy).then((refusal) => {
      if (refusal !== null) {
        publishNotice({ key: 'matrix-swap', message: refusal });
        return;
      }
      undo.push('Swapped rows and columns', async () => {
        checkUndo(await write(before.groupBy, before.rowBy ?? null));
      });
    });
  }
  const swapButton = canSwap ? (
    <Button variant="subtle" onClick={swapAxes}>
      <Icon icon={ArrowRightLeft} size="sm" />
      Swap rows and columns
    </Button>
  ) : null;
  const total = chrome.items.length;
  const field = loadField(properties);

  // Every cell a card can be moved to, empty or not: the "Move to" choice must reach a cell the
  // grid is currently folding away, or the keyboard could not do what a drag onto it can.
  const cells: readonly CellChoice[] = rowAll.flatMap((row) =>
    columnAll.map((column) => ({
      address: { row: row.group, column: column.group },
      label: `${row.label}, ${column.label}`,
    })),
  );

  const cardFor = (item: Item): ReactNode => {
    const current = { row: rows.groupOf(item), column: columns.groupOf(item) };
    return (
      <MatrixCard
        key={item.id}
        item={item}
        current={current}
        entering={landed.has(item.id)}
        cells={cells}
        fields={cardFields}
        dragging={dragged === item.id}
        done={item.properties.completion === true || isDone(item, doneFields)}
        titleRef={(element) => {
          if (element === null) titleRefs.current.delete(item.id);
          else titleRefs.current.set(item.id, element);
        }}
        onDragStart={() => {
          setDragged(item.id);
        }}
        onDragEnd={() => {
          setDragged(null);
        }}
        onMove={(to) => {
          move(item, to);
        }}
        onWrite={(itemId, propertyKey, value) =>
          container.setProperties(itemId, { [propertyKey]: value })
        }
        onOpen={onOpen}
      />
    );
  };

  const dropTarget = (address: CellAddress) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (dragged === null) return;
      event.preventDefault();
      setDropCell(cellValue(address));
    },
    onDragLeave: () => {
      setDropCell(null);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      const item = chrome.items.find((candidate) => candidate.id === dragged);
      setDragged(null);
      setDropCell(null);
      if (item !== undefined) move(item, address);
    },
  });
  // The board's own drop-target outline, so a held card shows where it will land.
  const dropOutline = (address: CellAddress): string =>
    dragged !== null && dropCell === cellValue(address)
      ? 'outline-2 -outline-offset-2 outline-accent'
      : '';

  /** A create control already in a cell: the new item gets both of the cell's values. */
  const addTo = (row: AxisGroup, column: AxisGroup): ReactNode => {
    const writeRow = rows.valueFor;
    const writeColumn = columns.valueFor;
    if (writeRow === undefined || writeColumn === undefined) return null;
    return (
      <CreateItemControl
        compact
        label={`Add an item to ${row.label}, ${column.label}`}
        properties={{ [rows.key]: writeRow(row.group), [columns.key]: writeColumn(column.group) }}
        onCreate={container.create}
        className="self-start"
      />
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      {moveError === null ? null : (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-divider p-3">
          <Icon icon={CircleAlert} size="sm" className="text-accent-text" />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Text variant="bodySmall" as="span" tone="accent">
              {moveError.moved} moved · {moveError.failed.size} stayed. {moveError.reason}
            </Text>
            <Button
              variant="secondary"
              onClick={() => {
                moveMany(
                  chrome.items.filter((item) => moveError.failed.has(item.id)),
                  moveError.to,
                  moveError.bulk,
                );
              }}
            >
              Retry failed moves
            </Button>
          </div>
        </div>
      )}

      <BulkMove
        cells={cells}
        onMove={(ids, to) => {
          moveMany(
            chrome.items.filter((item) => ids.has(item.id)),
            to,
            true,
          );
        }}
      />
      <ShownItems ids={chrome.items.map((item) => item.id)} />
      {chrome.notice}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="subtle"
          aria-pressed={showEmpty}
          onClick={() => {
            writeShowEmpty(view.id, !showEmpty);
            setShowEmpty((current) => !current);
          }}
        >
          Show empty rows and columns
        </Button>
        {narrow ? swapButton : null}
      </div>

      {narrow ? (
        <div className="flex flex-col gap-3">
          {rowGroups.map((row) => (
            <section key={row.group} aria-label={row.label} className="flex flex-col gap-2">
              <Text
                as="h3"
                variant="h6"
                className="sticky top-0 z-10 rounded-md bg-view-header px-2 py-1"
              >
                {row.label}
              </Text>
              <LoadLine items={row.items} total={total} field={field} />
              {columnGroups.map((column) => {
                const address = { row: row.group, column: column.group };
                const items = cellItems(address);
                return items.length === 0 && !showEmpty ? null : (
                  <div
                    key={column.group}
                    {...dropTarget(address)}
                    className={cn(
                      'flex flex-col gap-1.5 rounded-md p-2.5',
                      tintOf(address),
                      dropOutline(address),
                    )}
                  >
                    <Text as="h4" variant="caption" tone="muted">
                      {`${column.label} · ${String(items.length)}`}
                    </Text>
                    <CellCards
                      items={items}
                      label={`${row.label}, ${column.label}`}
                      render={cardFor}
                    />
                    {addTo(row, column)}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      ) : (
        <ScrollRegion
          aria-label={`${view.name} matrix`}
          className={cn('min-w-0 max-w-full overflow-x-auto', focusRing)}
        >
          <table className="w-full border-collapse">
            <caption className="sr-only">
              {`${view.name}: ${rows.label} in rows, ${columns.label} in columns`}
            </caption>
            <thead className="bg-view-header">
              <tr>
                <td className="border border-divider p-3 align-bottom">
                  <div className="flex flex-col items-start gap-1">
                    <Text as="span" variant="caption" tone="muted">
                      {`Rows: ${rows.label}`}
                    </Text>
                    <Text as="span" variant="caption" tone="muted">
                      {`Columns: ${columns.label}`}
                    </Text>
                    {swapButton}
                  </div>
                </td>
                {columnGroups.map((column) => (
                  <ColumnHeader key={column.group} column={column} total={total} field={field} />
                ))}
              </tr>
            </thead>
            <tbody>
              {rowGroups.map((row) => (
                <tr key={row.group}>
                  <th
                    scope="row"
                    className="border border-divider bg-view-row p-3 text-left align-top"
                  >
                    <Text as="span" variant="h6">
                      {row.label}
                    </Text>
                    <LoadLine items={row.items} total={total} field={field} />
                  </th>
                  {columnGroups.map((column) => {
                    const address = { row: row.group, column: column.group };
                    const items = cellItems(address);
                    return (
                      <td
                        key={column.group}
                        {...dropTarget(address)}
                        className={cn(
                          'min-w-48 border border-divider p-3 align-top',
                          tintOf(address),
                          dropOutline(address),
                        )}
                      >
                        <div className="flex flex-col gap-2">
                          {items.length === 0 ? null : (
                            <Text as="span" variant="caption" tone="muted">
                              {`${String(items.length)} ${items.length === 1 ? 'item' : 'items'}`}
                            </Text>
                          )}
                          <CellCards
                            items={items}
                            label={`${row.label}, ${column.label}`}
                            render={cardFor}
                          />
                          {addTo(row, column)}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}

      <CreateItemControl
        label="Add an item"
        onCreate={container.create}
        className="mt-1 self-start"
      />
    </div>
  );
}
