import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import {
  Icon,
  Select,
  Tabs,
  Text,
  cn,
  focusRing,
  inkWashStates,
  type MenuEntry,
  type TabItem,
} from '@nix/ui';
import { PanelLeft, PanelTop, Pin, PinOff, Plus, X } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router';

import { useLayoutKind, useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { chatLinkEntries, copyLinkEntry } from '@nix/web-collections/items/item-menu-entries';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { CHAT_PARAM, paneParam } from '@nix/web-platform/panes/pane-params';
import type { PaneState } from '@nix/web-platform/panes/pane-state';
import type { ShellContext } from '../shell/shell-context';
import { useSelectedItem } from '@nix/web-platform/routing/selected-item';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import {
  carriesTabTransfer,
  readTabTransfer,
  TAB_DOCK_EDGES,
  TAB_DOCK_LABELS,
  writeTabTransfer,
  type TabTransferPayload,
} from './tab-transfer';
import { useTabOrientationStore } from './tab-orientation-store';
import {
  chatScopeOfTab,
  chatTabId,
  isChatTabId,
  useTabStore,
} from '@nix/web-foundation/lib/tab-store';
import { useDocumentTabs } from './use-document-tabs';
import { useOpenChat } from '@nix/web-pets/pets/use-open-chat';
import { OPEN_NEW_TAB_PICKER_EVENT, OPEN_TAB_SWITCHER_EVENT } from './new-tab-picker';
import { TITLE_ROW_TABS_ID } from './title-row-slot';
import { useOpenItem } from './use-open-item';
import type { TabTransferControl } from './use-tab-transfer';

/**
 * One pane's open documents.
 *
 * **This is not the tab strip `app-shell.tsx` and `view-switcher.tsx` describe rejecting.** Those
 * rejected turning a *view of one container* (Board vs. List) or a *page in the shell's chrome*
 * into a destination. This strip does neither: it does not choose how to look at anything, and it
 * is not shell chrome - it lives inside one pane and chooses which **item's own screen** (its
 * body, its own `ViewSwitcher`, its own breadcrumbs) that pane currently mounts. A pane held
 * exactly one item before panes could hold more than one at a time; this is that, not a reopening
 * of either prior decision. If you are about to remove this on the grounds that "we already
 * decided against tabs", re-read `pane-state.ts`'s `openBeside` doc comment first - the
 * multi-document problem this solves already existed.
 *
 * Closing the last tab in a pane closes the pane itself, matching an editor group whose last file
 * closes: there is no shape here for an empty pane to render, and inventing one would be a second
 * way to say "nothing is open" beside the one `EditorPage` already has. Closing the last tab of
 * the last pane clears the selection instead, which is the same empty state.
 *
 * **Horizontal or vertical is one preference for every pane, not one per pane** - see
 * `tab-orientation-store.ts`. The toggle lives here, beside the tabs it changes, rather than in a
 * settings screen this product does not otherwise have one of.
 */
export interface DocumentTabStripProps {
  readonly paneIndex: number;
  readonly tree: ShellContext['tree'];
  readonly activeItemId: string;

  /** The conversation scope this pane shows instead of its item, when it does. */
  readonly activeChat: string | undefined;
  readonly visiblePanes: readonly PaneState[];
  readonly draggedTab: TabTransferPayload | null;
  readonly onTabDragStarted: (payload: TabTransferPayload) => void;
  readonly onTabDragEnded: () => void;
  readonly onMoveTab: TabTransferControl['moveTab'];
  readonly canDockTab: TabTransferControl['canDockTab'];

  /** Closes this pane. Absent when it is the only one, matching `OpenItem`'s own `onClose`. */
  readonly onClosePane: (() => void) | undefined;
}

export function DocumentTabStrip({
  paneIndex,
  tree,
  activeItemId,
  activeChat,
  visiblePanes,
  draggedTab,
  onTabDragStarted,
  onTabDragEnded,
  onMoveTab,
  canDockTab,
  onClosePane,
}: DocumentTabStripProps): ReactNode {
  const { tabs } = useDocumentTabs(paneIndex, activeItemId);
  const { clear } = useSelectedItem();
  const { activateTab } = useOpenItem();
  const openChat = useOpenChat();
  const [searchParams, setSearchParams] = useSearchParams();
  // The tab showing: the conversation when the pane has one open, else its item.
  const activeId = activeChat === undefined ? activeItemId : chatTabId(activeChat);
  // A conversation opened by a link is only in the address; keep it as a tab once the pane moves
  // on to a note, the way one opened from the menu already is.
  const chatRecorded = useTabStore((state) =>
    (state.byPane[paneIndex] ?? []).some((tab) => tab.itemId === activeId),
  );
  const tabPinned = useTabStore((state) => state.tabPinned);
  const tabUnpinned = useTabStore((state) => state.tabUnpinned);
  // Set when the conversation is closed, so the record is not made again before the address follows.
  const dismissedChat = useRef<string | null>(null);
  useEffect(() => {
    if (activeChat === undefined) dismissedChat.current = null;
    else if (!chatRecorded && dismissedChat.current !== activeId) tabPinned(paneIndex, activeId);
  }, [activeChat, activeId, chatRecorded, tabPinned, paneIndex]);
  const tabClosed = useTabStore((state) => state.tabClosed);
  const workspace = useOptionalWorkspace();
  const chats = useChatActions();
  // A portrait tablet has the phone shell: its strip is always across the top and ends in the
  // tab-count button that opens the switcher grid.
  const portraitTablet = useLayoutKind() === 'tablet-portrait';
  const storedOrientation = useTabOrientationStore((state) => state.orientation);
  const orientation = portraitTablet ? 'horizontal' : storedOrientation;
  const orientationToggled = useTabOrientationStore((state) => state.orientationToggled);
  const finePointer = useMediaQuery('(pointer: fine)');
  // The payload object is the drag session token. A cancelled drag may leave this local value
  // behind after its source unmounts, but a later drag creates a different object, so stale
  // highlighting cannot revive before that later pointer actually enters this strip.
  const [dropTarget, setDropTarget] = useState<TabTransferPayload | null>(null);
  // The first pane's horizontal strip is drawn in the title row, where the shell leaves a slot for
  // it; every other strip stays at the top of its own pane. Without a slot (a strip rendered on its
  // own) it stays in place too.
  const [titleRow, setTitleRow] = useState(() => document.getElementById(TITLE_ROW_TABS_ID));
  useLayoutEffect(() => {
    // The shell commits the slot after the first render; read it once it exists.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTitleRow(document.getElementById(TITLE_ROW_TABS_ID));
  }, []);
  const inTitleRow = paneIndex === 0 && orientation === 'horizontal' && titleRow !== null;

  const destinations = visiblePanes.filter((pane) => pane.index !== paneIndex);
  const items: TabItem[] = tabs.map((tab) => {
    const scope = chatScopeOfTab(tab.itemId);
    if (scope !== null) {
      const noteTitle = scope === 'workspace' ? undefined : tree.find(scope)?.title;
      return {
        id: tab.itemId,
        label: noteTitle !== undefined && noteTitle.length > 0 ? `Chat: ${noteTitle}` : 'Chat',
        pinned: true,
      };
    }
    const itemTitle = tree.find(tab.itemId)?.title ?? '';
    const title = itemTitle === '' ? 'Untitled' : itemTitle;
    const payload: TabTransferPayload = { version: 1, itemId: tab.itemId, sourcePane: paneIndex };
    const dockDestination = canDockTab(payload, paneIndex)
      ? paneIndex
      : destinations.find((pane) => canDockTab(payload, pane.index))?.index;

    return {
      id: tab.itemId,
      label: title,
      pinned: tab.pinned,
      onTogglePin: () => {
        if (tab.pinned) tabUnpinned(paneIndex, tab.itemId, activeItemId);
        else tabPinned(paneIndex, tab.itemId);
      },
      ...(dockDestination === undefined
        ? {}
        : {
            dockActions: TAB_DOCK_EDGES.map((edge) => ({
              label: TAB_DOCK_LABELS[edge],
              onSelect: () => {
                onMoveTab(payload, dockDestination, title, edge);
              },
            })),
          }),
    };
  });

  const activeTitle = items.find((item) => item.id === activeId)?.label ?? 'Untitled';
  const canReceive =
    draggedTab !== null &&
    draggedTab.sourcePane !== paneIndex &&
    destinations.some((pane) => pane.index === draggedTab.sourcePane);

  function onDragEnter(event: DragEvent<HTMLDivElement>): void {
    if (canReceive && carriesTabTransfer(event.dataTransfer)) {
      event.preventDefault();
      setDropTarget(draggedTab);
    }
  }

  function onDragOver(event: DragEvent<HTMLDivElement>): void {
    if (canReceive && carriesTabTransfer(event.dataTransfer)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    if (!canReceive || !carriesTabTransfer(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    setDropTarget(null);
    const payload = readTabTransfer(event.dataTransfer);
    if (
      payload !== null &&
      payload.itemId === draggedTab.itemId &&
      payload.sourcePane === draggedTab.sourcePane
    ) {
      const title = tree.find(payload.itemId)?.title ?? '';
      onMoveTab(payload, paneIndex, title);
    }
    onTabDragEnded();
  }

  /** The pane goes back to its item. Replaces, so Back does not reopen a conversation just closed. */
  function leaveChat(): void {
    const next = new URLSearchParams(searchParams);
    next.delete(paneParam(CHAT_PARAM, paneIndex));
    setSearchParams(next, { replace: true });
  }

  function handleClose(itemId: string): void {
    // Closing a conversation never empties the pane: its item is still open beneath it.
    if (isChatTabId(itemId)) {
      dismissedChat.current = itemId;
      tabClosed(itemId);
      if (itemId === activeId) leaveChat();
      return;
    }

    // Conversations are not documents: a pane whose last document closes closes with them.
    const documents = tabs.filter((tab) => !isChatTabId(tab.itemId));
    const index = documents.findIndex((tab) => tab.itemId === itemId);
    const remaining = documents.filter((tab) => tab.itemId !== itemId);

    tabClosed(itemId);

    if (remaining.length === 0) {
      for (const tab of tabs) if (isChatTabId(tab.itemId)) tabClosed(tab.itemId);
      if (onClosePane === undefined) {
        clear();
      } else {
        onClosePane();
      }
      return;
    }

    if (itemId === activeItemId) {
      // The immediate left neighbour, falling back to the right when the closed tab was
      // leftmost - the same convention VS Code's own tab strip uses.
      const neighbor = remaining[Math.max(0, index - 1)];
      if (neighbor !== undefined) {
        activateTab(neighbor.itemId);
      }
    }
  }

  function activate(id: string): void {
    const scope = chatScopeOfTab(id);
    if (scope !== null) openChat(scope === 'workspace' ? null : scope);
    else activateTab(id);
  }

  /**
   * Closes several tabs at once, keeping `keep` open and showing it if the showing tab is among
   * those closed - the editor-group convention for "Close Others" and "Close to the Right".
   */
  function closeAllBut(keep: string, requested: readonly string[]): void {
    // Keeping a conversation keeps the item it sits on: that item is the pane's address.
    const closing = isChatTabId(keep) ? requested.filter((id) => id !== activeItemId) : requested;
    if (closing.length === 0) return;
    if (closing.includes(activeId)) activate(keep);
    if (closing.includes(activeId)) dismissedChat.current = activeId;
    for (const itemId of closing) tabClosed(itemId);
    publishNotice({
      key: 'tabs-closed',
      message: `${String(closing.length)} ${closing.length === 1 ? 'tab' : 'tabs'} closed.`,
    });
  }

  function tabActions(itemId: string): MenuEntry[] {
    const index = tabs.findIndex((tab) => tab.itemId === itemId);
    const tab = tabs[index];
    if (tab === undefined) return [];
    const others = tabs.filter((other) => other.itemId !== itemId).map((other) => other.itemId);
    const toTheRight = tabs.slice(index + 1).map((other) => other.itemId);
    const item = items[index];
    const title = item?.label ?? 'Untitled';
    return [
      {
        kind: 'action',
        label: 'Close',
        icon: X,
        shortcut: 'Delete',
        onSelect: () => {
          handleClose(itemId);
        },
      },
      {
        kind: 'action',
        label: 'Close other tabs',
        disabled: others.length === 0,
        onSelect: () => {
          closeAllBut(itemId, others);
        },
      },
      {
        kind: 'action',
        label: 'Close tabs to the right',
        disabled: toTheRight.length === 0,
        onSelect: () => {
          closeAllBut(itemId, toTheRight);
        },
      },
      // A conversation is always kept and has no document link to copy.
      ...(isChatTabId(itemId) ? [] : [{ kind: 'separator' as const }]),
      ...(item?.onTogglePin === undefined
        ? []
        : [
            {
              kind: 'action' as const,
              label: tab.pinned ? 'Unpin' : 'Keep open',
              icon: tab.pinned ? PinOff : Pin,
              onSelect: item.onTogglePin,
            },
          ]),
      ...(item?.dockActions ?? []),
      ...(workspace === null || isChatTabId(itemId)
        ? []
        : [
            copyLinkEntry(workspace.workspaceId, itemId, title),
            ...chatLinkEntries(chats, workspace.workspaceId, itemId, title),
          ]),
    ];
  }

  const strip = (
    <div
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDropTarget(null);
        }
      }}
      onDrop={onDrop}
      className={cn(
        'relative flex min-w-0',
        orientation === 'vertical' ? 'flex-col' : 'flex-row items-end bg-surface',
        // In the title row the header draws the line, so it also runs under the controls beside the tabs.
        orientation !== 'vertical' && !inTitleRow && 'border-b border-divider',
        inTitleRow && 'flex-1 max-lg:items-center pointer-coarse:items-center',
        dropTarget === draggedTab &&
          canReceive &&
          'bg-accent/10 outline-2 -outline-offset-2 outline-accent',
      )}
    >
      {/* First, before the tabs, so it stays in place when the layout flips. The icon names the
       *destination* layout, the same convention the sidebar's own collapse control uses. */}
      {portraitTablet ? null : (
        <button
          type="button"
          aria-label={
            orientation === 'vertical' ? 'Show tabs across the top' : 'Show tabs on the side'
          }
          onClick={orientationToggled}
          className={cn(
            'flex shrink-0 items-center justify-center self-start rounded-md p-1.5 text-muted hover:text-foreground any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg)',
            inTitleRow && 'max-lg:self-center pointer-coarse:self-center',
            focusRing,
            inkWashStates,
          )}
        >
          <Icon icon={orientation === 'vertical' ? PanelTop : PanelLeft} size="sm" />
        </button>
      )}
      <Tabs
        label="Open documents"
        items={items}
        activeId={activeId}
        orientation={orientation}
        onActivate={(itemId) => {
          if (itemId !== activeId) {
            activate(itemId);
          }
        }}
        onClose={handleClose}
        contextMenu={tabActions}
        {...(finePointer && (destinations.length > 0 || items.some((item) => item.dockActions))
          ? {
              drag: {
                canDrag: (itemId: string) => !isChatTabId(itemId),
                onStart: (itemId: string, event: DragEvent<HTMLElement>) => {
                  // A conversation is bound to its pane's runtime; it is not moved between panes.
                  if (isChatTabId(itemId)) {
                    event.preventDefault();
                    return;
                  }
                  const payload: TabTransferPayload = {
                    version: 1,
                    itemId,
                    sourcePane: paneIndex,
                  };
                  writeTabTransfer(event.dataTransfer, payload);
                  onTabDragStarted(payload);
                },
                onEnd: () => {
                  setDropTarget(null);
                  onTabDragEnded();
                },
              },
            }
          : {})}
        className={cn(
          'min-w-0',
          orientation === 'vertical' && 'flex-1',
          inTitleRow &&
            'max-lg:items-center max-lg:[&_[role=tab]]:text-base pointer-coarse:items-center pointer-coarse:[&_[role=tab]]:text-base',
        )}
      />

      {portraitTablet ? (
        <button
          type="button"
          aria-label={`Open tabs, ${String(tabs.filter((tab) => !isChatTabId(tab.itemId)).length)} open`}
          onClick={() => window.dispatchEvent(new Event(OPEN_TAB_SWITCHER_EVENT))}
          className={cn(
            'flex size-(--control-lg) shrink-0 items-center justify-center self-center',
            focusRing,
          )}
        >
          <Text
            as="span"
            variant="caption"
            className="flex size-6 items-center justify-center rounded-md border-2 border-current"
          >
            {tabs.filter((tab) => !isChatTabId(tab.itemId)).length}
          </Text>
        </button>
      ) : (
        <div
          className={cn(
            'flex shrink-0',
            orientation === 'vertical' ? 'flex-col items-stretch' : 'flex-row items-center',
          )}
        >
          <button
            type="button"
            aria-label="New tab"
            onClick={() => window.dispatchEvent(new Event(OPEN_NEW_TAB_PICKER_EVENT))}
            className={cn(
              'flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted hover:text-foreground any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg)',
              focusRing,
              inkWashStates,
            )}
          >
            <Icon icon={Plus} size="sm" />
          </button>

          {destinations.length > 0 && activeChat === undefined ? (
            <Select
              value=""
              aria-label={`Move active tab, ${activeTitle}, to another pane`}
              onChange={(event) => {
                const destination = Number(event.currentTarget.value);
                if (Number.isInteger(destination)) {
                  onMoveTab(
                    { version: 1, itemId: activeItemId, sourcePane: paneIndex },
                    destination,
                    activeTitle,
                  );
                }
              }}
              className="w-40 max-w-full"
              controlClassName="h-(--control-sm) ps-2 text-xs focus-visible:-outline-offset-2"
            >
              <option value="" disabled>
                Move active tab…
              </option>
              {destinations.map((pane) => {
                const title = tree.find(pane.itemId)?.title;
                return (
                  <option key={pane.index} value={pane.index}>
                    Pane {String(pane.index + 1)}:{' '}
                    {title !== undefined && title.length > 0 ? title : 'Untitled'}
                  </option>
                );
              })}
            </Select>
          ) : null}
        </div>
      )}

      {dropTarget === draggedTab && canReceive ? (
        <Text
          as="span"
          variant="caption"
          className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-accent-fill px-2 py-1 text-background shadow-sm"
        >
          Drop tab here
        </Text>
      ) : null}
    </div>
  );
  return inTitleRow ? createPortal(strip, titleRow) : strip;
}
