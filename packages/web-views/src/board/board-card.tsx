import { ArrowRightLeft, Circle, CircleCheck, GripVertical } from 'lucide-react';
import {
  Button,
  ContextMenu,
  blueprintFrame,
  Icon,
  Menu,
  Text,
  cn,
  focusRing,
  useFlash,
} from '@nix/ui';
import { useContext, useRef, type ReactNode } from 'react';

import { ZenPresentationContext } from '@nix/web-foundation/layout/zen-presentation';
import type { StaleMember } from '@nix/web-foundation/lib/suggest/staleness';
import {
  readSelectValue,
  type Item,
  type PropertyDefinition,
  type PropertyValue,
} from '@nix/web-collections/core/container-model';
import { useItemOpenProps } from '@nix/web-collections/core/item-open-click';
import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { SelectCheckbox, onCardEdge, quietAction } from '../core/select-checkbox';
import { useItemContextActions } from '@nix/web-collections/core/use-item-context-actions';
import { CardFields } from '../core/card-property-summary';
import { staleDismissalKey, type BoardColumn } from './board-grouping';
import { StaleCardHint } from './stale-card-hint';
import { SimpleViewContext } from '../core/simple-view';
import { BoardFaces } from './board-faces';
import type { BoardFields } from './board-fields';

export interface BoardCardListProps {
  readonly items: readonly Item[];
  readonly label: string;
  readonly columns: readonly BoardColumn[];
  readonly property: PropertyDefinition;
  readonly cardProperties: readonly string[];
  readonly schema: readonly PropertyDefinition[];
  readonly dragged: string | null;
  /** Everything the current drag carries: the card, or the whole selection when it is in it. */
  readonly draggedIds: ReadonlySet<string>;
  /** False when the view sorts by a property: sibling order is then not what the column shows. */
  readonly reorderable: boolean;
  readonly onReorder: (item: Item, direction: 'up' | 'down') => void;
  /** Where a drop would land: after this card, or first when null. Undefined: no drag over here. */
  readonly insertAfter?: string | null | undefined;
  readonly setDragged: (itemId: string | null) => void;
  readonly onMove: (item: Item, value: string | null) => void;
  readonly onWrite: (
    itemId: string,
    propertyKey: string,
    value: PropertyValue,
  ) => Promise<string | null>;
  readonly onOpen: (itemId: string) => void;
  readonly stale: ReadonlyMap<string, StaleMember>;
  readonly dismissedStale: ReadonlySet<string>;
  readonly onDismissStale: (item: Item) => void;
  /** The fields behind the card's cues. */
  readonly fields: BoardFields;
  /** Null when the board can neither tick a completion nor name a done column. */
  readonly completion: {
    readonly isDone: (item: Item) => boolean;
    readonly toggle: (item: Item) => void;
  } | null;
}

export function boardCard(
  props: BoardCardListProps,
  item: Item,
  index: number,
  virtualIndex?: number,
): ReactNode {
  return (
    <BoardCard
      key={item.id}
      item={item}
      columns={props.columns}
      property={props.property}
      cardProperties={props.cardProperties}
      schema={props.schema}
      dragging={props.draggedIds.has(item.id)}
      reorderable={props.reorderable}
      onReorder={props.onReorder}
      marker={
        props.insertAfter === item.id
          ? 'after'
          : props.insertAfter === null && index === 0
            ? 'before'
            : undefined
      }
      setDragged={props.setDragged}
      onMove={props.onMove}
      onWrite={props.onWrite}
      onOpen={props.onOpen}
      columnLabel={props.label}
      stale={
        props.dismissedStale.has(staleDismissalKey(item)) ? undefined : props.stale.get(item.id)
      }
      onDismissStale={props.onDismissStale}
      fields={props.fields}
      completion={props.completion}
      position={index + 1}
      setSize={props.items.length}
      {...(virtualIndex === undefined ? {} : { virtualIndex })}
    />
  );
}

interface BoardCardProps extends Pick<
  BoardCardListProps,
  | 'columns'
  | 'property'
  | 'cardProperties'
  | 'schema'
  | 'setDragged'
  | 'onMove'
  | 'onWrite'
  | 'onOpen'
  | 'onDismissStale'
  | 'onReorder'
  | 'fields'
  | 'completion'
