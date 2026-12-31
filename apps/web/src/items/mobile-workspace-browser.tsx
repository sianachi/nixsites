import { treeChildrenEntry } from '@nix/web-collections/items/item-menu-entries';
import { Button, ContextMenu, Icon, Menu, Text, useUndo, type MenuEntry } from '@nix/ui';
import {
  ArrowLeft,
  ChevronRight,
  EyeOff,
  FolderInput,
  FolderUp,
  MoreHorizontal,
  Pin,
  Plus,
  Shapes,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { PaneViewport } from '@nix/web-foundation/layout/pane-viewport';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import {
  childrenHiddenInTree,
  type WorkspaceTree,
} from '@nix/web-collections/items/use-workspace-tree';
import { useItemLandmarks } from './use-item-landmarks';
import { BookmarkButton } from '../bookmarks/bookmark-button';
import { useBookmarksStore } from '@nix/web-collections/items/use-bookmarks';
import { ExplorerHeading, ExplorerPin, PinnedHeading, useExplorerPins } from './explorer-pins';
import { ExplorerSearch, type RenderNavigation } from './explorer-search';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { useOptionalItemCommands } from '@nix/web-collections/items/item-commands-context';
import { ItemLandmarkDialog, ItemLandmarkIcon } from './item-landmark-dialog';
import { MobileItemMove } from './mobile-item-move';
import { undoTreeChange } from './undo-tree-change';
import { useUndoableMove } from './use-undoable-move';

export function MobileWorkspaceBrowser({
  tree,
  parentId,
  onParent,
  onOpen,
  onAdd,
  renderNavigation,
  searchRef,
  drawerHeader,
}: {
  readonly drawerHeader?: ReactNode;
  readonly tree: WorkspaceTree;
  readonly parentId: string | null;
  readonly onParent: (id: string | null) => void;
  readonly onOpen: (id: string) => void;
  readonly onAdd?: () => void;
  readonly renderNavigation?: RenderNavigation | undefined;
  readonly searchRef?: RefObject<HTMLInputElement | null>;
}): ReactNode {
  const visibility = useHiddenItems();
  const commands = useOptionalItemCommands();
  const move = useUndoableMove(tree);
  const undo = useUndo();
  const [movingId, setMovingId] = useState<string | null>(null);
  const landmarks = useItemLandmarks();
  const iconReturnFocus = useRef<HTMLButtonElement | null>(null);
  const [iconItem, setIconItem] = useState<{
    readonly scope: string | null;
    readonly id: string;
    readonly title: string;
  } | null>(null);
  // The row that opened a level unmounts. Keep a single focus target in the next level,
  // and take the reader back to that same row when they go up again.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const levelControl = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    levelControl.current?.focus();
  }, [parentId]);

  const { roots, shortcuts } = useExplorerPins(tree);
  const keptIds = useBookmarksStore((state) => state.keptIds);
  const keep = useBookmarksStore((state) => state.keep);
  const parent = parentId === null ? null : tree.find(parentId);
  const parentTitle = (parent?.title ?? '') || 'Untitled';
  const parentHidden = parent !== null && childrenHiddenInTree(parent);
  const visible =
    parentId === null
      ? roots
      : parentHidden
        ? []
        : tree.childrenOf(parentId).filter((item) => !visibility.hiddenSet.has(item.id));
  const loading =
    tree.status === 'loading' || (parentId !== null && tree.isLoadingChildren(parentId));
  return (
    <aside
      aria-label="Explorer"
      tabIndex={-1}
      className="flex min-h-0 min-w-0 w-full flex-1 flex-col bg-background"
    >
      {drawerHeader}
      <ExplorerSearch
        tree={tree}
        landmarks={landmarks.landmarks}
        onOpen={onOpen}
        searchRef={searchRef}
        pinned={
          parentId === null && shortcuts.length > 0 ? (
            <div className="px-3 pb-2">
              <PinnedHeading />
              {shortcuts.map((pin) => (
                <ExplorerPin
                  key={pin.itemId}
                  pin={pin}
                  tree={tree}
                  landmarks={landmarks.landmarks}
                  onOpen={onOpen}
                />
              ))}
            </div>
          ) : null
        }
        renderNavigation={parentId === null ? renderNavigation : undefined}
      >
        {parentId === null ? null : (
          <div className="mx-3 mb-2 flex shrink-0 items-center gap-1 border-b border-divider pb-2">
            <Button
              variant="icon"
              aria-label="Up one level"
              ref={returnTo === null ? levelControl : undefined}
              onClick={() => {
                setReturnTo(parentId);
                onParent(parent?.parentId ?? null);
              }}
            >
              <Icon icon={ArrowLeft} size="md" />
            </Button>
            <Button
              variant="ghost"
              className="min-w-0 flex-1 justify-start"
              aria-label={`Open ${parentTitle}`}
              onClick={() => {
                onOpen(parentId);
              }}
            >
              <Text as="span" variant="h5" truncate>
                {parentTitle}
              </Text>
            </Button>
          </div>
        )}
        {loading ? (
          <Text variant="note" role="status" className="p-3">
            Loading items…
          </Text>
        ) : null}
        {tree.error ? (
          <div className="p-3">
            <Text variant="note" role="alert">
              {tree.error}
            </Text>
            <Button
              variant="ghost"
              onClick={() => {
                if (parentId) void tree.expand(parentId);
                else void tree.reload();
              }}
            >
              Try again
            </Button>
          </div>
        ) : null}
        <PaneViewport
          scrollKey={`mobile-workspace:${parentId ?? 'root'}`}
          className={
            parentId === null && renderNavigation
              ? 'px-3 pb-2'
              : 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2'
          }
        >
          {parentId === null ? <ExplorerHeading tree={tree} onAdd={onAdd} /> : null}
          {visible.map((item) => {
            const kept = keptIds.has(item.id);
            const actions: MenuEntry[] = [
              ...(item.noChildren === true || childrenHiddenInTree(item) || tree.isLocked(item.id)
                ? []
                : [
                    {
                      kind: 'action' as const,
                      label: 'Add a note inside',
                      icon: Plus,
                      onSelect: () => {
                        const name = item.title || 'Untitled';
                        void tree.create(item.id, 'Untitled note').then(({ id, refusal }) => {
                          if (id === null) {
                            undo.notify(refusal ?? 'The note could not be created.');
                            return;
                          }
                          onOpen(id);
                          undo.push(`Added a note inside "${name}"`, () =>
                            undoTreeChange(tree.remove(id)),
                          );
                        });
                      },
                    },
                  ]),
              ...(kept
                ? []
                : [
                    {
                      kind: 'action' as const,
                      label: 'Pin to Explorer',
                      icon: Pin,
                      onSelect: () => {
                        void keep(item.id).then(() => {
                          const { actionError } = useBookmarksStore.getState();
                          if (actionError?.itemId === item.id)
                            publishNotice({
                              key: 'explorer-pin-failed',
                              message: actionError.message,
                            });
                        });
                      },
                    },
                  ]),
              {
                kind: 'action',
                label: 'Move to…',
                icon: FolderInput,
                onSelect: () => {
                  setMovingId(item.id);
                },
              },
              ...(item.parentId === null
                ? []
                : [
                    {
                      kind: 'action' as const,
                      label: 'Move to top level',
                      icon: FolderUp,
                      onSelect: () => {
                        void move(item.id, null, tree.childrenOf(null).at(-1)?.id ?? null);
                      },
                    },
                  ]),
              treeChildrenEntry(tree, item),
              ...(landmarks.enabled
                ? [
                    {
                      kind: 'action' as const,
                      label: 'Choose icon…',
                      icon: Shapes,
                      onSelect: () => {
                        setIconItem({
                          scope: landmarks.scope,
                          id: item.id,
                          title: item.title || 'Untitled',
                        });
                      },
                    },
                  ]
                : []),
              {
                kind: 'action',
                label: 'Hide for me',
                icon: EyeOff,
                onSelect: () => {
                  visibility.hide(item.id, item.title);
                },
              },
              ...(commands === null || item.noDelete === true
                ? []
                : [
                    {
                      kind: 'action' as const,
                      label: 'Delete',
                      icon: Trash2,
                      destructive: true,
                      onSelect: () => {
                        commands.deleteItem(item);
                      },
                    },
                  ]),
            ];
            return (
              <div key={item.id} className="flex min-w-0 items-center gap-1 rounded-md">
                <ContextMenu
                  label={`Actions for ${item.title || 'Untitled'}`}
                  items={[
                    {
                      label: 'Open',
                      onSelect: () => {
                        onOpen(item.id);
                      },
                    },
                    ...actions,
                  ]}
                >
                  {(target) => (
                    <Button
                      {...target}
                      variant="ghost"
                      className="min-h-(--control-lg) min-w-0 flex-1 justify-start text-left"
                      onClick={() => {
                        onOpen(item.id);
                      }}
                    >
                      <ItemLandmarkIcon landmark={landmarks.landmarks[item.id]} item={item} />
                      <Text as="span" variant="bodySmall" className="min-w-0 truncate font-medium">
                        {item.title || 'Untitled'}
                      </Text>
                    </Button>
                  )}
                </ContextMenu>
                {item.hasChildren &&
                !childrenHiddenInTree(item) &&
                tree.isExpanded(item.id) &&
                !tree.isLoadingChildren(item.id) &&
                !tree.isLocked(item.id) ? (
                  <Text as="span" variant="note" tone="muted">
                    {
                      tree
                        .childrenOf(item.id)
                        .filter((child) => !visibility.hiddenSet.has(child.id)).length
                    }
                  </Text>
                ) : null}
                {kept ? <BookmarkButton itemId={item.id} title={item.title} compact pin /> : null}
                <Menu label={`Actions for ${item.title || 'Untitled'}`} items={actions}>
                  {(trigger) => (
                    <Button
                      {...trigger}
                      onClick={() => {
                        iconReturnFocus.current = trigger.ref.current;
                        trigger.onClick();
                      }}
                      onKeyDown={(event) => {
                        iconReturnFocus.current = trigger.ref.current;
                        trigger.onKeyDown(event);
                      }}
                      variant="subtle"
                      className="min-h-(--control-lg) min-w-(--control-lg) shrink-0 px-2"
                      aria-label={`Actions for ${item.title || 'Untitled'}`}
                    >
                      <Icon icon={MoreHorizontal} size="sm" />
                    </Button>
                  )}
                </Menu>
                {item.hasChildren && !childrenHiddenInTree(item) ? (
                  <Button
                    variant="subtle"
                    className="min-h-(--control-lg) min-w-(--control-lg)"
                    aria-label={`Browse children of ${item.title || 'Untitled'}`}
                    ref={returnTo === item.id ? levelControl : undefined}
                    onClick={() => {
                      setReturnTo(null);
                      onParent(item.id);
                      void tree.expand(item.id);
                    }}
                  >
                    <Icon icon={ChevronRight} size="sm" />
                  </Button>
                ) : null}
              </div>
            );
          })}
          {!loading &&
          !tree.error &&
          visible.length === 0 &&
          (parentId !== null || shortcuts.length === 0) ? (
            <Text as="p" variant="note" tone="muted" className="p-3">
              {parentHidden
                ? 'Children are hidden from the tree. Open this item to see them in its views.'
                : tree.childrenOf(parentId).length > 0
                  ? 'Items here are hidden for you.'
                  : 'No items here yet. Use New note to create one.'}
            </Text>
          ) : null}
        </PaneViewport>
      </ExplorerSearch>
      {movingId === null ? null : (
        <MobileItemMove
          itemId={movingId}
          tree={tree}
          onClose={() => {
            setMovingId(null);
          }}
        />
      )}
      {iconItem?.scope !== landmarks.scope ? null : (
        <ItemLandmarkDialog
          key={`${landmarks.scope ?? ''}:${iconItem.id}`}
          title={iconItem.title}
          landmark={landmarks.landmarks[iconItem.id]}
          onSave={(landmark) => {
            landmarks.save(iconItem.id, landmark);
          }}
          onClose={() => {
            setIconItem(null);
            const invoker = iconReturnFocus.current;
            requestAnimationFrame(() => {
              if (invoker?.isConnected === true) invoker.focus();
            });
          }}
        />
      )}
    </aside>
  );
}
