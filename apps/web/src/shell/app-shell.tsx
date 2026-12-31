import { WorkspaceChatProvider, useWorkspaceChat } from '../chats/use-workspace-chat';
import { ChatPanelButton, WorkspaceChatPanel } from '../chats/workspace-chat-panel';
import { AppLaunchContext } from '@nix/web-platform/api/app-launch';
import {
  createWorkspaceOpening,
  WorkspaceOpeningContext,
} from '@nix/web-platform/api/workspace-opening';
import { prepareSpreadsheet } from '@nix/web-views/builtin-views';
import { beginItemSelection, cancelItemSelection } from '@nix/web-platform/api/item-selection';
import { LayoutGrid } from 'lucide-react';
import { NewItemDialog } from '../items/new-item-dialog';
import { uploadErrorText, uploadWorkspaceEntries } from '../items/drop-upload';
import { items, search } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { NewChatNote } from '@nix/web-pets/pets/chat/new-chat-note';
import { undoTreeChange } from '../items/undo-tree-change';
import { NoteCapture } from '../items/note-capture';
import {
  useMobileKeyboard,
  useVisualViewportHeight,
} from '@nix/web-foundation/layout/use-mobile-keyboard';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import { describeBulkDelete, executeBulkDelete } from '@nix/web-collections/items/bulk-delete';
import { ItemCommandsProvider } from '@nix/web-collections/items/item-commands-context';
import { ItemDialogProvider } from '../items/item-dialog-provider';
import { MobileNavigation } from './mobile-navigation';
import { petAttentionText } from '@nix/web-pets/pets/pet-attention';
import { usePetNavEntry } from '@nix/web-pets/pets/use-pet-nav-entry';
import { ImportDialog } from './lazy-screens';
import { MediaHost } from '@nix/web-pets/pets/calls/media-host';
import { PetJobCompanion } from '../pages/pet-page';
import { PwaControls } from '@nix/web-platform/pwa/pwa-controls';
import { useRememberLocation } from '@nix/web-platform/pwa/use-remember-location';
import { StatusLine, UndoRefusal, focusRing, useUndo } from '@nix/ui';
import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  use,
  useCallback,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { useAuth } from '@nix/web-platform/auth/auth-provider';
import { consumeInterruptedImportForWorkspace } from '@nix/web-foundation/lib/import-interrupted-notice';
import { useWorkspaceTree, type TreeItem } from '@nix/web-collections/items/use-workspace-tree';
import { announce, useAnnouncement } from '@nix/web-foundation/a11y/announcer';
import type { ShellContext } from './shell-context';
import { focusPane } from '@nix/web-platform/panes/pane-params';
import { usePanes } from '@nix/web-platform/panes/pane-state';
import { useSelectedItem } from '@nix/web-platform/routing/selected-item';
import { CommandPalette } from '../search/command-palette';
import { OPEN_NEW_TAB_PICKER_EVENT, OPEN_TAB_SWITCHER_EVENT } from '../tabs/new-tab-picker';
import { builtInCommands } from '../search/commands';
import {
  useBookmarksLoader,
  useBookmarksStore,
  useIsKept,
} from '@nix/web-collections/items/use-bookmarks';
import { MiniPlayer } from '@nix/web-foundation/audio/mini-player';
import { useOpenItem } from '../tabs/use-open-item';
import { useOpenDailyOnLaunch } from '@nix/web-workspaces/launch/use-open-daily-on-launch';
import { useUiSettingsSync } from '@nix/web-settings/settings/shared/use-ui-settings-sync';
import { DailyCaptureDialog } from '../daily-notes/daily-capture-dialog';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { WorkspaceGate } from '@nix/web-workspaces/workspaces/workspace-gate';
import { useTabStore } from '@nix/web-foundation/lib/tab-store';
import { CapabilitiesProvider } from '@nix/web-platform/session/capabilities-context';
import { useCurrentPrincipal } from '@nix/web-platform/session/use-current-principal';
import { paneClip } from '@nix/web-foundation/layout/regions';
import { SidebarOrderProvider } from './sidebar-order';
import type { RenderNavigation } from '../items/explorer-search';
import { NavRail } from './nav-rail';
import { useIconStripPreference } from '@nix/web-foundation/lib/icon-strip-preference';
import { useDrawerNavigation, useLayoutKind } from '@nix/web-foundation/layout/viewport';
import { useSidebar } from '@nix/web-foundation/layout/use-sidebar';
import { ZenPresentationContext } from '@nix/web-foundation/layout/zen-presentation';
import { useEdgeSwipeOpen } from '@nix/web-foundation/layout/use-edge-swipe';
import type { StructuredRecipeId } from '@nix/web-views/wizard/structured-recipes';
import { ShellHeader, type HeaderAccount } from './shell-header';
import { PhoneNavbar } from './phone/phone-navbar';
import { PhoneTopRow } from './phone/phone-top-row';
import { WorkspaceMenuButton } from './workspace-menu-button';
import { SettingsNavigationContext } from '../pages/settings-navigation-context';
import { TabSwitcher } from './phone/tab-switcher';
import { usePhoneTabs } from './phone/use-phone-tabs';
import { RouteDialog } from './route-dialog';
import { useRouteDialog } from '@nix/web-foundation/layout/route-dialog-context';
import { KeyboardShortcutsDialog } from '@nix/web-foundation/keyboard/keyboard-shortcuts-dialog';
import { useRevealOpenPanes, useShellShortcuts, useZenEscape } from './shell-effects';
import { ZenExit } from './zen-exit';
import { ProfileMenu } from './profile-menu';
import { DemoBanner } from '../demo/demo-banner';
import { DemoContext } from '../demo/demo-context';
import { useZenLayoutPreview, ZenLayoutPreview } from './zen-layout-preview';
import { StatusBar } from './status-bar';
import { useStatusBarPreference } from '@nix/web-foundation/lib/status-bar-preference';
import { NotificationInboxPanel } from './notifications/notification-inbox-panel';
import { receivedCollaboration } from '../collaboration/use-collaboration';
import { useNotificationLinks } from './notifications/use-notification-links';
import { directNotificationHref } from './notifications/direct-notification-href';
import { petDecisionNotificationHref } from './notifications/pet-decision-notification-href';
import { useNotificationsInbox } from './notifications/use-notifications-inbox';
import { ShellSidebar } from './shell-sidebar';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { WorkspaceInvitationNotice } from '@nix/web-workspaces/workspaces/workspace-invitation-notice';
import type { LaunchNavigationState } from '@nix/web-workspaces/launch/launch-intent';
import { viewCommitted } from '@nix/web-foundation/lib/view-transition';
import { onNotice } from '@nix/web-foundation/lib/notices';
import {
  claimZenSurface,
  onZenModeChanged,
  setZenMode,
  toggleZenMode,
  useZenActive,
} from '@nix/web-foundation/lib/zen-mode';

