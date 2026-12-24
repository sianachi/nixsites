import { useCompactCollection } from '@nix/web-foundation/layout/zen-presentation';
import {
  Button,
  ContextMenu,
  Icon,
  Text,
  cn,
  focusRing,
  isEditableTarget,
  useFlash,
} from '@nix/ui';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GripVertical,
  IndentDecrease,
  IndentIncrease,
  Check,
  Lock,
  Pencil,
  Plus,
  ZoomIn,
} from 'lucide-react';
import type { RefObject, ReactNode } from 'react';

import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { SelectCheckbox } from '../core/select-checkbox';
import { rowGestures } from '@nix/web-collections/core/use-item-selection';
import type { useItemContextActions } from '@nix/web-collections/core/use-item-context-actions';
import { Highlighted } from './outline-find';
import { RenameField } from './outline-rename-field';
import { onRowKeyDown } from './outline-keys';
import { titleOf, type OutlineRow } from './outline-model';
import type { OutlineTreeState } from './use-outline-tree';

interface OutlineRowViewProps {
  readonly row: OutlineRow;
  readonly tree: OutlineTreeState;
  readonly itemActions: ReturnType<typeof useItemContextActions>;
  readonly clickSelects: boolean;
  /** Whether the row's sibling count is a real total (a truncated top level is only a sample). */
  readonly sizeKnown: boolean;
  readonly releaseTab: RefObject<boolean>;
  readonly onOpen: (itemId: string) => void;
}

