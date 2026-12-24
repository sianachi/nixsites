import { useCompactCollection } from '@nix/web-foundation/layout/zen-presentation';
import { Checkbox, ContextMenu, Icon, Text, cn, focusRing } from '@nix/ui';
import { ArrowDown, ArrowUp, ChevronsUpDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import type { Item } from '@nix/web-collections/core/container-model';
import type { DriveFileInfo } from './use-drive-file-info';

import { formatBytes, formatWhen } from '@nix/web-collections/items/file-facts';
import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { SelectCheckbox } from '../core/select-checkbox';
import { rowGestures } from '@nix/web-collections/core/use-item-selection';
import { driveKindIcon } from './drive-icons';
import { DriveRowActions } from './drive-row-actions';
import { rowFacts, type RowsProps } from './drive-rows';
import { kindOf, type SortKey, type SortState } from './drive-sort';

export function DriveTable(
  props: RowsProps & { readonly sort: SortState; readonly onChangeSort: (key: SortKey) => void },
): ReactNode {
  const {
    rows,
    childCounts,
    onPreview,
    fileInfo,
    sort,
    dropTargetRow,
    onOpen,
    rowContextMenu,
    onChangeSort,
    onDragStart,
    onDragOver,
    onDragEnd,
    onDrop,
  } = props;
  const compact = useCompactCollection();
  // A compact page keeps only the column it is sorted by, so the order is never by something unseen.
  const shows = (key: SortKey): boolean => !compact || sort.key === key;
  const selection = useOptionalItemSelection();
  const openBeside = selection?.openBeside;
  const order = rows.map((item) => item.id);

  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full table-fixed border-collapse text-left @2xl/drive:table-auto">
        <caption className="sr-only">This drive's contents</caption>
        <thead className="bg-view-header">
          <tr>
            <th scope="col" className="w-(--control-lg) border-b border-divider p-2">
              {selection === null ? null : (
                <Checkbox
                  aria-label="Select all"
                  checked={order.length > 0 && order.every((id) => selection.selected.has(id))}
                  onChange={() => {
                    const all = order.every((id) => selection.selected.has(id));
                    for (const id of order)
                      if (selection.selected.has(id) === all) selection.toggle(id, []);
                  }}
                />
              )}
            </th>
            <SortableHeader label="Name" columnKey="name" sort={sort} onChangeSort={onChangeSort} />
            {COLUMNS.map((column) =>
              shows(column.key) ? (
                <SortableHeader
                  key={column.key}
                  label={column.label}
                  columnKey={column.key}
                  sort={sort}
                  onChangeSort={onChangeSort}
                  align={column.key === 'kind' ? 'start' : 'end'}
                  className="hidden @2xl/drive:table-cell"
                />
              ) : null,
            )}
            <th scope="col" className="w-24 border-b border-divider p-0">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => {
            const info = fileInfo.get(item.id);
            const RowIcon = driveKindIcon(item, info);
            const isSelected = selection?.selected.has(item.id) === true;
            const openProps = rowGestures(
              selection,
              item.id,
              order,
              () => {
                onOpen(item.id);
              },
              openBeside === undefined
                ? undefined
                : () => {
                    openBeside(item.id);
                  },
            );
            return (
              <ContextMenu
                key={item.id}
                label={`${item.title || 'Untitled'} actions`}
                items={() => rowContextMenu(item)}
              >
                {(contextTarget) => (
                  <tr
                    {...contextTarget}
                    draggable
                    onDragStart={(event) => {
                      onDragStart(item, event);
                    }}
                    onDragOver={(event) => {
                      onDragOver(item, event);
                    }}
                    onDragEnd={onDragEnd}
                    onDrop={(event) => {
                      onDrop(item, event);
                    }}
                    className={cn(
                      'group',
                      isSelected ? 'bg-view-selected' : 'hover:bg-view-row',
                      dropTargetRow === item.id && 'outline-2 -outline-offset-2 outline-accent',
                    )}
                  >
                    <td className="border-b border-divider p-2">
                      <SelectCheckbox item={item} />
                    </td>
                    <td className="border-b border-divider p-2">
                      <button
                        type="button"
                        {...openProps}
                        data-drive-open={item.id}
                        className={cn(
                          'flex min-h-(--control-sm) w-full min-w-0 items-center gap-2 text-left pointer-coarse:min-h-(--control-lg)',
                          focusRing,
                        )}
                      >
                        <Icon icon={RowIcon} size="sm" />
                        <Text variant="body" as="span" className="min-w-0 flex-1 wrap-anywhere">
                          {item.title || 'Untitled'}
                        </Text>
                      </button>
                      {/* Kind, size and date, where the columns are dropped for room. */}
                      <div className="pl-7 @2xl/drive:hidden">
                        <Text variant="caption" as="span" tone="muted">
                          {rowFacts(item, info, childCounts.get(item.id) ?? 0)}
                        </Text>
                      </div>
                    </td>
                    {COLUMNS.map((column) =>
                      shows(column.key) ? (
                        <td
                          key={column.key}
                          className={cn(
                            'hidden border-b border-divider p-2 @2xl/drive:table-cell',
                            column.key !== 'kind' && 'text-right',
                          )}
                        >
                          <Text variant="body" as="span" tone="muted">
                            {cell(column.key, item, info)}
                          </Text>
                        </td>
                      ) : null,
                    )}
                    <td className="border-b border-divider p-1">
                      <DriveRowActions
                        item={item}
                        rowContextMenu={rowContextMenu}
                        onPreview={item.type === 'file' ? onPreview : undefined}
                      />
                    </td>
                  </tr>
                )}
              </ContextMenu>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const COLUMNS: readonly { readonly key: SortKey; readonly label: string }[] = [
  { key: 'kind', label: 'Kind' },
  { key: 'size', label: 'Size' },
  { key: 'modified', label: 'Modified' },
];

function cell(key: SortKey, item: Item, info: DriveFileInfo | undefined): string {
  if (key === 'kind') return kindOf(item, info);
  if (key === 'modified') return formatWhen(item.updatedAt);
  return item.type === 'file' && info?.status === 'ready'
    ? formatBytes(info.record.current.byteLength)
    : '';
}

function SortableHeader({
  label,
  columnKey,
  sort,
  onChangeSort,
  align = 'start',
  className,
}: {
  readonly label: string;
  readonly columnKey: SortKey;
  readonly sort: SortState;
  readonly onChangeSort: (key: SortKey) => void;
  readonly align?: 'start' | 'end';
  readonly className?: string;
}): ReactNode {
  const sorted = sort.key === columnKey;
  const glyph: LucideIcon = sorted
    ? sort.direction === 'ascending'
      ? ArrowUp
      : ArrowDown
    : ChevronsUpDown;

  return (
    <th
      scope="col"
      aria-sort={sorted ? sort.direction : 'none'}
      className={cn(
        'border-b border-divider p-0',
        align === 'end' ? 'text-right' : 'text-left',
        className,
      )}
    >
      <button
        type="button"
        onClick={() => {
          onChangeSort(columnKey);
        }}
        className={cn(
          'flex min-h-(--control-sm) w-full items-center gap-1 p-2 pointer-coarse:min-h-(--control-lg)',
          align === 'end' ? 'justify-end' : 'justify-start',
          focusRing,
        )}
      >
        <Text variant="kicker" as="span">
          {label}
        </Text>
        <Icon icon={glyph} size="sm" />
      </button>
    </th>
  );
}