/**
 * The application chrome: one workspace, always visible.
 *
 * **There is no tab strip, and that is the point.** Tabs were a faithful reading of the design
 * file's five example screens and the wrong shape for the product: they made a board and a search
 * page into destinations, which they are not. A board is a way of looking at a container, and
 * searching is something you do while reading rather than instead of it. So the shell is a
 * persistent tree beside whatever is open, a search affordance that opens over the top, and a
 * profile menu holding what belongs to the person rather than to the document.
 *
 * The tree lives here rather than on the editor screen because it is how you move around; a tree
 * that appeared on one screen would make every other screen a dead end.
 *
 * ## The shell owns the viewport
 *
 * Exactly one element is `h-dvh`, exactly one element clips, and each pane owns exactly one
 * scroller. **Vertical belongs to the pane. Horizontal belongs to the view**, because only the view
 * knows what its wide axis is - a board scrolls through columns, a table through property columns,
 * and the pane cannot know which.
 *
 * That division is a convention the views keep, not something the CSS enforces. A pane's
 * `overflow-y-auto` makes it a scroll container on *both* axes - per CSS Overflow 3, one axis
 * leaving `visible` takes the other with it - so what actually keeps the horizontal axis quiet is
 * that every wide view brings its own `overflow-x-auto` and `min-w-0` lets the pane shrink to fit
 * around it. See `paneScroller` in `@nix/web-foundation/layout/regions`.
 *
 * This was previously unimplemented rather than mis-tuned, and it failed in two directions at once.
 * The root was `min-h-dvh`, so `flex-1` never had a definite height and no descendant's
 * `overflow-auto` ever had anything to scroll - every pane grew instead, and the page scrolled.
 * And nothing anywhere clipped: `min-w-0` lets a box shrink but does not stop a descendant painting
 * outside it, so a wide table pushed the *document* into horizontal scroll. Scrolling right then
 * slid the whole page, carrying the fixed sidebar off-screen while view content took the pixels it
 * had been holding - which read as content overflowing into the tree.
 *
 * **No view owns its own vertical axis today, and the one that looks like it does, does not.** The
 * calendar's hour grid carries an `overflow-y-auto` (`calendar-hours.tsx`), but the `Blueprint`
 * above it has no definite height, so the grid's 24 rows size that element instead of scrolling
 * inside it and the pane ends up carrying the whole thing. There are not two vertical scrollers
 * competing - there is one, and it is the pane's. Nothing is unreachable, so this is left alone
 * rather than restructured from the shell; a view that genuinely wants its own vertical axis would
 * need a definite height first, and that is a decision for the view.
 */

interface ShellProps {
  readonly closeSettings?: (() => void) | undefined;
}

export function AppShell(props: ShellProps): ReactNode {
  const subject = useSessionStore((state) => state.profile?.subject);
  return <AccountShell key={subject} {...props} />;
}

// Account state may survive a workspace switch. The keyed password gate still
// unmounts everything that reads a workspace, including the editor and its feeds.
function AccountShell({ closeSettings }: ShellProps): ReactNode {
  const principal = useCurrentPrincipal();
  useUiSettingsSync(principal.principal?.id);
  useBookmarksLoader();
  const notificationsInbox = useNotificationsInbox();
  const client = useApiClient();
  const { onArrived } = notificationsInbox;
  useEffect(
    () =>
      onArrived((entries) => {
        const workspaces = new Set(
          entries.flatMap((entry) =>
            entry.directConversationId != null && entry.workspaceId !== null
              ? [entry.workspaceId]
              : [],
          ),
        );
        for (const workspace of workspaces) client.cache.invalidate(['directMessages', workspace]);
        const messages = new Set(
          entries.flatMap((entry) =>
            entry.kind === 'message' && entry.itemId && entry.workspaceId
              ? [entry.workspaceId]
              : [],
          ),
        );
        for (const workspace of messages)
          client.cache.invalidate(['conversations', 'chats', workspace]);
      }),
    [client, onArrived],
  );
  return (
    <WorkspaceGate>
      <WorkspaceReads viewerId={principal.principal?.id ?? null} closeSettings={closeSettings}>
        <WorkspaceShell
          closeSettings={closeSettings}
          principal={principal}
          notificationsInbox={notificationsInbox}
        />
      </WorkspaceReads>
    </WorkspaceGate>
  );
}

function WorkspaceReads({
  children,
  viewerId,
  closeSettings,
}: {
  readonly children: ReactNode;
  readonly viewerId: string | null;
  readonly closeSettings: (() => void) | undefined;
}): ReactNode {
  const client = useApiClient();
  const launch = use(AppLaunchContext);
  const { workspaceId, workspace } = useWorkspace();
  const subject = useSessionStore((state) => state.profile?.subject ?? null);
  const available = workspace.pendingInvitationId === null;
  const opening = useMemo(
    () => (available ? createWorkspaceOpening(client, workspaceId, launch) : null),
    [available, client, launch, workspaceId],
  );
  // Before acceptance there is no workspace grant. Keep navigation available
  // without mounting the tree, live feeds, editor or first-run tour.
  if (!available) {
    return (
      <div className="flex min-h-dvh flex-col gap-3 bg-background p-3">
        <div className="self-start">
          <WorkspaceMenuButton />
        </div>
        <div className="mx-auto w-full max-w-xl">
          <WorkspaceInvitationNotice />
        </div>
      </div>
    );
  }
  return (
    <WorkspaceOpeningContext value={opening}>
      <SidebarOrderProvider key={workspaceId} workspaceId={workspaceId}>
        <WorkspaceChatProvider
          key={subject}
          workspaceId={workspaceId}
          viewerId={viewerId}
          closeSettings={closeSettings}
        >
          <MediaHost workspaceId={workspaceId} workspaceName={workspace.name} subject={subject}>
            {children}
          </MediaHost>
        </WorkspaceChatProvider>
      </SidebarOrderProvider>
    </WorkspaceOpeningContext>
  );
}

