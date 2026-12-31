import { Button, Icon, useUndo } from '@nix/ui';
import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

import { type View } from '@nix/web-collections/core/container-model';
import { CreateItemControl } from '../core/create-item-control';
import type { ContainerData } from '@nix/web-collections/core/use-container';
import { drawable, useViewChrome } from '../core/view-chrome';
import { useViewState, type SortDirection } from '@nix/web-collections/core/view-state';
import { suggestSourceOf } from '../suggest/suggest-source';
import { filterLabel, resolveColumns } from './grid-model';
import { readHiddenColumns, setHiddenColumns, useHiddenColumns } from './hidden-columns';
import { SpreadsheetGrid } from './spreadsheet-grid';

/**
 * The spreadsheet view: a container's children as a windowed, range-selectable grid.
 *
 * The *view* axis of the two-axis rule: rows are children, cells are property values, and every
 * edit is a property write on an item - visible in every other view, and to everybody else. The
 * spreadsheet *body* is the other axis (free cells, formulas, a shared document); the two share
 * the windowing arithmetic, the selection reducer, the keyboard ladder (`grid-keys.ts`) and the
 * clipboard format, and nothing else.
 *
 * **The keyboard model is the body's, kept identical through the shared ladder** (goal 3.8 names
 * it as the reference): focus stays on the scroller with `aria-activedescendant` naming the active
 * cell - a roving tabindex breaks the moment windowing unmounts the focused cell - arrows move,
 * Shift extends, typing replaces, Enter edits (or opens, on a title), Tab moves with Escape
 * releasing it.
 *
 * Cells stay windowed; only the active cell mounts an editor. Text typing uses the same coercion
 * as paste and fill, while property choices use the shared picker rather than free-form text.
 */

export interface SpreadsheetViewProps {
  readonly container: ContainerData;
  readonly view: View;
  readonly onOpen: (itemId: string) => void;
  readonly onOpenWithRows?: ((itemId: string, rows: readonly string[]) => void) | undefined;
}

export function SpreadsheetView(props: SpreadsheetViewProps): ReactNode {
  const { container, view, onOpen, onOpenWithRows } = props;
  const viewState = useViewState();
  const undo = useUndo();
  const hidden = useHiddenColumns(view.id);
  // Undo runs later, so it reads the address controls as they are then, not as they were here.
  const viewStateRef = useRef(viewState);
  useEffect(() => {
    viewStateRef.current = viewState;
  });

  // The URL wins, the stored view is the starting point - the list's rule, verbatim.
  const sortBy = viewState.sortBy ?? view.sortBy ?? null;
  const direction: SortDirection =
    viewState.sortBy !== null
      ? viewState.direction
      : view.sortDescending
        ? 'descending'
        : 'ascending';

  const chrome = useViewChrome({
    container,
    viewState,
    subject: 'this spreadsheet',
    // Like the list: nothing configured is still drawable, because the schema is the fallback and
    // titles exist with no schema at all.
    drawable: drawable(null),
    emptyTitle: 'Nothing in here yet',
    emptyDetail: 'Items added to this one appear here as rows.',
    emptyAction: <CreateItemControl label="Add an item" onCreate={container.create} />,
    filtered: (total) => ({
      title: 'No items match the filters',
      detail:
        total === 1
          ? 'The one item in here is hidden by the current filters.'
          : `All ${String(total)} items in here are hidden by the current filters.`,
    }),
    savedRules: view.filters,
    view,
    sortBy,
    descending: direction === 'descending',
  });

  if (chrome.kind === 'chrome') {
    return chrome.node;
  }

  const allColumns = resolveColumns(view, container.schema);
  const columns = allColumns.filter((column) => !hidden.includes(column.key));
  const labelOf = (key: string): string =>
    allColumns.find((column) => column.key === key)?.label ?? key;

  function describeFilter(key: string, values: readonly string[]): string {
    return filterLabel(allColumns.find((column) => column.key === key)?.type, values);
  }

  function filterTo(propertyKey: string, values: readonly string[]): void {
    const before = viewState.filters.find((filter) => filter.propertyKey === propertyKey)?.values;
    viewState.setFilter(propertyKey, values);
    undo.push(`Filtered ${labelOf(propertyKey)} to ${describeFilter(propertyKey, values)}`, () => {
      viewStateRef.current.setFilter(propertyKey, before ?? []);
    });
  }

  function clearFilter(propertyKey: string, values: readonly string[]): void {
    viewState.setFilter(propertyKey, []);
    undo.push(`Cleared the ${labelOf(propertyKey)} filter`, () => {
      viewStateRef.current.setFilter(propertyKey, values);
    });
  }

  function hide(key: string): void {
    setHiddenColumns(view.id, [...hidden, key]);
    undo.push(`Hid ${labelOf(key)}`, () => {
      setHiddenColumns(
        view.id,
        readHiddenColumns(view.id).filter((entry) => entry !== key),
      );
    });
  }

  function show(key: string): void {
    setHiddenColumns(
      view.id,
      hidden.filter((entry) => entry !== key),
    );
  }

  const chips = [
    ...viewState.filters
      .filter((filter) => filter.values.length > 0)
      .map((filter) => ({
        id: `filter:${filter.propertyKey}`,
        label: `${labelOf(filter.propertyKey)}: ${describeFilter(filter.propertyKey, filter.values)}`,
        clear: `${labelOf(filter.propertyKey)}: ${describeFilter(filter.propertyKey, filter.values)}, clear filter`,
        onClear: () => {
          clearFilter(filter.propertyKey, filter.values);
        },
      })),
    ...hidden
      .filter((key) => allColumns.some((column) => column.key === key))
      .map((key) => ({
        id: `hidden:${key}`,
        label: `${labelOf(key)} hidden`,
        clear: `${labelOf(key)} hidden, show it`,
        onClear: () => {
          show(key);
        },
      })),
  ];

  return (
    <div className="min-w-0 max-w-full">
      {chrome.notice}

      {chips.length === 0 ? null : (
        <ul className="mb-1 flex flex-wrap gap-2" aria-label="Filters and hidden columns">
          {chips.map((chip) => (
            <li key={chip.id}>
              <Button variant="secondary" aria-label={chip.clear} onClick={chip.onClear}>
                <span className="truncate">{chip.label}</span>
                <Icon icon={X} size="sm" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <SpreadsheetGrid
        items={chrome.items}
        columns={columns}
        properties={container.schema?.properties ?? []}
        sortBy={sortBy}
        direction={direction}
        onSort={(key, next) => {
          viewState.setSort(key, next);
        }}
        onWrite={(itemId, bag) => container.setProperties(itemId, bag)}
        onWriteMany={(writes) => container.setPropertiesMany(writes)}
        onOpen={(itemId) => {
          if (onOpenWithRows === undefined) onOpen(itemId);
          else
            onOpenWithRows(
              itemId,
              chrome.items.map((item) => item.id),
            );
        }}
        onFilterTo={(column, value) => {
          filterTo(column.key, value);
        }}
        onHide={(column) => {
          hide(column.key);
        }}
        viewId={view.id}
      />

      <CreateItemControl
        label="Add an item"
        onCreate={container.create}
        suggest={suggestSourceOf(container, onOpen)}
        className="mt-2"
      />
    </div>
  );
}