> {
  readonly reorderable: boolean;
  readonly marker: 'before' | 'after' | undefined;
  readonly item: Item;
  readonly dragging: boolean;
  readonly position: number;
  readonly setSize: number;
  readonly virtualIndex?: number;

  /** The column the card sits in, for the stale note's sentence. */
  readonly columnLabel: string;

  /** Set when the card has gone untouched far longer than its column's usual and not been waved off. */
  readonly stale: StaleMember | undefined;
}

function BoardCard(props: BoardCardProps): ReactNode {
  const {
    item,
    columns,
    property,
    cardProperties,
    schema,
    dragging,
    setDragged,
    onMove,
    onWrite,
    onOpen,
    position,
    setSize,
    virtualIndex,
    columnLabel,
    stale,
    onDismissStale,
    reorderable,
    onReorder,
    marker,
    fields: boardFields,
    completion,
  } = props;
  const presentation = useContext(ZenPresentationContext);
  const boardMode = useContext(SimpleViewContext);
  const simple = boardMode !== null;
  const compact = presentation?.collectionTools === false;
  const flash = useFlash(item.updatedAt);
  const itemActions = useItemContextActions(onOpen, {
    includeSelect: presentation === null,
  });
  const openProps = useItemOpenProps(onOpen);
  const selection = useOptionalItemSelection();
  const isSelected = selection?.selected.has(item.id) === true;
  const selecting = selection !== null && selection.selected.size > 0;

  const current = readSelectValue(item, property.key);
  const done = item.properties.completion === true || completion?.isDone(item) === true;
  const titleRef = useRef<HTMLButtonElement>(null);

  // The view's `columns` are the properties worth showing on a card face, each as its label and an
  // editable value - an empty one included, so a value can be filled in from the card.
  const fields = cardProperties.flatMap((candidate) => {
    const definition = schema.find((entry) => entry.key === candidate);
    return definition === undefined ? [] : [definition];
  });

  // A move remounts the card. On a phone its destination is off screen, so keep focus
  // on this board's column picker instead of switching columns under the visitor.
  function focusAfterMove(control: string): void {
    const board = titleRef.current?.closest('[data-board]');
    const previous = document.activeElement;
    requestAnimationFrame(() => {
      // A new control may already have taken focus, including the next guided step.
      if (document.activeElement !== previous && document.activeElement !== document.body) return;
      const moved = board?.querySelector<HTMLElement>(
        `[data-board-card="${CSS.escape(item.id)}"] ${control}`,
      );
      (moved ?? board?.querySelector<HTMLElement>('button[aria-current="true"], select'))?.focus();
    });
  }

  // Drag is desktop-only, so a column move needs a menu path for keyboard and touch. One entry per
  // other column (not "Move to…", which is the tree move every view has). The visible button
  // supplies that path on touch and for assistive technology.
  const moveItems = columns
    .filter((column) => column.value !== current)
    .map((column) => ({
      kind: 'action' as const,
      label: `Move to ${column.label}`,
      onSelect: () => {
        focusAfterMove('button');
        onMove(item, column.value);
      },
    }));

  // Keyboard and touch path for reordering; drag is the pointer path.
  const orderItems = reorderable
    ? [
        ...(position > 1
          ? [
              {
                kind: 'action' as const,
                label: 'Move up',
                onSelect: () => {
                  onReorder(item, 'up');
                },
              },
            ]
          : []),
        ...(position < setSize
          ? [
              {
                kind: 'action' as const,
                label: 'Move down',
                onSelect: () => {
                  onReorder(item, 'down');
                },
              },
            ]
          : []),
      ]
    : [];
  const menuItems = [...moveItems, ...orderItems];

  return (
    <ContextMenu
      label={`${item.title || 'Untitled'} actions`}
      items={() => itemActions(item.id, item.title, presentation === null ? menuItems : [])}
    >
      {(contextTarget) => (
        <li
          {...contextTarget}
          {...flash}
          {...(virtualIndex === undefined ? {} : { role: 'listitem' })}
          aria-posinset={position}
          aria-setsize={setSize}
          data-board-card={item.id}
          data-virtual-index={virtualIndex}
          className={cn(
            'group relative min-w-0',
            marker === 'before' &&
              'before:absolute before:inset-x-0 before:-top-1.5 before:h-0.5 before:bg-accent',
            marker === 'after' &&
              'after:absolute after:inset-x-0 after:-bottom-1.5 after:h-0.5 after:bg-accent',
          )}
        >
          <div
            className={cn(
              blueprintFrame,
              'flex flex-col gap-1.5 bg-view-card border-foreground/10 p-3 shadow-sm',
              simple && 'p-2',
              dragging ? 'opacity-45' : '',
              isSelected && 'bg-view-selected outline-2 -outline-offset-2 outline-accent',
            )}
          >
            <div
              className={cn('relative flex gap-2', simple ? 'items-center gap-1' : 'items-start')}
            >
              {/* Beside the draggable title, not inside it, so pressing the box never starts a drag. */}
              {/* Idle it overlaps the title on hover/focus; selecting or on touch it takes its own column. */}
              {!simple || selecting ? (
                <SelectCheckbox item={item} className={cn(!selecting && onCardEdge)} />
              ) : null}
              <div
                className={cn(
                  'min-w-0 flex-1',
                  (simple || presentation !== null) &&
                    'flex items-start gap-1 pointer-fine:cursor-grab pointer-fine:active:cursor-grabbing',
                )}
                draggable
                onDragStart={(event) => {
                  setDragged(item.id);
                  event.dataTransfer.effectAllowed = 'move';
                  // Set, though the drop handler prefers its own state: without data attached, Firefox
                  // refuses to start the drag at all.
                  event.dataTransfer.setData('text/plain', item.id);
                }}
                onDragEnd={() => {
                  setDragged(null);
                }}
              >
                <button
                  ref={titleRef}
                  type="button"
                  {...openProps(item.id)}
                  className={cn(
                    'text-left',
                    simple && 'any-pointer-coarse:min-h-(--control-lg) hover:text-accent-text',
                    presentation === null && !simple
                      ? 'w-full'
                      : 'min-w-0 flex-1 pointer-fine:cursor-grab pointer-fine:active:cursor-grabbing',
                    focusRing,
                  )}
                >
                  <Text variant="h5" as="span" lines={2} tone={done ? 'muted' : 'default'}>
                    {item.title || 'Untitled'}
                  </Text>
                </button>
                {/* After the title, so its reserved width never indents the title from the fields. */}
                {!simple && presentation === null ? null : (
                  <span
                    aria-hidden="true"
                    className="hidden shrink-0 text-muted opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-fine:block"
                  >
                    <Icon icon={GripVertical} size="sm" />
                  </span>
                )}
              </div>
              {simple ? null : (
                <BoardFaces
                  item={item}
                  fields={boardFields}
                  priorityListed={fields.some((field) => field.key === boardFields.priority?.key)}
                />
              )}
              {menuItems.length === 0 ? null : (
                <Menu label={`Move ${item.title || 'Untitled'} to column`} items={menuItems}>
                  {(trigger) => (
                    <Button
                      {...trigger}
                      variant="subtle"
                      className={cn(simple && 'shrink-0', quietAction)}
                      title="Move to column"
                      aria-label={`Move ${item.title || 'Untitled'} to column`}
                    >
                      <Icon icon={ArrowRightLeft} size="sm" />
                    </Button>
                  )}
                </Menu>
              )}
              {completion === null ? null : (
                <Button
                  variant="subtle"
                  className={cn(
                    simple && 'order-first shrink-0 text-accent-text',
                    boardMode === 'guided' && !done && 'bg-accent/10',
                  )}
                  title={done ? 'Reopen task' : 'Mark done'}
                  aria-pressed={done}
                  aria-label={`Mark ${item.title || 'Untitled'} done`}
                  onClick={() => {
                    focusAfterMove('button[aria-pressed]');
                    completion.toggle(item);
                  }}
                >
                  {/* A finished tick is filled with its column's colour, the tick itself cut out of it. */}
                  <Icon
                    icon={done ? CircleCheck : Circle}
                    size="sm"
                    {...(done
                      ? { className: 'fill-(--view-tint,var(--color-muted)) text-view-card' }
                      : {})}
                  />
                </Button>
              )}
            </div>

            {stale === undefined ? null : (
              <StaleCardHint
                title={item.title}
                columnLabel={columnLabel}
                ageMs={stale.ageMs}
                medianMs={stale.medianMs}
                onDismiss={() => {
                  onDismissStale(item);
                  // The dismiss button goes with the note; focus lands on the card it was about
                  // rather than falling to the document (WCAG 2.4.3).
                  titleRef.current?.focus();
                }}
              />
            )}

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
