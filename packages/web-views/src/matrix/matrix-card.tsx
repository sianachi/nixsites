import {
  blueprintFrame,
  Button,
  ContextMenu,
  Icon,
  Menu,
  Text,
  cn,
  focusRing,
  useFlash,
} from '@nix/ui';
import { ArrowRightLeft, GripVertical } from 'lucide-react';
import type { ReactNode } from 'react';

import type {
  Item,
  PropertyDefinition,
  PropertyValue,
} from '@nix/web-collections/core/container-model';
import { useItemOpenProps } from '@nix/web-collections/core/item-open-click';
import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { useItemContextActions } from '@nix/web-collections/core/use-item-context-actions';
import { useCompactCollection } from '@nix/web-foundation/layout/zen-presentation';
import { CardFields } from '../core/card-property-summary';
import { SelectCheckbox, onCardEdge, quietAction } from '../core/select-checkbox';
import { cellValue, type CellAddress } from './matrix-axes';

export interface CellChoice {
  readonly address: CellAddress;
  readonly label: string;
}

export interface MatrixCardProps {
  readonly item: Item;
  readonly current: CellAddress;
  readonly cells: readonly CellChoice[];
  readonly fields: readonly PropertyDefinition[];
  readonly dragging: boolean;
  readonly done: boolean;
  /** Draws the card in with a short entrance: it has just landed here. */
  readonly entering: boolean;
  readonly titleRef: (element: HTMLButtonElement | null) => void;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
  readonly onMove: (to: CellAddress) => void;
  readonly onWrite: (
    itemId: string,
    propertyKey: string,
    value: PropertyValue,
  ) => Promise<string | null>;
  readonly onOpen: (itemId: string) => void;
}

export function MatrixCard(props: MatrixCardProps): ReactNode {
  const {
    item,
    current,
    cells,
    fields,
    dragging,
    done,
    entering,
    titleRef,
    onDragStart,
    onDragEnd,
    onMove,
    onWrite,
    onOpen,
  } = props;
  const flash = useFlash(item.updatedAt);
  const compact = useCompactCollection();
  const itemActions = useItemContextActions(onOpen);
  const openProps = useItemOpenProps(onOpen);
  const selected = useOptionalItemSelection()?.selected;
  const isSelected = selected?.has(item.id) === true;
  const title = item.title.length > 0 ? item.title : 'Untitled';

  return (
    <ContextMenu label={`${title} actions`} items={() => itemActions(item.id, item.title)}>
      {(contextTarget) => (
        <li
          {...contextTarget}
          {...flash}
          data-enter={entering ? '' : undefined}
          className="min-w-0"
        >
          <div
            className={cn(
              blueprintFrame,
              'group flex flex-col gap-1.5 bg-view-card border-foreground/10 p-3 shadow-sm',
              dragging ? 'opacity-45' : '',
              isSelected && 'bg-view-selected outline-2 -outline-offset-2 outline-accent',
            )}
          >
            <div className="relative flex items-start gap-1">
              <SelectCheckbox item={item} className={cn(selected?.size === 0 && onCardEdge)} />
              <div
                className="flex min-w-0 flex-1 cursor-grab items-start gap-0.5 active:cursor-grabbing"
                draggable
                onDragStart={(event) => {
                  onDragStart();
                  event.dataTransfer.effectAllowed = 'move';
                  // Without data attached, Firefox refuses to start the drag at all.
                  event.dataTransfer.setData('text/plain', item.id);
                }}
                onDragEnd={onDragEnd}
              >
                <button
                  ref={titleRef}
                  type="button"
                  {...openProps(item.id)}
                  className={cn(
                    'min-w-0 w-full text-left any-pointer-coarse:min-h-(--control-lg)',
                    focusRing,
                  )}
                >
                  <Text variant="h5" as="span" lines={2} tone={done ? 'muted' : 'default'}>
                    {title}
                  </Text>
                </button>
                {/* The grip: seen on hover or focus, always on touch. The whole row drags. After
                    the title, so its width never indents the title from the fields. */}
                <Icon
                  icon={GripVertical}
                  size="sm"
                  aria-hidden
                  className={cn(
                    'mt-0.5 shrink-0 text-muted opacity-0 group-hover:opacity-80 group-focus-within:opacity-80',
                    compact ? 'any-pointer-coarse:hidden' : 'any-pointer-coarse:opacity-60',
                  )}
                />
              </div>

              {/* A menu of cells rather than a select: a select commits on a single arrow press and
                  drops focus when the card leaves its cell, while a menu commits only on a choice. */}
              <Menu
                label={`Move ${title} to`}
                items={cells.map((cell) => ({
                  key: cellValue(cell.address),
                  label: cell.label,
                  disabled: cellValue(cell.address) === cellValue(current),
                  onSelect: () => {
                    onMove(cell.address);
                  },
                }))}
              >
                {(trigger) => (
                  <Button
                    {...trigger}
                    variant="subtle"
                    className={quietAction}
                    aria-label={`Move ${title} to`}
                  >
                    <Icon icon={ArrowRightLeft} size="sm" />
                  </Button>
                )}
              </Menu>
            </div>

            <CardFields
              item={item}
              fields={fields}
              compact={compact}
              done={done}
              className="-mx-2 flex flex-col"
              onWrite={onWrite}
            />
          </div>
        </li>
      )}
    </ContextMenu>
  );
}
