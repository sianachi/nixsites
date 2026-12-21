import {
  Icon,
  Input,
  Menu,
  Text,
  focusRing,
  inkWashStates,
  type ContextMenuTargetProps,
  type MenuEntry,
} from '@nix/ui';
import {
  ChevronDown,
  ChevronRight,
  FolderLock,
  GripVertical,
  MoreHorizontal,
  Pin,
  Plus,
  Shield,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useBookmarksStore, useIsKept } from '@nix/web-collections/items/use-bookmarks';
import type { rowGestures } from '@nix/web-collections/core/use-item-selection';
import type { TreeItem } from '@nix/web-collections/items/use-workspace-tree';
import type { ItemLandmarks } from '@nix/web-foundation/lib/item-landmarks';
import { ItemLandmarkIcon } from './item-landmark-dialog';
import { ROW_INDENT, indentAt, type DropZone } from './tree-geometry';

interface TreeRowProps {
  readonly contextTarget: ContextMenuTargetProps;
  readonly dragProps: HTMLAttributes<HTMLDivElement>;
  readonly item: TreeItem;
  readonly depth: number;
  readonly landmark: ItemLandmarks[string] | undefined;
  readonly selected: boolean;
  readonly inSelection: boolean;
  readonly zone: DropZone | null;
  readonly dropping: boolean;
  readonly expandable: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly gestures: ReturnType<typeof rowGestures>;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly openButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onOpenPinned: (itemId: string) => void;
  /** `data-flash` from `useFlash`: tints the row once after a move or a create. */
  readonly flashProps: { readonly 'data-flash'?: 'a' | 'b' };
  readonly contextItems: () => MenuEntry[];
  /** Adds a note inside this row; absent where it cannot take children, so no button is drawn. */
  readonly onAddInside?: (() => void) | undefined;
  /** Set on a just-added row: its title is a field until `onDone` says what was typed. */
  readonly naming?: { readonly onDone: (title: string | null) => void } | undefined;
}

/** The new row's title as a field: Enter or leaving it keeps what is typed, Escape keeps the default. */
function NameField({
  title,
  onDone,
}: {
  readonly title: string;
  readonly onDone: (title: string | null) => void;
}): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
    // jsdom has no scrollIntoView.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    field.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const finish = (value: string | null): void => {
    if (finished.current) return;
    finished.current = true;
    onDone(value);
  };
  return (
    <Input
      ref={field}
      tone="plain"
      aria-label="Name"
      defaultValue={title}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(event.currentTarget.value);
        if (event.key === 'Escape') {
          event.stopPropagation();
          finish(null);
        }
      }}
      onBlur={(event) => {
        finish(event.currentTarget.value);
      }}
    />
  );
}

