import { ContextMenu, Icon, Text, blueprintFrame, cn, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';

import { accentPanel } from '../core/view-colour';
import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { SelectCheckbox } from '../core/select-checkbox';
import { rowGestures } from '@nix/web-collections/core/use-item-selection';
import { driveKindIcon } from './drive-icons';
import { DriveFileThumbnail } from './drive-file-thumbnail';
import { DriveRowActions } from './drive-row-actions';
import { isImageRow, rowFacts, type RowsProps } from './drive-rows';

export function DriveGrid(props: RowsProps): ReactNode {
  const {
    rows,
    childCounts,
    onPreview,
    fileInfo,
    dropTargetRow,
    onOpen,
    rowContextMenu,
    onDragStart,
    onDragOver,
    onDragEnd,
    onDrop,
  } = props;
  const selection = useOptionalItemSelection();
  const openBeside = selection?.openBeside;
  const order = rows.map((item) => item.id);

  return (
    // eslint-disable-next-line jsx-a11y/no-redundant-roles -- Tailwind removes the list style, and with it this implicit role in WebKit.
    <ul
      role="list"
      aria-label="This drive's contents"
      className={cn(
        accentPanel,
        'grid min-w-0 grid-cols-2 gap-3 @3xl/drive:grid-cols-3 @5xl/drive:grid-cols-4 @7xl/drive:grid-cols-6',
      )}
    >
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
              <li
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
                  blueprintFrame,
                  'group relative flex min-w-0 flex-col items-center gap-2 bg-view-card p-3 shadow-sm',
                  isSelected && 'bg-view-selected outline-2 -outline-offset-2 outline-accent',
                  dropTargetRow === item.id && 'outline-2 -outline-offset-2 outline-accent',
                )}
              >
                <div className="flex w-full items-center justify-between">
                  <SelectCheckbox item={item} />
                  <DriveRowActions
                    item={item}
                    rowContextMenu={rowContextMenu}
                    onPreview={item.type === 'file' ? onPreview : undefined}
                  />
                </div>
                {isImageRow(item, info) ? (
                  <DriveFileThumbnail
                    item={item}
                    info={info}
                    className="aspect-square w-full"
                    iconSize="lg"
                  />
                ) : (
                  <Icon icon={RowIcon} size="lg" />
                )}
                <button
                  type="button"
                  {...openProps}
                  data-drive-open={item.id}
                  className={cn(
                    'min-h-(--control-sm) w-full min-w-0 text-center pointer-coarse:min-h-(--control-lg)',
                    focusRing,
                  )}
                >
                  <Text
                    variant="body"
                    as="span"
                    title={item.title || 'Untitled'}
                    className="line-clamp-2 wrap-anywhere"
                  >
                    {item.title || 'Untitled'}
                  </Text>
                </button>
                <Text variant="caption" as="span" tone="muted" className="text-center">
                  {rowFacts(item, info, childCounts.get(item.id) ?? 0)}
                </Text>
              </li>
            )}
          </ContextMenu>
        );
      })}
    </ul>
  );
}