/** One tree row with its context menu: the disclosure, checkbox, title and the row's own note. */
export function OutlineRowView(props: OutlineRowViewProps): ReactNode {
  const { row, tree, itemActions, clickSelects, sizeKnown, releaseTab, onOpen } = props;
  const compact = useCompactCollection();
  const {
    busy,
    expanded,
    loading,
    locked,
    note,
    activeId,
    renamingId,
    rowRefs,
    setFocusedId,
    setDraft,
    edit,
    drag,
    setDrag,
  } = tree;
  const flash = useFlash(edit?.id === row.item.id ? edit.n : null);
  const selection = useOptionalItemSelection();
  const openBeside = selection?.openBeside;
  // A phone has no hover, so the boxes appear only once a long-press has started a selection.
  const selecting = selection !== null && selection.selected.size > 0;
  const id = row.item.id;
  const isOpen = expanded.has(id);
  const selectOrFocus = rowGestures(
    selection,
    id,
    selection?.shown ?? [],
    () => {
      setFocusedId(id);
    },
    openBeside === undefined
      ? undefined
      : () => {
          openBeside(id);
        },
    clickSelects,
  );
  const dropMark =
    drag?.overId === id && drag.id !== id ? (drag.before ? 'before' : 'after') : null;
  const tickKey = tree.tickKey;
  const done = tickKey !== null && row.item.properties[tickKey] === true;
  const progress = row.item.hasChildren ? tree.progressOf(id) : null;
  // design-token-exempt: a bar's fill is a data-driven percentage
  const barStyle =
    progress === null
      ? undefined
      : { width: `${String(Math.round((100 * progress.done) / progress.total))}%` };
  const count = row.item.hasChildren && !isOpen ? tree.countOf(id) : null;
  const zoomAction = {
    kind: 'action',
    label: 'Zoom in',
    icon: ZoomIn,
    disabled: busy,
    onSelect: () => {
      void tree.zoomTo(row.item);
    },
  } as const;
  const doneAction =
    tickKey === null
      ? []
      : ([
          {
            kind: 'action',
            label: done ? 'Mark not done' : 'Mark done',
            icon: Check,
            disabled: busy,
            onSelect: () => {
              void tree.tick(row, !done);
            },
          },
        ] as const);
  const indentation = `min(${String((row.level - 1) * 1.5)}rem, 25%)`;
  return (
    <ContextMenu
      label={`${titleOf(row.item)} actions`}
      items={() =>
        itemActions(
          id,
          row.item.title,
          compact
            ? [zoomAction, ...doneAction]
            : [
                zoomAction,
                ...doneAction,
                {
                  kind: 'action',
                  label: 'Add item below',
                  icon: Plus,
                  disabled: busy,
                  onSelect: () => {
                    setDraft({ parentId: row.parentId, afterId: id, level: row.level });
                  },
                },
                {
                  kind: 'action',
                  label: 'Rename',
                  icon: Pencil,
                  disabled: busy,
                  onSelect: () => {
                    tree.startRename(id);
                  },
                },
                {
                  kind: 'action',
                  label: 'Indent',
                  icon: IndentIncrease,
                  disabled: busy,
                  onSelect: () => {
                    void tree.indent(row);
                  },
                },
                {
                  kind: 'action',
                  label: 'Outdent',
                  icon: IndentDecrease,
                  disabled: busy,
                  onSelect: () => {
                    void tree.outdent(row);
                  },
                },
                {
                  kind: 'action',
                  label: 'Move up',
                  icon: ArrowUp,
                  disabled: busy || row.index === 0,
                  onSelect: () => {
                    void tree.reorder(row, -1);
                  },
                },
                {
                  kind: 'action',
                  label: 'Move down',
                  icon: ArrowDown,
                  disabled: busy || row.index === row.siblings.length - 1,
                  onSelect: () => {
                    void tree.reorder(row, 1);
                  },
                },
              ],
        )
      }
    >
      {(contextTarget) => (
        <div
          {...contextTarget}
          {...flash}
          data-enter={edit?.id === id && edit.kind === 'add' ? '' : undefined}
          draggable={renamingId !== id && !busy}
          onDragStart={(event) => {
            setDrag({ id, overId: null, before: false });
            event.dataTransfer.effectAllowed = 'move';
            // Without data attached, Firefox refuses to start the drag at all.
            event.dataTransfer.setData('text/plain', id);
          }}
          onDragOver={(event) => {
            if (drag === null) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            const before = event.clientY < box.top + box.height / 2;
            if (drag.overId !== id || drag.before !== before)
              setDrag({ ...drag, overId: id, before });
          }}
          onDrop={(event) => {
            if (drag === null) return;
            event.preventDefault();
            const source = tree.rows.find((candidate) => candidate.item.id === drag.id);
            if (source !== undefined) void tree.dropOn(source, row, drag.before);
            else setDrag(null);
          }}
          onDragEnd={() => {
            setDrag(null);
          }}
          ref={(element) => {
            if (element === null) rowRefs.current.delete(id);
            else rowRefs.current.set(id, element);
          }}
          role="treeitem"
          aria-level={row.level}
          aria-setsize={sizeKnown ? row.siblings.length : -1}
          aria-posinset={row.index + 1}
          aria-selected={id === activeId}
          {...(row.item.hasChildren ? { 'aria-expanded': isOpen } : {})}
          tabIndex={id === activeId ? 0 : -1}
          onFocus={() => {
            setFocusedId(id);
          }}
          onClick={(event) => {
            setFocusedId(id);
            if (isEditableTarget(event.target)) return;
            selectOrFocus.onClick(event);
          }}
          onKeyDown={(event) => {
            if (isEditableTarget(event.target)) return;
            selectOrFocus.onKeyDown(event);
            if (event.defaultPrevented) return;
            onRowKeyDown(event, row, tree, releaseTab, onOpen);
          }}
          onKeyUp={(event) => {
            if (!isEditableTarget(event.target)) selectOrFocus.onKeyUp(event);
          }}
          onDoubleClick={() => {
            tree.startRename(id);
          }}
          className={cn(
            'group flex border-y-2 border-transparent min-h-(--control-sm) min-w-0 flex-wrap items-center gap-1 rounded-sm py-1 pointer-coarse:min-h-(--control-lg)',
            id === activeId ? 'bg-view-selected' : 'hover:bg-view-row',
            drag?.id === id && 'opacity-40',
            dropMark === 'before' && 'border-t-accent',
            dropMark === 'after' && 'border-b-accent',
            focusRing,
          )}
          style={{ paddingInlineStart: indentation }} // design-token-exempt: tree-depth indentation is capped relative to available width so deep titles remain readable
        >
          {/* Where the pointer can drag, a grip says so; the toolbar and keys do the same on touch. */}
          <span
            aria-hidden="true"
            className="hidden w-4 shrink-0 cursor-grab justify-center text-muted opacity-0 group-hover:opacity-100 group-focus:opacity-100 pointer-fine:inline-flex"
          >
            <Icon icon={GripVertical} size="sm" />
          </span>
          {/* The disclosure is a pointer convenience over what Right and Left already do,
                      so it is not a second tab stop inside the row. */}
          <span
            aria-hidden="true"
            onClick={() => {
              if (!row.item.hasChildren) return;
              if (isOpen) tree.close(row.item);
              else void tree.open(row.item);
            }}
            className="inline-flex size-(--control-sm) shrink-0 items-center justify-center text-muted pointer-coarse:size-(--control-lg)"
          >
            {row.item.hasChildren ? (
              <Icon icon={isOpen ? ChevronDown : ChevronRight} size="sm" />
            ) : null}
          </span>
          <span className={cn('contents', !selecting && 'pointer-coarse:hidden')}>
            <SelectCheckbox item={row.item} />
          </span>
          {tickKey === null ? null : (
            <button
              type="button"
              role="checkbox"
              aria-checked={done}
              aria-label={`Done: ${titleOf(row.item)}`}
              tabIndex={-1}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                setFocusedId(id);
                void tree.tick(row, !done);
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
              }}
              className={cn(
                'inline-flex size-(--control-sm) shrink-0 items-center justify-center rounded-full pointer-coarse:size-(--control-lg)',
                focusRing,
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'inline-flex size-4 items-center justify-center rounded-full border border-muted',
                  done && 'border-accent bg-accent text-background',
                )}
              >
                {done ? <Icon icon={Check} size="sm" /> : null}
              </span>
            </button>
          )}
          {renamingId === id ? (
            <RenameField
              title={row.item.title}
              onCommit={(title) => void tree.rename(row, title)}
              onCancel={() => {
                tree.cancelRename(id);
              }}
            />
          ) : (
            <Text
              as="span"
              variant="body"
              className={cn('min-w-0 flex-1', done && 'text-muted line-through')}
            >
              <Highlighted text={titleOf(row.item)} query={tree.query} />
            </Text>
          )}
          {progress !== null && progress.total > 0 && tickKey !== null ? (
            <Text
              as="span"
              variant="note"
              tone="muted"
              className="inline-flex shrink-0 items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                className="h-1 w-9 overflow-hidden rounded-sm bg-foreground/15"
              >
                <span className="block h-full bg-accent" style={barStyle} />
              </span>
              <span aria-hidden="true">{`${String(progress.done)}/${String(progress.total)}`}</span>
              <span className="sr-only">{`Done ${String(progress.done)} of ${String(progress.total)} inside`}</span>
            </Text>
          ) : null}
          {count !== null && count > 0 ? (
            <Text as="span" variant="note" tone="muted" className="shrink-0">
              <span aria-hidden="true">{count}</span>
              <span className="sr-only">{`Contains ${String(count)} lines`}</span>
            </Text>
          ) : null}
          <Button
            variant="icon"
            tabIndex={-1}
            aria-label={`Zoom into "${titleOf(row.item)}"`}
            onClick={(event) => {
              event.stopPropagation();
              void tree.zoomTo(row.item);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
            }}
            className="shrink-0 opacity-0 group-hover:opacity-100 group-focus:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          >
            <Icon icon={ZoomIn} size="sm" />
          </Button>
          {locked.has(id) ? (
            <>
              <Icon icon={Lock} size="sm" className="text-muted" />
              <span className="sr-only">, locked</span>
            </>
          ) : null}
          {loading.has(id) ? (
            <Text as="span" variant="caption" tone="muted">
              Loading
            </Text>
          ) : null}
          {/* Inside the row it is about, so the tree owns only rows and the new-item
                      group, and a screen reader hears the note as part of the row. */}
          {note !== null && note.itemId === id ? (
            <Text as="span" variant="caption" tone="accent" role="alert" className="basis-full">
              {note.text}
            </Text>
          ) : null}
        </div>
      )}
    </ContextMenu>
  );
}