/** The visible row of a tree node: expand control, title button, drag grip and actions menu. */
export function TreeRow(props: TreeRowProps): ReactNode {
  const {
    contextTarget,
    dragProps,
    item,
    depth,
    landmark,
    selected,
    inSelection,
    zone,
    dropping,
    expandable,
    expanded,
    onToggleExpanded,
    gestures,
    onKeyDown,
    openButtonRef,
    onOpenPinned,
    flashProps,
    contextItems,
    onAddInside,
    naming,
  } = props;
  const kept = useIsKept(item.id);
  const bookmarkDescriptionId = useId();
  const bookmarkError = useBookmarksStore((state) =>
    state.actionError?.itemId === item.id ? state.actionError.message : null,
  );
  const title = item.title || 'Untitled';
  const actionLabel = `Actions for ${item.title || 'Untitled'}`;
  const deleteProtected = item.noDelete === true;
  const managed = item.managedBy !== undefined && item.managedBy !== null;

  return (
    <>
      <div
        {...contextTarget}
        {...dragProps}
        {...flashProps}
        className={[
          'group relative flex cursor-grab items-center gap-1 rounded-md pr-1 active:cursor-grabbing',
          indentAt(ROW_INDENT, depth),
          selected
            ? 'bg-accent/14 shadow-[inset_2px_0_0_0_var(--color-accent-text)]'
            : inSelection
              ? 'bg-accent/10 shadow-[inset_2px_0_0_0_var(--color-accent-text)]'
              : 'hover:bg-accent/8',
          dropping && zone === 'inside' ? 'outline-2 -outline-offset-2 outline-accent' : '',
        ].join(' ')}
      >
        {/* A line where the item would land, rather than an outline round the row it would land
            beside. An outline says "into this"; a line between two rows says "between them", which
            is the thing being chosen. */}
        {dropping && zone !== 'inside' ? (
          <span
            aria-hidden="true"
            className={[
              'pointer-events-none absolute inset-x-0 h-0.5 bg-accent',
              zone === 'before' ? 'top-0' : 'bottom-0',
            ].join(' ')}
          />
        ) : null}

        {/* A tablet uses the same trailing chevron as the phone drawer, with space for a finger. */}
        {expandable ? (
          <button
            type="button"
            data-context-menu-ignore
            aria-label={`Expand ${item.title}`}
            aria-expanded={expanded}
            onClick={onToggleExpanded}
            className="flex size-(--control-sm) shrink-0 items-center justify-center rounded-md text-muted hover:text-foreground active:bg-accent/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent any-pointer-coarse:order-last any-pointer-coarse:size-(--control-lg)"
          >
            <Icon icon={expanded ? ChevronDown : ChevronRight} size="sm" />
          </button>
        ) : (
          <span
            aria-hidden="true"
            className="size-(--control-sm) shrink-0 any-pointer-coarse:hidden"
          />
        )}

        {naming === undefined ? (
          <button
            ref={openButtonRef}
            type="button"
            onClick={gestures.onClick}
            onDoubleClick={() => {
              onOpenPinned(item.id);
            }}
            // On the row's own control rather than on the wrapper: this is the element that takes
            // focus, so it is the one whose keys mean anything, and a div carrying key handlers is a
            // control that only looks like one.
            onKeyDown={onKeyDown}
            aria-current={selected ? 'page' : undefined}
            onKeyUp={gestures.onKeyUp}
            aria-describedby={kept ? bookmarkDescriptionId : undefined}
            className="flex min-h-(--control-md) min-w-0 flex-1 items-center gap-2 py-2 text-left any-pointer-coarse:min-h-(--control-lg) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            {kept ? (
              <>
                <Icon icon={Pin} size="sm" className="shrink-0 text-accent-text" />
                <span id={bookmarkDescriptionId} hidden>
                  Bookmarked
                </span>
              </>
            ) : (
              <ItemLandmarkIcon landmark={landmark} item={item} />
            )}
            <Text as="span" variant="bodySmall" truncate>
              {item.title || 'Untitled'}
            </Text>
            {deleteProtected ? (
              <>
                <Icon icon={Shield} size="sm" className="shrink-0 text-muted" />
                <span className="sr-only">
                  {managed ? 'Part of a linked calendar' : 'Protected from deletion'}
                </span>
              </>
            ) : null}
            {item.noChildren === true ? (
              <>
                <Icon icon={FolderLock} size="sm" className="shrink-0 text-muted" />
                <span className="sr-only">Does not accept new children</span>
              </>
            ) : null}
            {/* Multi-select is announced in words now that the row is a plain list item. */}
            {inSelection && !selected ? <span className="sr-only">Selected</span> : null}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ItemLandmarkIcon landmark={landmark} item={item} />
            <NameField title={item.title || 'Untitled'} onDone={naming.onDone} />
          </div>
        )}

        {/* Touch rows keep Add inside and Move in the visible actions menu. */}
        <span
          aria-hidden="true"
          className="pointer-events-none hidden shrink-0 text-muted group-focus-within:flex group-hover:flex any-pointer-coarse:hidden!"
        >
          <Icon icon={GripVertical} size="sm" />
        </span>

        {onAddInside === undefined || naming !== undefined ? null : (
          <button
            type="button"
            data-context-menu-ignore
            onClick={onAddInside}
            aria-label={`Add inside ${title}`}
            title={`Add inside ${title}`}
            className={`hidden size-(--control-sm) shrink-0 items-center justify-center rounded-sm text-muted hover:text-foreground group-hover:flex group-focus-within:flex any-pointer-coarse:hidden! ${inkWashStates} ${focusRing}`}
          >
            <Icon icon={Plus} size="sm" />
          </button>
        )}

        <Menu label={actionLabel} items={contextItems()}>
          {(trigger) => (
            <button
              {...trigger}
              data-context-menu-ignore
              aria-label={actionLabel}
              title={actionLabel}
              className={`flex size-(--control-sm) shrink-0 items-center justify-center rounded-sm text-muted hover:text-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100 any-pointer-coarse:size-(--control-lg) any-pointer-coarse:opacity-100 ${inkWashStates} ${focusRing}`}
            >
              <Icon icon={MoreHorizontal} size="sm" />
            </button>
          )}
        </Menu>
      </div>
      {bookmarkError === null ? null : (
        <Text variant="note" role="alert" tone="accent" className={indentAt(ROW_INDENT, depth)}>
          {bookmarkError}
        </Text>
      )}
    </>
  );
}