function WorkspaceShell({
  closeSettings,
  principal,
  notificationsInbox,
}: ShellProps & {
  readonly principal: ReturnType<typeof useCurrentPrincipal>;
  readonly notificationsInbox: ReturnType<typeof useNotificationsInbox>;
}): ReactNode {
  const navigate = useNavigate();
  const { workspaceId, workspace, workspaces, reload: reloadWorkspaces } = useWorkspace();
  useRememberLocation(workspaceId);
  useOpenDailyOnLaunch();
  const [dailyCaptureOpen, setDailyCaptureOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const { getAccessToken } = useAuth();
  const tree = useWorkspaceTree();
  const client = useApiClient();
  // What the New link dialog offers: anything readable, with the workspace named when it is another.
  const searchLinkTargets = useCallback(
    async (needle: string, signal: AbortSignal) =>
      (await client.query(search.searchItems(needle, 25), { signal })).results
        .filter((hit) => hit.type !== 'link')
        .map((hit) => ({
          id: hit.id,
          title: hit.title ?? 'Untitled',
          detail:
            hit.workspaceId === workspaceId
              ? null
              : (workspaces.find(({ id }) => id === hit.workspaceId)?.name ?? 'Another workspace'),
        })),
    [client, workspaceId, workspaces],
  );
  const capabilities = useMemo(
    () =>
      principal.principal === null
        ? null
        : {
            ...principal.principal.features,
            tenantAdministrator: principal.principal.isTenantAdministrator,
          },
    [principal.principal],
  );
  const location = useLocation();
  const { selectedId } = useSelectedItem();
  const selectedItem = selectedId === null ? undefined : tree.find(selectedId);
  const { panes } = usePanes();
  const { openPreview, openPinned, openBeside, canOpenBeside, besideRefusal } = useOpenItem();
  useEffect(
    () => () => {
      cancelItemSelection(client);
    },
    [client, workspaceId],
  );
  const selectFromTree = useCallback(
    (id: string): void => {
      // Only a confirmed click on an existing tree row. Moving focus to a pane
      // already showing this item is entirely local.
      if (!panes.some((pane) => pane.itemId === id)) {
        const row = tree.find(id);
        if (row) beginItemSelection(client, id);
        if (row?.defaultViewKind === 'sheet') prepareSpreadsheet();
      }
      openPreview(id);
    },
    [client, openPreview, panes, tree],
  );
  const announcement = useAnnouncement();
  const narrow = useDrawerNavigation();
  const routeDialog = useRouteDialog();
  const inStudio = routeDialog?.kind === 'studio';
  const keyboardVisible = useMobileKeyboard(narrow || inStudio);
  const demo = use(DemoContext);
  // One claim covers every workspace route, including pages without an open item.
  useLayoutEffect(claimZenSurface, []);
  const zen = useZenActive();
  const mainRef = useRef<HTMLElement>(null);
  const previousZen = useRef(zen);
  useEffect(() => {
    if (previousZen.current === zen) return;
    previousZen.current = zen;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement === null) {
        mainRef.current?.focus({ preventScroll: true });
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [zen]);

  const toggleBookmark = useBookmarksStore((state) => state.toggle);
  const selectedIsKept = useIsKept(selectedId);
  const chatPanel = useWorkspaceChat();
  const { openChat, openNoticeItem } = useNotificationLinks(workspaceId, openPreview);
  const chatPage =
    location.pathname === `/w/${workspaceId}/chats` ||
    location.pathname === `/w/${workspaceId}/chats/`;
  const panelOpen = chatPanel?.open === true && workspace.pendingInvitationId === null;
  const panelWithPet = panelOpen && chatPanel.params.get('pet') === '1';
  const nativeSidebar = useSidebar(narrow);
  const iconStrip = useIconStripPreference((state) => state.enabled);
  const statusBarOn = useStatusBarPreference((state) => state.enabled);
  const subject = useSessionStore((state) => state.profile?.subject ?? null);
  const zenLayout = useZenLayoutPreview(subject);
  const showRail = zenLayout.active ? zenLayout.visible('navigation') : iconStrip;
  // Chats already has a conversation list. Keep the Explorer one toggle away without
  // changing the user's saved width or visibility in the rest of the workspace.
  const [chatExplorer, setChatExplorer] = useState(false);
  const toggleChatExplorer = useCallback(() => {
    setChatExplorer((open) => !open);
  }, []);
  const sidebar =
    chatPage && !narrow && showRail && zenLayout.visible('explorer')
      ? { ...nativeSidebar, visible: chatExplorer, toggle: toggleChatExplorer }
      : narrow || zenLayout.visible('explorer')
        ? nativeSidebar
        : { ...nativeSidebar, visible: zenLayout.explorer, toggle: zenLayout.toggleExplorer };
  useEdgeSwipeOpen('left', narrow && !sidebar.visible, sidebar.toggle);
  const [searchOpen, setSearchOpen] = useState(false);
  const homePath = `/w/${workspaceId}`;
  const chatSearch = new URLSearchParams(location.search);
  const petInChats =
    chatPage &&
    chatSearch.get('pet') === '1' &&
    !chatSearch.has('direct') &&
    !chatSearch.has('group');
  const chatOwnsScreen = narrow && (chatPage || /^\/w\/[^/]+\/pet\/?$/.test(location.pathname));
  const visibleHeight = useVisualViewportHeight((chatOwnsScreen || inStudio) && keyboardVisible);
  // The installed app's Search shortcut lands here with a request to open search over whatever
  // is showing. Taken during render, once per history entry (React's pattern for state that
  // follows a changed input), then cleared from history so Back and a reload do not reopen it.
  // Ends a crossfade waiting on this navigation: the new location is in the DOM now, before
  // paint, which is the moment `withViewTransition` needs for its second snapshot.
  useLayoutEffect(() => {
    viewCommitted();
  }, [location.key]);
  const launchState = location.state as LaunchNavigationState | null;
  const [launchConsumed, setLaunchConsumed] = useState<string | null>(null);
  if (launchState?.openSearch === true && launchConsumed !== location.key) {
    setLaunchConsumed(location.key);
    setSearchOpen(true);
  }
  useEffect(() => {
    if (launchState?.openSearch !== true) return;
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [launchState, location.pathname, location.search, navigate]);
  const [workspaceImportOpen, setWorkspaceImportOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxStatusHost, setInboxStatusHost] = useState<HTMLDivElement | null>(null);
  const layout = useLayoutKind();
  const phone = layout === 'phone';
  const drawerOpen = narrow && sidebar.visible && !zen;
  // Phone conversations have their own header and Back button. The workspace controls
  // return on the list, leaving both the keyboard and the composer room to open.
  const phoneConversation =
    phone &&
    chatPage &&
    !drawerOpen &&
    workspace.pendingInvitationId === null &&
    (chatSearch.has('direct') || chatSearch.has('group') || petInChats);
  const [phoneNavHidden, setPhoneNavHidden] = useState(false);
  const routeDialogOpen = routeDialog !== null;
  const [tabsOpen, setTabsOpen] = useState(false);
  const [newTabOpen, setNewTabOpen] = useState(false);
  const [structuredOpen, setStructuredOpen] = useState<{
    readonly source: 'picker' | 'tab';
    readonly title?: string;
    readonly parentId?: string | null;
  } | null>(null);
  const [chatDestination, setChatDestination] = useState<{
    readonly parentId: string | null;
    readonly title: string;
  } | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadParent = useRef<string | null>(null);
  const uploading = useRef(false);
  useEffect(() => {
    const open = (): void => {
      setNewTabOpen(true);
    };
    const openSwitcher = (): void => {
      setTabsOpen(true);
    };
    window.addEventListener(OPEN_NEW_TAB_PICKER_EVENT, open);
    window.addEventListener(OPEN_TAB_SWITCHER_EVENT, openSwitcher);
    return () => {
      window.removeEventListener(OPEN_NEW_TAB_PICKER_EVENT, open);
      window.removeEventListener(OPEN_TAB_SWITCHER_EVENT, openSwitcher);
    };
  }, []);
  // Both tablet layouts take the phone's touch sizes through one root attribute (theme.css).
  const [companionDock, setCompanionDock] = useState<HTMLDivElement | null>(null);
  const [routeStatusHost, setRouteStatusHost] = useState<HTMLDivElement | null>(null);
  const [chatStatusHost, setChatStatusHost] = useState<HTMLDivElement | null>(null);
  const companionSlot = (
    <>
      {!chatPage && workspace.pendingInvitationId === null ? <ChatPanelButton /> : null}
      {layout === 'desktop' ? null : (
        <div ref={setCompanionDock} className="has-[.hidden]:hidden empty:hidden" />
      )}
    </>
  );
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (layout === 'tablet-portrait' || layout === 'tablet-landscape')
      root.dataset.layout = 'touch';
    else delete root.dataset.layout;
    return () => {
      delete root.dataset.layout;
    };
  }, [layout]);
  const phoneTabs = usePhoneTabs(selectedId);
  const petEntry = usePetNavEntry();
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const explorerSearchRef = useRef<HTMLInputElement>(null);

  // Restore focus once the header is interactive, before a new keyboard action can take it.
  const restoreExplorerFocus = useRef(false);
  useLayoutEffect(() => {
    if (drawerOpen || !restoreExplorerFocus.current) return;
    restoreExplorerFocus.current = false;
    sidebarToggleRef.current?.focus({ preventScroll: true });
  }, [drawerOpen]);

  function dismissExplorer(): void {
    restoreExplorerFocus.current = true;
    sidebar.toggle();
  }

  useBackDismiss(
    narrow &&
      (sidebar.visible || searchOpen || newTabOpen || workspaceImportOpen || inboxOpen || tabsOpen),
    () => {
      setTabsOpen(false);
      setNewTabOpen(false);
      setWorkspaceImportOpen(false);
      setSearchOpen(false);
      setInboxOpen(false);
      if (sidebar.visible) dismissExplorer();
    },
  );

  function startStructured(
    parentId: string | null,
    recipe: StructuredRecipeId,
    creation = structuredOpen,
  ): void {
    const search = parentId === null ? '' : `?parent=${encodeURIComponent(parentId)}`;
    const newTab = creation?.source === 'tab';
    const initialTitle = creation?.title;
    void navigate(`/w/${workspaceId}/new/${recipe}${search}`, {
      state: {
        ...(newTab ? { newTab: true, previousItemId: selectedId } : {}),
        ...(initialTitle ? { initialTitle } : {}),
      },
    });
    closeWorkspaceDrawer();
  }

  /** A passing refusal or result, said on the status line (itself a polite live region). */
  function notify(message: string): void {
    undo.notify(message);
  }

  // Where focus goes after a delete: the row that held it is gone, and the tree's own scroll region
  // inside `<WorkspaceSidebar>` is the nearest thing still guaranteed to be there.
  const treeRegionRef = useRef<HTMLDivElement>(null);

  const undo = useUndo();
  const notifyStatus = undo.notify;
  // Passing notices from anywhere in the workspace - a copied link, closed tabs - said once, here,
  // on the status line.
  useEffect(
    () =>
      onNotice((notice) => {
        notifyStatus(notice.message, notice.action);
      }),
    [notifyStatus],
  );

  // A notification that arrives while the app is open is said once on the status line with its
  // destination; it stays in the notifications inbox. Several at once become one line.
  useEffect(
    () =>
      notificationsInbox.onArrived((arrived) => {
        const [notification] = arrived;
        if (notification === undefined) return;
        receivedCollaboration(arrived);
        if (arrived.length > 1) {
          notifyStatus(`${String(arrived.length)} new notifications`, {
            label: 'View',
            onAction: () => {
              setInboxOpen(true);
            },
          });
          return;
        }
        const directHref = directNotificationHref(notification);
        if (directHref !== null) {
          notifyStatus(notification.title, {
            label: 'Open chat',
            onAction: () => {
              openChat(directHref);
            },
          });
          return;
        }
        const itemId = notification.itemId;
        const decisionHref = petDecisionNotificationHref(notification);
        const action =
          decisionHref !== null
            ? {
                label: 'Review',
                onAction: () => {
                  if (notification.readAt === null)
                    void notificationsInbox.markRead(notification.id);
                  void navigate(decisionHref);
                },
              }
            : itemId !== null
              ? {
                  label: 'Open',
                  onAction: () => {
                    openNoticeItem(itemId, notification);
                  },
                }
              : undefined;
        notifyStatus(notification.title, action);
      }),
    [navigate, notificationsInbox, openNoticeItem, openChat, notifyStatus],
  );

  // A screen that got torn down mid-import - a session expiring underneath it, chief among the
  // ways that happens - left a short, content-free summary behind for this workspace (see
  // `import-interrupted-notice.ts`). This is where it finally gets read: once, on arrival in the
  // workspace it names, as an ordinary status line rather than a special screen of its own.
  useEffect(() => {
    if (subject === null) {
      return;
    }
    const message = consumeInterruptedImportForWorkspace(workspaceId, subject);
    if (message !== null) {
      notify(message);
    }
    // Only the workspace and the person identify which pending notice, if any, belongs here; re-running this
    // whenever anything else changes would re-read storage that consuming it already cleared.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the workspace and person identify the notice.
  }, [workspaceId, subject]);

  /**
   * Deletes at once and reports it, rather than asking first: the interface used to gate this
   * behind `globalThis.confirm()`, on the reasoning that deletion read as permanent with no way
   * back. `tree.restore` already existed and had no caller - the honest fix was to give deletion
   * an undo instead of a better-looking confirmation.
   *
   * **Awaits `tree.remove` before claiming anything happened.** A message sent with the request
   * would say "Deleted" before it was true, and keep saying it on a refusal. No message is the
   * honest response to a refusal; the foot-of-sidebar alert (`tree.error`) explains it.
   */
  async function requestDelete(
    item: Pick<TreeItem, 'id' | 'title' | 'hasChildren'>,
  ): Promise<void> {
    const title = item.title || 'Untitled';
    const { refusal } = await tree.remove(item.id);
    if (refusal !== null) {
      return;
    }

    // Focus goes to the tree region: the row that held it is gone.
    treeRegionRef.current?.focus();
    // The shared undo history: one Undo (button and Ctrl/Cmd+Z) for every reversible action.
    undo.push(
      item.hasChildren ? `Deleted "${title}" and everything inside it` : `Deleted "${title}"`,
      () => undoDeletion(item.id, title),
    );
  }

  /**
   * The bulk counterpart of `requestDelete`: one summary line for the whole batch, and one Undo
   * that restores every item that was deleted. The confirm dialog and the plan live with the
   * item commands; this only runs the deletes and says what happened.
   */
  async function requestDeleteMany(items: readonly TreeItem[]): Promise<readonly string[]> {
    const outcome = await executeBulkDelete(tree, items);
    if (outcome.deleted.length === 0 && outcome.failed.length === 0) return [];
    treeRegionRef.current?.focus();
    const summary = describeBulkDelete(outcome);
    // The summary names any failure, so one line says both; with nothing deleted there is no Undo.
    if (outcome.deleted.length > 0) {
      const remaining = new Set(outcome.deleted);
      undo.push(summary, async () => {
        for (const item of remaining) {
          const { refusal } = await tree.restore(item.id);
          if (refusal === null) remaining.delete(item);
        }
        if (remaining.size > 0) {
          const first = remaining.values().next().value;
          throw new UndoRefusal(
            `Restored ${String(outcome.deleted.length - remaining.size)} of ${String(outcome.deleted.length)} items. "${first?.title.trim() ? first.title : 'Untitled'}" could not be restored.`,
          );
        }
      });
    } else notify(summary);
    return outcome.deleted.map((item) => item.id);
  }

  async function undoDeletion(itemId: string, title: string): Promise<void> {
    const { refusal } = await tree.restore(itemId);
    if (refusal !== null) {
      throw new UndoRefusal(`"${title}" could not be restored.`);
    }
  }

  useRevealOpenPanes(tree, panes);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  /**
   * Creates an untitled note at the root and opens it - from the palette's command and from its
   * shortcut alike. Awaited for its answer, not fired and forgotten: `create` reports either an id
   * or a refusal, and dropping both meant a command that fired onto either a document nobody could
   * find or a silent failure - which is how people end up with six items called "Untitled".
   */
  function createUntitledNote(): void {
    createNote('Untitled note', openPreview);
  }

  /** Keeps the note on screen as a tab (a preview would be replaced), then opens another beside it. */
  function openInNewTab(itemId: string): void {
    if (selectedId !== null && selectedId !== itemId)
      useTabStore.getState().tabPinned(0, selectedId);
    openPinned(itemId);
  }

  /** The new-tab picker's last row: a note titled with the query, opened in its own tab. */
  function createNoteInNewTab(title: string): void {
    createNote(title, openInNewTab);
  }

  function createNote(title: string, open: (itemId: string) => void): void {
    void tree.create(null, title).then((outcome) => {
      if (outcome.id !== null) {
        open(outcome.id);
        return;
      }

      const message = outcome.refusal ?? 'That could not be created.';
      // Both at once: the live region alone spoke only to a screen reader, and the palette has
      // already closed by the time this lands, so a sighted reader saw a command fire and then
      // nothing - the same silent-failure shape `requestDelete` above exists to avoid.
      notify(message);
    });
  }

  // Said once, here, whatever asked: the shortcut, the palette, the page's button and the exit
  // control all change the same store, and the layout change is otherwise silent to a screen reader.
  useEffect(
    () =>
      onZenModeChanged((on) => {
        announce(on ? 'Zen mode on' : 'Zen mode off');
      }),
    [],
  );
  useZenEscape(zen, () => {
    setZenMode(false);
  });

  useShellShortcuts({
    search: () => {
      setSearchOpen(true);
    },
    'new-note': createUntitledNote,
    'toggle-sidebar': sidebar.toggle,
    'chat-panel': () => {
      if (workspace.pendingInvitationId === null) chatPanel?.toggle();
    },
    zen: toggleZenMode,
    back: () => {
      void navigate(-1);
    },
    forward: () => {
      void navigate(1);
    },
    shortcuts: () => {
      setShortcutsOpen(true);
    },
  });

  // The pet launcher (`pet-companion.tsx`) reads `--mobile-nav-height` to sit above the bottom
  // navigation rather than under it. No token names the nav's rendered height - it depends on the
  // PWA install/update banner above it (see `bottomChromeRef` below) as much as on the nav
  // itself - so it is measured here, where both live, rather than guessed at in the launcher.
  // Removed rather than left stale whenever the nav is not rendered (a wide screen, the software
  // keyboard covering it, or Zen having taken it away), so a leftover value from before a resize
  // never survives past the layout it was measured for.
  const bottomChromeRef = useRef<HTMLDivElement | null>(null);
  // A narrow desktop with its rail turned off still needs the compact navigation actions.
  const bottomNavigation = phone || (narrow && layout === 'desktop' && !showRail);
  const navRendered = bottomNavigation && !keyboardVisible && !zen && !phoneConversation;
  const statusBarShown =
    (zenLayout.active ? zenLayout.visible('status') : statusBarOn) &&
    !narrow &&
    !keyboardVisible &&
    !zen;
  useEffect(() => {
    const node = bottomChromeRef.current;
    if (!navRendered || !node) {
      document.documentElement.style.removeProperty('--mobile-nav-height');
      // Told, not just left to notice on its own next measurement: the pet launcher's dragged or
      // clamped position (`pet-companion.tsx`) reads this property once per resize rather than on
      // every render, so a value that goes stale without the nav resizing itself - the launcher's
      // own home going away entirely - needs its own signal to be picked up promptly.
      window.dispatchEvent(new Event('nix-mobile-nav-resized'));
      return;
    }
    const publish = (): void => {
      document.documentElement.style.setProperty(
        '--mobile-nav-height',
        `${String(node.getBoundingClientRect().height)}px`,
      );
      window.dispatchEvent(new Event('nix-mobile-nav-resized'));
    };
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      document.documentElement.style.removeProperty('--mobile-nav-height');
      window.dispatchEvent(new Event('nix-mobile-nav-resized'));
    };
  }, [navRendered, phoneNavHidden]);

  // The wide layout's Search, bell and profile, at the right of the title row.
  const account: HeaderAccount = {
    principal,
    unreadNotifications: notificationsInbox.unread,
    onOpenSearch: () => {
      setSearchOpen(true);
    },
    onOpenInbox: () => {
      setInboxOpen(true);
    },
  };

  const homeCurrent =
    panes.length === 0 && (location.pathname === homePath || location.pathname === `${homePath}/`);
  const homeInHeader = !showRail;
  const sidebarInbox = {
    unreadNotifications: notificationsInbox.unread,
    onOpenInbox: openBottomInbox,
  };
  const renderNavigation: RenderNavigation = (content, pinned, closeArrangement) => (
    <NavRail
      pinned={pinned}
      closeArrangement={closeArrangement}
      hiddenDestinations={zenLayout.hiddenDestinations}
      onImport={openWorkspaceImport}
      onNavigate={narrow ? focusWorkspaceContent : undefined}
      inbox={sidebarInbox}
      phoneDrawer={phone}
    >
      {content}
    </NavRail>
  );
  function closeWorkspaceDrawer(): void {
    if (narrow && sidebar.visible) sidebar.toggle();
  }

  function focusWorkspaceContent(): void {
    closeWorkspaceDrawer();
    focusPane(0);
  }

  function openBottomSearch(): void {
    closeWorkspaceDrawer();
    setSearchOpen(true);
  }

  function openBottomCapture(): void {
    closeWorkspaceDrawer();
    setCaptureOpen(true);
  }

  function openBottomInbox(): void {
    closeWorkspaceDrawer();
    setInboxOpen(true);
  }

  function openWorkspaceImport(): void {
    if (narrow && sidebar.visible) {
      // Keep one Back entry while the drawer hands off to Import.
      sidebarToggleRef.current?.focus();
      flushSync(() => {
        sidebar.toggle();
        setWorkspaceImportOpen(true);
      });
      return;
    }
    setWorkspaceImportOpen(true);
  }

  const compactDestinations =
    !phone && !showRail ? (
      <NavRail
        compact
        hiddenDestinations={zenLayout.hiddenDestinations}
        onImport={openWorkspaceImport}
        onNavigate={narrow ? focusWorkspaceContent : undefined}
      />
    ) : null;
  const structuredParentId = structuredOpen?.parentId ?? selectedId;
  const structuredDestination =
    structuredParentId === null
      ? null
      : {
          id: structuredParentId,
          name: tree.find(structuredParentId)?.title ?? 'Current item',
        };
  const presentation = !zenLayout.active
    ? null
    : {
        collectionTools: zenLayout.visible('view'),
        noteInsert: zenLayout.visible('insert'),
        noteAdvanced: zenLayout.visible('advanced'),
        statusBar: statusBarShown,
      };

  return (
    // design-token-exempt: device safe-area insets protect content in portrait and landscape.
    <div
      style={visibleHeight === null ? undefined : { height: visibleHeight }} // design-token-exempt: the keyboard-reduced visual viewport height is measured at runtime.
      className="group/workspace has-[[data-desktop-writing-tools]]:[--desktop-note-toolbar-clearance:calc(var(--spacing)*20)] flex h-dvh flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] data-[phone-conversation]:pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] font-body text-foreground data-[zen-insert=hide]:[&_[data-zen-tool=insert]]:hidden data-[zen-advanced=hide]:[&_[data-zen-tool=advanced]]:hidden data-[zen-view=hide]:[&_[data-zen-tool=view]]:hidden"
      data-phone-conversation={phoneConversation || undefined}
      data-keyboard-visible={keyboardVisible || undefined}
      data-zen-insert={presentation?.noteInsert === false ? 'hide' : undefined}
      data-zen-advanced={presentation?.noteAdvanced === false ? 'hide' : undefined}
      data-zen-view={presentation?.collectionTools === false ? 'hide' : undefined}
    >
      {/* First focusable thing in the document, for everybody, on every screen. It used to live in
          a layout element that the route tree had stopped rendering, so in practice the app had no
          skip link at all.

          Every box property is re-applied under `focus:`, which looks redundant and is not:
          `.focus\:not-sr-only:focus` sets `padding: 0` at two-class specificity, so a plain `px-4`
          loses to it and the link paints as bare text in the very corner of the viewport - with the
          top and left of its focus ring outside the window, which is the one thing a focus
          indicator may not be. Offset from the corner and given elevation because it covers the
          header rather than sitting in the layout.

          The full stacking ladder, lowest to highest: pane content and the drawer's own scrim
          (`z-0`) < the drawer panel (`z-10`) < the profile menu (`z-20`) < the status line
          (`z-[25]`, below) < the search overlay (`z-30`, `aria-modal="true"`) < this skip link
          (`z-50`). The drawer's own pair sit inside the pane row beside `<main>`, not inside
          `<main>` itself, but `<main>` carries `isolate` (below) precisely so nothing inside a pane
          - `sheet-grid.tsx`'s own `z-20`/`z-30`/`z-40` layers, or its drag overlay - can climb into
          the root context and outrank the header's popovers the way the drawer used to before it
          got its own numbers put in their place.

          The status line sits *below* the search overlay: the overlay is `aria-modal="true"`, so
          everything outside it is unavailable while it is open, the status line included. `z-50`
          clears all of them, being the one control that must never be covered. */}
      {/* One live region for the whole shell, mounted for the session. The things it reads -
          a pane opened, a pane closed, a control refusing - happen in components that come and go,
          and a region that unmounted with them would take the message with it. Polite, because it
          reports a change the reader asked for rather than interrupting one they did not.

          Never keyed and never conditionally rendered. A live region has to be in the
          accessibility tree before its contents change; one that appears together with its text is
          the canonical reason a region says nothing at all. Saying the same thing twice is handled
          in the announcer, by varying the string rather than the element. */}
      <p aria-live="polite" className="sr-only">
        {announcement.text}
      </p>

      {/* In Zen the exit control is the first thing Tab reaches, and the skip link is not drawn:
          with the rail, tree and header gone there is nothing between the top of the page and the
          content for it to skip. */}
      {zen ? (
        <ZenExit>
          <ProfileMenu principal={principal} compactTrigger preferences={zenLayout} />
        </ZenExit>
      ) : (
        <a
          href="#main"
          onClick={(event) => {
            // `#main` is `inert` while the drawer covers it (see the `<main>` element below), so the
            // browser's own anchor-jump would land focus nowhere - the one thing "skip to content" is
            // for. Dismissing the drawer is part of getting to the content it is covering, the same
            // reading the sidebar's row-selection path gives it, so this closes it and sends
            // focus to the pane exactly as that path does. Left alone everywhere else: on a wide
            // screen, or a narrow one with the drawer already closed, `<main>` was never inert and the
            // default jump already works.
            if (narrow && sidebar.visible) {
              event.preventDefault();
              sidebar.toggle();
              focusPane(0);
              requestAnimationFrame(() => {
                if (!mainRef.current?.contains(document.activeElement)) {
                  mainRef.current?.focus({ preventScroll: true });
                }
              });
            }
          }}
          className={`sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:shadow-md ${focusRing}`}
        >
          Skip to content
        </a>
      )}

      {/* A closed desktop sidebar and a portrait tablet retain one narrow strip of destinations.
          The expanded panel owns the same links beside its tree. */}
      <div className="flex min-h-0 flex-1">
        {!zen && !phone && showRail && (!sidebar.visible || narrow) ? (
          <div className="flex min-h-0 shrink-0" inert={drawerOpen}>
            <NavRail
              hiddenDestinations={zenLayout.hiddenDestinations}
              onImport={openWorkspaceImport}
              inbox={sidebarInbox}
            />
          </div>
        ) : null}

        <div className={`flex flex-1 flex-col ${paneClip}`}>
          {zen ? null : (
            <div hidden={keyboardVisible || phoneConversation} inert={drawerOpen}>
              {phone ? (
                <PhoneTopRow
                  companion={companionSlot}
                  workspaceSwitch={<WorkspaceMenuButton />}
                  profile={
                    <ProfileMenu
                      principal={principal}
                      preferences={zenLayout}
                      showWorkspaceMenu={false}
                    />
                  }
                  sidebarToggleRef={sidebarToggleRef}
                  sidebarVisible={sidebar.visible}
                  homePath={homePath}
                  homeCurrent={homeCurrent}
                  onHome={focusWorkspaceContent}
                  navigationHidden={phoneNavHidden}
                  onToggleNavigation={() => {
                    setPhoneNavHidden((hidden) => !hidden);
                  }}
                  hasItem={selectedId !== null}
                  onToggleSidebar={sidebar.toggle}
                />
              ) : (
                <ShellHeader
                  companion={companionSlot}
                  compactDestinations={compactDestinations}
                  homeCurrent={homeCurrent}
                  home={
                    homeInHeader
                      ? { to: homePath, current: homeCurrent, onActivate: focusWorkspaceContent }
                      : undefined
                  }
                  preferences={zenLayout}
                  sidebarVisible={sidebar.visible}
                  sidebarToggleRef={sidebarToggleRef}
                  onToggleSidebar={sidebar.toggle}
                  explorerWidth={sidebar.visible && !narrow ? sidebar.width : null}
                  account={account}
                />
              )}
            </div>
          )}
          {demo ? (
            <div hidden={keyboardVisible || zen} inert={drawerOpen}>
              <DemoBanner />
            </div>
          ) : null}

          {/* Nothing of a workspace is shown before its invitation is accepted. */}
          {workspace.pendingInvitationId !== null ? null : (
            <div className={`relative flex flex-1 ${paneClip}`}>
              {/* Around the sidebar as well as the panes: both draw the selection tray, and both
                run move and delete through these commands. */}
              <ItemCommandsProvider
                tree={tree}
                onDeleteItem={(item) => {
                  void requestDelete(item);
                }}
                onDeleteItems={requestDeleteMany}
              >
                <CapabilitiesProvider value={capabilities}>
                  {zen ? null : (
                    <ShellSidebar
                      key={workspaceId}
                      narrow={narrow}
                      phone={phone}
                      renderNavigation={showRail || phone ? renderNavigation : undefined}
                      sidebar={sidebar}
                      tree={tree}
                      selectedId={selectedId}
                      openItem={{
                        openPreview: selectFromTree,
                        openPinned,
                        openBeside,
                        canOpenBeside,
                        besideRefusal,
                      }}
                      onDeleteItem={(item) => {
                        void requestDelete(item);
                      }}
                      onAdd={openBottomCapture}
                      treeRegionRef={treeRegionRef}
                      onDismiss={dismissExplorer}
                      searchRef={explorerSearchRef}
                    />
                  )}

                  {/* The shell owns the main landmark so every screen has exactly one, and a screen that
                renders panels side by side does not have to nest them inside another.

                `inert` while the drawer is open: the native (React 19) way of making this region
                genuinely unreachable to pointer and assistive technology without a hand-rolled focus
                trap standing in for it - see `sidebar-drawer.tsx`'s own comment on why that trade was
                made. Scoped to the drawer being open rather than to `narrow` alone, since a narrow
                window with the drawer closed has nothing covering this region at all. Never while a
                route dialog is open: it renders in here, and the modal makes the rest inert itself.

                `isolate` unconditionally, not only while the drawer is open: it creates a stacking
                context for everything a pane renders, so nothing in here - `sheet-grid.tsx`'s own
                `z-20`/`z-30`/`z-40` layers, or its drag overlay - can ever resolve into the *root*
                stacking context and paint over the header's own popovers. This is a different fix
                from the drawer's: the drawer sits *beside* `<main>`, not inside it, so `isolate` here
                does nothing for the drawer's own stacking - that was corrected separately, by giving
                the drawer numbers low enough to lose to the header outright (see the skip link's
                comment above for the full ladder). `isolation: isolate` does not change the containing
                block for `position: fixed`, so a fixed drag overlay still covers the viewport
                geometrically - this only stops it from painting above chrome that lives outside
                `<main>`. */}
                  {/* The status bar sits under the content column only, not under the Explorer. */}
                  <div className={`flex min-w-0 flex-1 flex-col ${paneClip}`}>
                    <main
                      ref={mainRef}
                      id="main"
                      tabIndex={-1}
                      inert={narrow && sidebar.visible && !zen && !routeDialogOpen}
                      className={`group-has-[[data-tour=content]]/workspace:inset-ring-4 group-has-[[data-tour=content]]/workspace:inset-ring-accent isolate flex flex-1 ${paneClip}`}
                    >
                      <ItemDialogProvider tree={tree}>
                        <ZenPresentationContext value={presentation}>
                          <SettingsNavigationContext.Provider
                            value={{
                              close: closeSettings,
                              openPreferences: (section) => {
                                closeSettings?.();
                                zenLayout.open(section);
                              },
                            }}
                          >
                            <Outlet
                              context={
                                {
                                  tree,
                                  selectedId,
                                  openExplorer: () => {
                                    if (!sidebar.visible) sidebar.toggle();
                                    requestAnimationFrame(() => {
                                      if (narrow) sidebarToggleRef.current?.focus();
                                      else explorerSearchRef.current?.focus();
                                    });
                                  },
                                  openStructured: () => {
                                    setStructuredOpen({ source: 'picker' });
                                  },
                                  openImport: () => {
                                    setWorkspaceImportOpen(true);
                                  },
                                } satisfies ShellContext
                              }
                            />
                            {/* Route dialogs share the workspace providers with the outlet. */}
                            <RouteDialog tree={tree} statusHost={setRouteStatusHost} />
                          </SettingsNavigationContext.Provider>
                        </ZenPresentationContext>
                      </ItemDialogProvider>
                    </main>
                    {statusBarShown ? <StatusBar tree={tree} itemId={selectedId} /> : null}
                  </div>
                  {panelOpen ? (
                    <WorkspaceChatPanel
                      panel={chatPanel}
                      statusHost={setChatStatusHost}
                      tree={tree}
                      workspaceId={workspaceId}
                      narrow={narrow}
                    />
                  ) : null}
                </CapabilitiesProvider>
              </ItemCommandsProvider>
            </div>
          )}
        </div>
      </div>

      {/* The region `bottomChromeRef` measures for `--mobile-nav-height`: the PWA banner sits
          above the nav in normal block flow, so a single ref around both is what lets the
          launcher clear whichever of them is actually showing above it. */}
      <div ref={bottomChromeRef} inert={drawerOpen}>
        {/* In this region, not over content: it takes its own row, so the pet launcher, which
            clears this region's measured height, clears the player too. Hidden while the software
            keyboard is up, when the room is better spent on the text being typed. */}
        {keyboardVisible || zen ? null : <MiniPlayer onOpen={openPinned} />}
        {zen ? null : <PwaControls />}
        {navRendered && phone ? (
          <PhoneNavbar
            hidden={phoneNavHidden}
            explorerOpen={sidebar.visible}
            onCloseExplorer={closeWorkspaceDrawer}
            menu={
              <NavRail
                phoneMenu={{
                  unreadNotifications: notificationsInbox.unread,
                  onOpenInbox: openBottomInbox,
                }}
                hiddenDestinations={zenLayout.hiddenDestinations}
                onImport={openWorkspaceImport}
                onNavigate={focusWorkspaceContent}
              />
            }
            creating={tree.isCreating}
            tabCount={phoneTabs.length}
            onSearch={openBottomSearch}
            onCreate={openBottomCapture}
            onTabs={() => {
              closeWorkspaceDrawer();
              setTabsOpen(true);
            }}
          />
        ) : navRendered ? (
          <MobileNavigation
            workspaceId={workspaceId}
            treeOpen={sidebar.visible}
            creating={tree.isCreating}
            unreadNotifications={notificationsInbox.unread}
            pet={
              petEntry && {
                label: `AI · ${petEntry.label}`,
                attention: petEntry.attention && petAttentionText(petEntry.attention),
              }
            }
            onTree={sidebar.toggle}
            onSearch={openBottomSearch}
            onCreate={openBottomCapture}
            onOpenInbox={openBottomInbox}
            onDestination={focusWorkspaceContent}
          />
        ) : null}
      </div>

      {/* Chats has its own pet entry. Keep background work running, with just one runtime for the open pet. */}
      {petInChats || panelWithPet ? null : (
        <PetJobCompanion
          targetItem={selectedItem ?? undefined}
          dock={
            (chatPage || panelOpen) && layout === 'desktop'
              ? null
              : layout === 'desktop'
                ? undefined
                : companionDock === null || keyboardVisible
                  ? null
                  : (launcher) => createPortal(launcher, companionDock)
          }
        />
      )}

      {phone && tabsOpen ? (
        <TabSwitcher
          tabs={phoneTabs}
          activeId={selectedId}
          tree={tree}
          onNew={() => {
            setNewTabOpen(true);
          }}
          onClose={() => {
            setTabsOpen(false);
          }}
        />
      ) : null}

      <NoteCapture
        key={`capture:${workspaceId}`}
        open={captureOpen}
        tree={tree}
        onClose={() => {
          setCaptureOpen(false);
        }}
        onCreated={(id, title, parentId) => {
          openPreview(id);
          const parent = parentId === null ? null : tree.find(parentId);
          undo.push(
            `Created "${title}"${parent === null ? '' : ` in "${parent.title || 'Untitled'}"`}`,
            () => undoTreeChange(tree.remove(id)),
          );
        }}
        onOpenStructured={(title, parentId, recipe) => {
          setCaptureOpen(false);
          if (recipe) startStructured(parentId, recipe, { source: 'picker', title });
          else setStructuredOpen({ source: 'picker', title, parentId });
        }}
      />

      <input
        ref={uploadInput}
        type="file"
        multiple
        hidden
        aria-label="Upload files"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length === 0 || uploading.current) return;
          const parentId = uploadParent.current;
          uploading.current = true;
          void uploadWorkspaceEntries(client, workspaceId, files, parentId)
            .then(
              ({ uploaded, failed, error }) => {
                const message =
                  failed > 0
                    ? `${String(uploaded)} uploaded, ${String(failed)} failed: ${uploadErrorText(error)}`
                    : uploaded === 1
                      ? 'File uploaded.'
                      : `${String(uploaded)} files uploaded.`;
                notify(message);
              },
              (error: unknown) => {
                notify(uploadErrorText(error));
              },
            )
            .finally(() => {
              uploading.current = false;
              void tree.reload();
            });
        }}
      />
      {structuredOpen ? (
        <NewItemDialog
          initialTitle={structuredOpen.title ?? ''}
          insideByDefault={structuredOpen.parentId != null}
          childDestination={structuredDestination}
          onClose={() => {
            setStructuredOpen(null);
          }}
          onStartStructured={startStructured}
          onChat={(parentId) => {
            setChatDestination({ parentId, title: structuredOpen.title ?? '' });
          }}
          onGroupChat={() => {
            void navigate(`/w/${workspaceId}/pet/group/new`);
          }}
          onUpload={(parentId) => {
            if (uploading.current) {
              notify('An upload is already in progress.');
              return;
            }
            uploadParent.current = parentId;
            uploadInput.current?.click();
          }}
          onRequest={(parentId, prompt) => {
            void navigate(`/w/${workspaceId}/pet`, {
              state: {
                structuredRequest: {
                  id: crypto.randomUUID(),
                  parentId,
                  prompt,
                  ...(structuredOpen.title ? { initialTitle: structuredOpen.title } : {}),
                },
              },
            });
          }}
          onSearchItems={searchLinkTargets}
          onCreateLink={(parentId, targetItemId, title) => {
            void client
              .execute(items.createLink(workspaceId, { targetItemId, parentId, title }))
              .then(
                (link) => {
                  notify(`Linked "${link.title}".`);
                },
                () => {
                  notify('Could not create the link. Check that you can read what it points at.');
                },
              );
          }}
          onCreate={(parentId, title, type) => {
            void tree.create(parentId, title, type).then(({ id, refusal }) => {
              if (id === null) {
                notify(refusal ?? 'The item could not be created.');
                return;
              }
              openInNewTab(id);
              undo.push(`Created "${title}"`, () => undoTreeChange(tree.remove(id)));
            });
          }}
        />
      ) : null}
      {chatDestination ? (
        <NewChatNote
          sourceWorkspaceIds={[workspaceId]}
          initialParentId={chatDestination.parentId}
          initialTitle={chatDestination.title}
          onClose={() => {
            setChatDestination(null);
          }}
        />
      ) : null}

      {workspaceImportOpen ? (
        <Suspense fallback={null}>
          <ImportDialog
            open
            parentId={null}
            getAccessToken={getAccessToken}
            onClose={() => {
              setWorkspaceImportOpen(false);
            }}
            onImported={(rootItemId) => {
              // Reveal the imported vault without opening it over the report the person is still
              // reading. This is the same promise as a contextual import inside an open note.
              void tree.reveal(rootItemId);
            }}
          />
        </Suspense>
      ) : null}

      <CommandPalette
        key={workspaceId}
        preserveQuery={narrow}
        open={searchOpen}
        commands={builtInCommands({
          // Built here rather than inside the palette, because the shell is what holds each of
          // these. A palette that reached for them itself would be a second owner of the sidebar's
          // state and a second caller of the tree's create.
          createItem: createUntitledNote,
          toggleSidebar: sidebar.toggle,

          // Null when nothing is open, so the command is left out of the list rather than offered
          // and inert. See commands.ts for why that distinction is worth a nullable.
          toggleBookmark:
            selectedId === null
              ? null
              : () => {
                  void toggleBookmark(selectedId);
                },
          openItemIsKept: selectedIsKept,
          openToday: workspace.canUseDailyNotes
            ? () => {
                void navigate(`/w/${workspaceId}/daily`);
              }
            : null,
          captureToToday: workspace.canUseDailyNotes
            ? () => {
                setDailyCaptureOpen(true);
              }
            : null,
          openShortcuts: () => {
            setShortcutsOpen(true);
          },
          toggleZen: toggleZenMode,
        })}
        onSelectItem={openPreview}
        onClose={() => {
          setSearchOpen(false);
        }}
      />

      <CommandPalette
        key={`new-tab:${workspaceId}`}
        open={newTabOpen}
        commands={[
          {
            id: 'new-structured-item',
            label: 'New list, board or tracker',
            icon: LayoutGrid,
            keywords: ['view', 'structured', 'board', 'create'],
            run: () => {
              setTabsOpen(false);
              setStructuredOpen({ source: 'tab' });
            },
          },
        ]}
        onSelectItem={openInNewTab}
        onCreateNote={createNoteInNewTab}
        onClose={() => {
          setNewTabOpen(false);
        }}
      />

      <DailyCaptureDialog
        open={dailyCaptureOpen}
        workspaceId={workspaceId}
        onClose={() => {
          setDailyCaptureOpen(false);
        }}
        onOpenItem={openPinned}
      />

      <NotificationInboxPanel
        workspaceId={workspace.pendingInvitationId === null ? workspaceId : undefined}
        open={inboxOpen}
        statusHost={setInboxStatusHost}
        onClose={() => {
          setInboxOpen(false);
        }}
        inbox={notificationsInbox}
        onOpenItem={openNoticeItem}
        onOpenDirectConversation={openChat}
        onOpenPetDecision={(href) => {
          void navigate(href);
        }}
        onOpenWorkspace={(id) => {
          // An invitation that arrived after sign-in is not in the loaded list yet.
          reloadWorkspaces();
          void navigate(`/w/${id}`);
        }}
      />

      {/* The header switches on rotation and hides behind the keyboard. Keep the draft mounted. */}
      <ZenLayoutPreview preview={zenLayout} narrow={narrow} showPet={petEntry !== null} />
      <KeyboardShortcutsDialog
        open={shortcutsOpen}
        onClose={() => {
          setShortcutsOpen(false);
        }}
      />

      {/* Above the bottom nav (measured by the shell; unset when there is none), never over it.
          The frame lets taps through to the page; only the line itself takes them. */}
      <div
        id="nix-status-line"
        className="pointer-events-none fixed inset-x-0 bottom-[max(var(--mobile-nav-height,0%),var(--mobile-note-toolbar-clearance,0%),var(--desktop-note-toolbar-clearance,0%))] z-[25] flex justify-center p-3 *:pointer-events-auto"
      >
        <StatusLine portalTarget={inboxStatusHost ?? routeStatusHost ?? chatStatusHost} />
      </div>
    </div>
  );
}
