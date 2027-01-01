import { supportsReview } from '@nix/api-client';
import { VisitBanner } from '../../collaboration/visit-banner';
import { voiceControl } from '@nix/web-foundation/lib/voice-control';
import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import { useVisibleBacklinks } from '../../links/use-backlinks';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { createItemOpening, ItemOpeningContext } from '@nix/web-platform/api/item-opening';
import { Button, Dialog, Icon, Menu, Text, type MenuAction, type MenuEntry } from '@nix/ui';
import { useBookmarksStore, useIsKept } from '@nix/web-collections/items/use-bookmarks';
import {
  MoreHorizontal,
  Settings2,
  Maximize2,
  MessageCircle,
  MessageSquare,
  PanelTop,
  Plus,
  Sparkles,
  Star,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '@nix/web-platform/auth/auth-provider';
import { BookmarkButton } from '../../bookmarks/bookmark-button';
import { DailyNoteBar } from '../../daily-notes/daily-note-bar';
import { parseDailyNoteDate } from '../../daily-notes/daily-note';
import { NoteEditor, type NoteBody } from '@nix/web-editor/editor/note-editor';
import { readComments } from '@nix/web-editor/editor/comment-anchors';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { paneClip, paneScroller } from '@nix/web-foundation/layout/regions';
import { useBackDismiss } from '@nix/web-foundation/layout/use-back-dismiss';
import {
  useLayoutKind,
  useNarrowViewport,
  useOverlayDetails,
} from '@nix/web-foundation/layout/viewport';
import { useForgetLockedBody } from '../../locks/use-forget-locked-body';
import { useItemLock } from '../../locks/use-item-lock';
import { recordRecentItem } from '@nix/web-foundation/lib/recent-items';
import { toggleZenMode, useZenActive } from '@nix/web-foundation/lib/zen-mode';
import { useReportDisplayedView } from '@nix/web-platform/panes/displayed-view';
import { usePaneIndex } from '@nix/web-platform/panes/pane-context';
import {
  OPEN_SITE_PANE_EVENT,
  TOGGLE_ITEM_PANEL_EVENT,
  takeSitePaneRequest,
} from '../../panel/panel-state';
import { isConfigurationPane, type Pane } from '../../panel/item-panel';
import { useItemProperties } from '@nix/web-collections/properties/use-item-properties';
import { useCanPublishSites } from '@nix/web-settings/settings/publishing/publishing-preference';
import type { ShellContext } from '../../shell/shell-context';

import { focusSitePaneHeading } from '@nix/web-sites/sites/site-pane';
import { useItemHasSite } from '@nix/web-sites/sites/use-item-site';
import { DOCUMENT_VIEW } from '@nix/web-collections/core/container-model';
import { ContainerViewTools, ViewToolSlot } from '@nix/web-views/core/container-view';
import { useContainer } from '@nix/web-collections/core/use-container';
import { useViewState } from '@nix/web-collections/core/view-state';
import { useDemoPresentation } from '../../demo/demo-context';
import { DemoProjectToggle, DemoWalkthrough } from '../../demo/demo-walkthrough';
import { SimpleViewContext } from '@nix/web-views/core/simple-view';
import { ViewSwitcher } from '@nix/web-views/core/view-switcher';
import { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { workspaceRootPath } from '@nix/web-foundation/lib/item-link';
import { itemActionEntries } from './item-actions';
import { resolveActiveView } from './active-view';
import { ItemBody } from './item-body';
import { ItemDialogs, type ItemDialogName } from './item-dialogs';
import { ItemHeader } from './item-header';
import { ItemPanels } from './item-panels';
import { useTitleAi, type TitleAiSource } from './title-ai';
import { titleMaterial } from './title-suggestions';
import { useTitleOnLeave } from './use-title-on-leave';
import { InlineCommentCard } from '../../panel/inline-comment-card';
import { EnableDiscussionTool, CommentsPane } from '../../panel/comments-pane';
import type { ItemProperties } from '@nix/web-collections/properties/use-item-properties';
import { bodyNoun, clockTime } from './lock-copy';
import { useItemViewActions } from './use-item-view-actions';
import { ItemViewSuggestions } from './item-view-suggestions';
import { ViewTypePicker } from '@nix/web-views/core/view-type-picker';
import { NoteChatDrawer } from '../pet-page';
import { dismissPetJobRoute, readPetJobRoute } from './pet-job-routing';

const DIALOG_ACTIONS = new Set(['move', 'export', 'import', 'lock']);
const COMMENTS_VIEW = '$comments';
const CONTEXT_VIEW = '$context';

interface OpenItemProps {
  readonly tree: ShellContext['tree'];
  readonly itemId: string;
  readonly title: string;

  /** The item's `type`: how its own body is drawn. Never gates what it may contain. */
  readonly bodyKind: string;
  readonly defaultToComments?: boolean;
  readonly contextView?:
    | {
        readonly label: string;
        readonly render: (details: ItemProperties) => ReactNode;
      }
    | undefined;
  readonly onOpen: (itemId: string) => void;

  /** Opens an item in another pane, for views set to open beside. */
  readonly onOpenBeside?: ((itemId: string) => void) | undefined;

  /** Opens an item as a pinned tab, for views set to open in a new tab. */
  readonly onOpenPinned?: ((itemId: string) => void) | undefined;

  /** Closes this pane, or absent when it is the only one and there is nothing to close to. */
  readonly onClose: (() => void) | undefined;

  /** Editing the title is a commitment to this document - it gets pinned, the way a double-click
   * from the tree does. */
  readonly onCommit: () => void;
  readonly onNavigateAway?: () => void;
}

export function OpenItem(props: OpenItemProps): ReactNode {
  const client = useApiClient();
  const { itemId } = props;
  const opening = useMemo(() => createItemOpening(client, itemId), [client, itemId]);
  return (
    <ItemOpeningContext value={opening}>
      <OpenItemContents {...props} />
    </ItemOpeningContext>
  );
}

function OpenItemContents({
  tree,
  itemId,
  title,
  bodyKind,
  defaultToComments = false,
  contextView,
  onOpen,
  onOpenBeside,
  onOpenPinned,
  onClose,
  onCommit,
  onNavigateAway,
}: OpenItemProps): ReactNode {
  const visibility = useHiddenItems();
  const navigate = useNavigate();
  const kept = useIsKept(itemId);
  const toggleBookmark = useBookmarksStore((state) => state.toggle);
  const narrow = useNarrowViewport();
  const phone = useLayoutKind() === 'phone';
  // Zen draws the item and its sync state alone. Everything it removes below is not rendered
  // rather than hidden, and every removal is a sibling of the body in a fixed position, never a
  // wrapper around it: `null` keeps the slot, so the editor is neither remounted nor re-keyed.
  const zen = useZenActive();
  // Creation shares the tree cache with navigation. Loading children does not expand the
  // sidebar; only an explicit expansion there changes which descendants are visible.
  const createChild = useCallback(
    async (
      title: string,
      properties?: Record<string, unknown>,
      onCreated?: (createdId: string) => void,
      onRefused?: (fields: Readonly<Record<string, readonly string[]>>) => void,
    ): Promise<string | null> => {
      const { id, refusal, fields } = await tree.create(itemId, title, 'note', properties);
      if (id !== null && refusal === null) onCreated?.(id);
      if (refusal !== null && fields !== undefined) onRefused?.(fields);
      return refusal;
    },
    [itemId, tree],
  );

  const container = useContainer(itemId, createChild);
  const workspace = useOptionalWorkspace();
  const chats = useChatActions();
  const {
    hidden,
    entries: viewActions,
    add: addSuggestedView,
  } = useItemViewActions(itemId, workspace?.workspaceId);
  const viewState = useViewState();
  const { viewId, selectView } = viewState;
  const details = useItemProperties(itemId);
  // Off until the note's settings switch comments on; Core refuses new ones and the threads stay hidden.
  const commentsOn = details.item?.settings?.comments === true;
  // A board card opens on its conversation even while comments are off; the tab then offers to turn them on.
  const boardComments = bodyKind === 'note' && defaultToComments;
  const previewTab = contextView
    ? { id: CONTEXT_VIEW, label: contextView.label, icon: PanelTop }
    : boardComments
      ? { id: COMMENTS_VIEW, label: 'Comments', icon: MessageSquare }
      : undefined;
  const storedViews = container.views;
  const storedDefault = storedViews?.default ?? DOCUMENT_VIEW;
  const previewDefault = storedDefault === DOCUMENT_VIEW ? previewTab?.id : undefined;
  const sheetSelected = tree.find(itemId)?.defaultViewKind === 'sheet';
  const loadingPreviewView =
    (previewTab !== undefined || sheetSelected) &&
    viewId === null &&
    container.status === 'loading';
  const { setDefaultViewKind } = tree;
  const defaultViewKind = storedViews?.views.find((view) => view.id === storedViews.default)?.kind;
  const viewsLoaded = storedViews !== null;
  useEffect(() => {
    if (viewsLoaded) setDefaultViewKind(itemId, defaultViewKind ?? null);
  }, [defaultViewKind, itemId, setDefaultViewKind, viewsLoaded]);
  const documentTabHidden =
    hidden.has(DOCUMENT_VIEW) ||
    (storedViews?.hideDocument === true &&
      storedViews.views.some((view) => !storedViews.unrenderable.includes(view.id)));
  const visibleViews = (storedViews?.views ?? []).filter((view) => !hidden.has(view.id));
  function fallbackView(excluding?: string): string {
    if (!documentTabHidden && excluding !== DOCUMENT_VIEW) return DOCUMENT_VIEW;
    return (
      visibleViews.find(
        (view) => view.id !== excluding && !storedViews?.unrenderable.includes(view.id),
      )?.id ??
      previewTab?.id ??
      DOCUMENT_VIEW
    );
  }
  const requested =
    viewId ??
    previewDefault ??
    (hidden.has(storedDefault) ? (previewTab?.id ?? fallbackView()) : null);
  const showingComments = !loadingPreviewView && bodyKind === 'note' && requested === COMMENTS_VIEW;
  const commentsTab = boardComments || showingComments;
  const compactDetails = useOverlayDetails();
  const overlayDetails = compactDetails || onClose !== undefined || onNavigateAway !== undefined;
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelPane, setPanelPane] = useState<Pane>('details');
  const [settingsViewId, setSettingsViewId] = useState<string>();
  const [commentThreadId, setCommentThreadId] = useState<string | null>(null);

  // The dialog is mounted only while it is open, so an export that was never started costs nothing
  // and a closed one keeps no half-chosen format from last time.
  const [dialog, setDialog] = useState<ItemDialogName | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [noteChatOpen, setNoteChatOpen] = useState(false);
  const aiConfigured = useAiConfigured();
  const paneIndex = usePaneIndex();
  const [search, setSearch] = useSearchParams();
  const primary = paneIndex === 0 && onNavigateAway === undefined;
  const petJob = primary ? readPetJobRoute(search, itemId) : null;
  const closeNoteChat = (): void => {
    setNoteChatOpen(false);
    if (petJob !== null) setSearch(dismissPetJobRoute, { replace: true });
  };
  const [leadingHeading, setLeadingHeading] = useState<string | null>(null);
  const [body, setBody] = useState<NoteBody | null>(null);
  const [viewToolSlot, setViewToolSlot] = useState<HTMLElement | null>(null);
  const { getAccessToken } = useAuth();

  // Whether the body and views may be drawn. Core refuses a locked body, and the children every
  // view draws from, to a session that has not unlocked them - including when the lock is an
  // ancestor's. This is what lets the page say so, and close both when the unlock runs out, instead
  // of drawing an editor that cannot connect or a view over nothing.
  const lock = useItemLock(itemId);
  useVisibleBacklinks(
    itemId,
    lock.open ? 'open' : lock.status === 'loading' ? 'loading' : 'closed',
  );
  const petDialogOpen = lock.open && (noteChatOpen || petJob !== null);
  useBackDismiss(narrow && noteChatOpen && petJob === null, closeNoteChat);
  useForgetLockedBody(itemId, lock);
  const lockNoun = bodyNoun(bodyKind);
  const lockButtonRef = useRef<HTMLButtonElement>(null);

  // A dialog opened on an open body goes when the body closes - a relock or an expiry - rather
  // than reappearing, with its fields reset, the next time the body opens.
  if (!lock.open && lock.status !== 'loading') {
    if (dialog === 'lock') setDialog(null);
    if (noteChatOpen) setNoteChatOpen(false);
  }

  // The prompt unmounts when the right password is given; focus goes to the lock control that now
  // stands for the open body, rather than to nothing.
  const { unlock } = lock;
  const { reload: reloadContainer } = container;
  const unlockAndFocus = useCallback(
    async (password: string): Promise<string | null> => {
      const refused = await unlock(password);
      if (refused === null) {
        // The children were withheld while the lock was closed; read them now it is open.
        void reloadContainer();
        details.retry();
        requestAnimationFrame(() => {
          lockButtonRef.current?.focus();
        });
      }
      return refused;
    },
    [reloadContainer, unlock, details],
  );

  // A lock inherited from an ancestor is opened with that ancestor's password, so the prompt names
  // it. Null when the lock is this item's own.
  const lockHolderTitle =
    lock.lockItemId !== null && lock.lockItemId !== itemId
      ? (tree.find(lock.lockItemId)?.title ?? '')
      : null;

  const togglePanel = useCallback((): void => {
    setSettingsViewId(undefined);
    setHistoryOpen(false);
    setPanelOpen((current) => !current);
    setPanelPane((pane) => (isConfigurationPane(pane) ? pane : 'details'));
  }, []);

  // The phone top row's details button; phones show one pane, so only the first answers.
  useEffect(() => {
    if (paneIndex !== 0) return;
    window.addEventListener(TOGGLE_ITEM_PANEL_EVENT, togglePanel);
    return () => {
      window.removeEventListener(TOGGLE_ITEM_PANEL_EVENT, togglePanel);
    };
  }, [paneIndex, togglePanel]);

  const openSitePane = useCallback((): void => {
    setHistoryOpen(false);
    setPanelPane('site');
    setPanelOpen(true);
    focusSitePaneHeading();
  }, []);

  // The sidebar's "Publish as a site" names an item, then opens it: this page answers once it is
  // the one named, whether it was already open or has just mounted.
  useEffect(() => {
    const answer = (): void => {
      if (takeSitePaneRequest(itemId)) openSitePane();
    };
    answer();
    window.addEventListener(OPEN_SITE_PANE_EVENT, answer);
    return () => {
      window.removeEventListener(OPEN_SITE_PANE_EVENT, answer);
    };
  }, [itemId, openSitePane]);
  useEffect(() => {
    if (!primary || !lock.open || search.get('item') !== itemId || !supportsReview(bodyKind))
      return;
    const thread = bodyKind === 'note' ? search.get('thread') : null;
    if (!thread && search.get('review') !== 'open') return;
    const frame = requestAnimationFrame(() => {
      setHistoryOpen(false);
      setCommentThreadId(thread);
      setPanelPane(thread ? 'comments' : 'review');
      setPanelOpen(true);
      const next = new URLSearchParams(search);
      next.delete('thread');
      next.delete('review');
      setSearch(next, { replace: true });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [primary, lock.open, search, itemId, bodyKind, setSearch]);

  function openCommentsPane(): void {
    setHistoryOpen(false);
    setCommentThreadId(null);
    setPanelPane('comments');
    setPanelOpen(!panelOpen || panelPane !== 'comments');
  }
  function openDetailsPane(): void {
    setSettingsViewId(undefined);
    setHistoryOpen(false);
    if (!panelOpen || !isConfigurationPane(panelPane)) {
      setPanelPane('details');
      setPanelOpen(true);
    } else setPanelOpen(!panelOpen);
  }
  const canOpenComments = lock.open && bodyKind === 'note' && !commentsTab && commentsOn;
  const sitesEnabled = useCanPublishSites();
  const hasSite = useItemHasSite(itemId, sitesEnabled);

  const contextTab =
    lock.open && previewTab
      ? previewTab
      : commentsTab
        ? { id: COMMENTS_VIEW, label: 'Comments', icon: MessageSquare }
        : undefined;
  const showingContext =
    !loadingPreviewView &&
    contextView !== undefined &&
    lock.open &&
    !zen &&
    requested === CONTEXT_VIEW;
  const contextualView = showingContext ? contextView.render(details) : undefined;

  // The marker the server puts on every daily note; the title is configurable and says nothing.
  const dailyMarker = details.item?.properties.$daily;
  const dailyDate = typeof dailyMarker === 'string' ? parseDailyNoteDate(dailyMarker) : null;

  const { views, unrenderable, active, activeId, showChildren, showingDocument } = useMemo(
    () => resolveActiveView(container.views, requested),
    [container.views, requested],
  );
  // Only the open primary pane belongs in Homebase. A saved view's id can differ from its kind.
  // Do not remember an unrecognized URL parameter or a local filter, search or dialog.
  const recentWorkspace = primary ? workspace?.workspaceId : undefined;
  const recentViewId = showingDocument && viewId === DOCUMENT_VIEW ? DOCUMENT_VIEW : active?.id;
  const recentViewKind = active?.kind;
  useEffect(() => {
    if (recentWorkspace)
      recordRecentItem(recentWorkspace, itemId, title, recentViewId, recentViewKind);
  }, [recentWorkspace, itemId, title, recentViewId, recentViewKind]);

  const selectedViewId = loadingPreviewView
    ? null
    : showingContext || showingComments
      ? requested
      : showingDocument
        ? DOCUMENT_VIEW
        : showChildren
          ? ''
          : activeId;
  useReportDisplayedView(
    onNavigateAway === undefined ? workspace?.workspaceId : undefined,
    itemId,
    paneIndex,
    lock.open &&
      container.status === 'ready' &&
      active?.id === selectedViewId &&
      !hidden.has(active.id) &&
      !unrenderable.includes(active.id)
      ? active.id
      : null,
  );
  // A message's body is its thread, shown as a chat; an artifact's body is the program it draws.
  const documentName =
    bodyKind === 'message' || bodyKind === 'chat'
      ? 'Chat'
      : bodyKind === 'artifact'
        ? 'Artifact'
        : 'Document';
  const demo = useDemoPresentation(
    primary && !zen && lock.open ? itemId : null,
    visibleViews,
    unrenderable,
    selectedViewId,
    documentTabHidden,
    viewState,
  );
  const tour = demo?.tour ?? null;
  const compactProject = demo?.simple === true;
  const canManageViews = lock.open && workspace !== null && container.status === 'ready';
  const hiddenViews = [
    ...(documentTabHidden && (hidden.has(DOCUMENT_VIEW) || canManageViews)
      ? [{ id: DOCUMENT_VIEW, name: documentName }]
      : []),
    ...views.filter((view) => hidden.has(view.id)),
  ];

  // On a phone, a note's writing dock carries Details and the item actions itself (see
  // `MobileNoteToolbar`), so the section row under the title is only drawn for the bodies that have
  // no dock: canvases, sheets, files, and any view of the item's children.
  // On a phone the item's own controls - Details and the item actions - sit in exactly one bar that
  // is already on screen, rather than in a row of their own under the title. In order: the views
  // strip, when the item has views (it also carries Document, so it is the one place for all three);
  // otherwise the writing dock of a note, or the bar a canvas, sheet or file draws for itself. Only
  // a body that cannot be shown - locked, or failed to load - falls back to the row.
  const viewsHostControls = phone && (contextTab !== undefined || views.length > 0);
  const editorKind = bodyKind === 'canvas' || bodyKind === 'spreadsheet' || bodyKind === 'file';
  const noteDocked =
    phone &&
    !viewsHostControls &&
    // Still loading counts: most notes open, and drawing the row only to remove it once the lock
    // answers would make it flicker. A note that turns out locked has no dock, so it gets the row.
    (lock.open || lock.status === 'loading') &&
    showingDocument &&
    !editorKind;
  const editorHostsControls =
    phone && !viewsHostControls && lock.open && showingDocument && editorKind;
  const sectionRowShown = phone && !viewsHostControls && !noteDocked && !editorHostsControls;

  // Already in a chat with the companion: a second way to ask it is noise.
  const inChat = views.find((view) => view.id === selectedViewId)?.kind === 'chat';
  const askPet =
    aiConfigured && !inChat && lock.open && workspace !== null && !zen ? (
      <Button
        variant="ghost"
        className="shrink-0"
        aria-haspopup="dialog"
        aria-expanded={petDialogOpen}
        onClick={() => {
          setNoteChatOpen(true);
        }}
      >
        <Icon icon={MessageCircle} size="sm" />
        Ask companion
      </Button>
    ) : null;

  const mobileItemControls = (
    <>
      {askPet}
      <Button
        variant="ghost"
        ref={voiceControl('Item details')}
        aria-label="Item details"
        aria-expanded={panelOpen}
        onClick={togglePanel}
      >
        Details
      </Button>
      <Button
        variant="icon"
        ref={voiceControl('Item actions')}
        aria-label="Item actions"
        onClick={() => {
          setActionsOpen(true);
        }}
      >
        <Icon icon={MoreHorizontal} size="sm" />
      </Button>
    </>
  );

  const actionEntries = itemActionEntries({
    itemId,
    chats,
    title,
    lockNoun,
    lock,
    workspace,
    visibility,
    navigate,
    onNavigateAway,
    onClose,
    sitesEnabled,
    hasSite,
    openReview:
      workspace && lock.open && supportsReview(bodyKind)
        ? () => {
            setHistoryOpen(false);
            setPanelPane('review');
            setPanelOpen(true);
          }
        : undefined,
    openSitePane,
    openDocument:
      lock.open && documentTabHidden && selectedViewId !== DOCUMENT_VIEW
        ? () => {
            selectView(DOCUMENT_VIEW);
          }
        : undefined,
    historyOpen,
    setHistoryOpen: (open) => {
      if (open) setPanelOpen(false);
      setHistoryOpen(open);
    },
    openDialog: setDialog,
  });

  const zenAvailable = lock.open;
  const bookmarkEntry: MenuAction = {
    kind: 'action',
    label: kept ? 'Remove bookmark' : 'Bookmark',
    icon: Star,
    onSelect: () => {
      void toggleBookmark(itemId);
    },
  };
  const commentEntry: MenuEntry = {
    kind: 'action',
    label: 'Comments',
    buttonRef: voiceControl('Comments'),
    icon: MessageSquare,
    onSelect: openCommentsPane,
  };
  const contextItems: MenuEntry[] = [
    ...(onNavigateAway === undefined ? [] : [bookmarkEntry]),
    ...(onNavigateAway !== undefined && canOpenComments ? [commentEntry] : []),
    ...actionEntries.filter((entry) => !DIALOG_ACTIONS.has(entry.key ?? '')),
  ];
  const menuItems: MenuEntry[] = [
    ...contextItems,
    ...(contextItems.length > 0 ? [{ kind: 'separator' as const }] : []),
    ...actionEntries.filter((entry) => DIALOG_ACTIONS.has(entry.key ?? '')),
    ...(zenAvailable
      ? [
          { kind: 'separator' as const },
          {
            kind: 'action' as const,
            label: 'Enter Zen mode',
            buttonRef: voiceControl('Enter Zen mode'),
            icon: Maximize2,
            onSelect: toggleZenMode,
          },
        ]
      : []),
  ];
  const desktopControls = (
    <div className="flex shrink-0 items-center gap-1">
      {askPet}
      <Button
        variant="icon"
        ref={voiceControl('Item settings')}
        aria-label="Item settings"
        title="Item settings"
        aria-haspopup="dialog"
        aria-expanded={panelOpen && isConfigurationPane(panelPane)}
        onClick={openDetailsPane}
      >
        <Icon icon={Settings2} size="sm" />
      </Button>
      <Menu label="Item actions" items={menuItems}>
        {(trigger) => (
          <Button
            {...trigger}
            ref={(node) => {
              lockButtonRef.current = node;
              const detach = voiceControl('Item actions', trigger.ref)(node);
              return () => {
                detach?.();
                lockButtonRef.current = null;
              };
            }}
            variant="icon"
            aria-label="Item actions"
            title="Item actions"
          >
            <Icon icon={MoreHorizontal} size="sm" />
          </Button>
        )}
      </Menu>
    </div>
  );

  // Phone actions share the same commands, in the writing dock's existing sheet.
  function itemActions(close: () => void): ReactNode {
    const select = (action: () => void) => () => {
      close();
      action();
    };
    return (
      <div className="grid grid-cols-2 gap-2">
        {onNavigateAway === undefined ? null : (
          <BookmarkButton
            compact
            itemId={itemId}
            title={title}
            onToggle={select(bookmarkEntry.onSelect)}
          />
        )}
        {canOpenComments && (
          <Button
            variant="ghost"
            className="justify-start"
            ref={voiceControl('Comments')}
            onClick={select(openCommentsPane)}
          >
            <Icon icon={MessageSquare} size="sm" />
            Comments
          </Button>
        )}
        {actionEntries.map((entry) => (
          <Button
            key={entry.key}
            ref={entry.buttonRef}
            variant="ghost"
            className="justify-start"
            onClick={select(entry.onSelect)}
          >
            {entry.icon === undefined ? null : <Icon icon={entry.icon} size="sm" />}
            {entry.label}
          </Button>
        ))}
        {zenAvailable ? (
          <Button
            variant="ghost"
            ref={voiceControl('Enter Zen mode')}
            aria-label="Enter Zen mode"
            onClick={select(toggleZenMode)}
          >
            <Icon icon={Maximize2} size="sm" />
            Zen
          </Button>
        ) : null}
        <Button
          variant="ghost"
          aria-expanded={panelOpen}
          ref={voiceControl('Settings')}
          onClick={select(togglePanel)}
        >
          <Icon icon={Settings2} size="sm" />
          Settings
        </Button>
      </div>
    );
  }

  const addView = canManageViews ? (
    <>
      <ViewTypePicker
        trigger={(trigger) => (
          <Button {...trigger} variant="secondary" className="shrink-0 whitespace-nowrap">
            <Icon icon={Plus} size="sm" /> Add view
          </Button>
        )}
        onChoose={(recipe) => {
          onNavigateAway?.();
          void navigate(
            `${workspaceRootPath(workspace.workspaceId)}/items/${itemId}/views/new/${recipe.id}`,
          );
        }}
      />
      {aiConfigured && !inChat ? (
        <Button
          variant="ghost"
          className="shrink-0 whitespace-nowrap"
          aria-haspopup="dialog"
          aria-expanded={suggestionsOpen}
          onClick={() => {
            setSuggestionsOpen(true);
          }}
        >
          <Icon icon={Sparkles} size="sm" />
          <span className="max-sm:sr-only">Ask AI</span>
        </Button>
      ) : null}
    </>
  ) : undefined;

  // The prose editor, for notes and every kind this build has not heard of.
  // Offered only where a rename can land: not a message or chat, not a linked calendar's item, not
  // a locked or read-only body, and never for an item withheld from pets, whose text no model sees.
  // Core still refuses what the page cannot see (no write access).
  const titleAi: TitleAiSource | undefined =
    workspace !== null &&
    lock.open &&
    bodyKind !== 'message' &&
    bodyKind !== 'chat' &&
    details.item?.managedBy == null &&
    details.item?.settings?.withholdFromPets !== true &&
    details.item?.withheldFromPets !== true &&
    body?.editable !== false
      ? {
          workspaceId: workspace.workspaceId,
          canSuggest: body !== null || container.children.length > 0,
          material: () =>
            titleMaterial(body?.text() ?? null, container.children, details.item?.properties),
        }
      : undefined;
  const ai = useTitleAi({ source: titleAi, tree, itemId, title });
  const titleOnLeave = useTitleOnLeave({
    itemId,
    title,
    source: titleAi,
    body,
    children: container.children,
    properties: details.item?.properties,
    rename: tree.rename,
  });

  const proseEditor = (
    <div className="contents" onBlur={titleOnLeave.onBlur}>
      <NoteEditor
        itemId={itemId}
        onLeadingHeadingChange={setLeadingHeading}
        onBody={setBody}
        cacheBody={!lock.locked}
        hideToolbar={zen || tour?.step === 'note'}
        mobileActions={noteDocked && !zen ? itemActions : undefined}
        mobileDetails={noteDocked && !zen ? { open: panelOpen, onToggle: togglePanel } : undefined}
        // From the tree the page already holds: no fetch, only a ranking hint.
        parentId={tree.find(itemId)?.parentId}
        suggestingAllowed={details.item?.settings?.suggesting === true}
        fullWidth={details.item?.settings?.fullWidth === true}
      />
    </div>
  );

  return (
    <>
      <div className="flex min-w-0 shrink-0">
        <ItemHeader
          tree={tree}
          itemId={itemId}
          title={title}
          bodyKind={bodyKind}
          onNavigate={onOpen}
          onCommit={onCommit}
          titleAi={ai}
          reading={showingDocument && !showingComments && !showingContext && !editorKind}
          titleInBody={
            lock.open &&
            showingDocument &&
            !showingComments &&
            !editorKind &&
            !showingContext &&
            leadingHeading !== null &&
            leadingHeading !== '' &&
            leadingHeading === title.trim()
          }
          trailing={
            <>
              {demo && <DemoProjectToggle presentation={demo} />}
              {phone || zen || compactProject ? null : desktopControls}
            </>
          }
        />
      </div>

      {primary && !zen && lock.open && workspace && supportsReview(bodyKind) && !tour ? (
        <VisitBanner
          key={itemId}
          itemId={itemId}
          onOpen={() => {
            setHistoryOpen(false);
            setPanelPane('catchup');
            setPanelOpen(true);
          }}
        />
      ) : null}
      {tour && container.status === 'ready' ? (
        <DemoWalkthrough
          tour={tour}
          tasks={container.children}
          readNote={body?.synced ? () => body.text('outline') : undefined}
          reload={container.reload}
        />
      ) : null}
      {zen ? null : sectionRowShown ? (
        <nav
          aria-label="Item sections"
          className="flex shrink-0 items-center justify-end gap-1 border-b border-divider px-3 pb-2"
        >
          {/* Document only when it is a way back: from a listing of the item's children. With views,
              the views strip carries it; on the body itself it would select what is showing. */}
          {showingDocument || documentTabHidden ? null : (
            <Button
              variant="ghost"
              className="mr-auto"
              onClick={() => {
                selectView(DOCUMENT_VIEW);
              }}
            >
              {documentName}
            </Button>
          )}
          {mobileItemControls}
        </nav>
      ) : null}
      {(views.length > 0 || contextTab !== undefined || addView !== undefined) &&
      !zen &&
      !tour &&
      (!compactProject || demo.note) ? (
        <ViewSwitcher
          views={visibleViews}
          unrenderable={unrenderable}
          activeViewId={selectedViewId}
          context={contextTab}
          addView={compactProject ? undefined : addView}
          viewActions={
            lock.open && !compactProject
              ? (id) =>
                  viewActions({
                    id,
                    view: views.find((view) => view.id === id),
                    stored: storedViews,
                    canHide:
                      boardComments ||
                      visibleViews.some((view) => view.id !== id) ||
                      (id !== DOCUMENT_VIEW && !documentTabHidden),
                    canWrite: canManageViews,
                    editSettings: () => {
                      setHistoryOpen(false);
                      setSettingsViewId(id);
                      setPanelPane('views');
                      setPanelOpen(true);
                    },
                    previewTab,
                    leave: () => {
                      if (id === selectedViewId) selectView(fallbackView(id));
                    },
                    restoreViews: hiddenViews,
                  })
              : undefined
          }
          trailing={viewsHostControls && !compactProject ? mobileItemControls : undefined}
          tools={
            // An empty fragment, not undefined: a defined slot keeps the row's markup (and so the
            // tabs) from being rebuilt every time the document is chosen.
            compactProject || showingDocument || showingComments || showingContext ? (
              <></>
            ) : (
              <>
                <ContainerViewTools
                  container={container}
                  view={showChildren ? null : active}
                  placement="row"
                />
                {/* Where the view below puts its own tool (Clean up titles), beside these. */}
                <span ref={setViewToolSlot} className="contents" />
              </>
            )
          }
          documentLabel={demo?.note ? 'Note' : documentName}
          documentHidden={documentTabHidden}
          defaultViewId={loadingPreviewView ? undefined : (previewDefault ?? storedDefault)}
          onSelect={(chosen) => {
            selectView(chosen);
          }}
        />
      ) : null}
      {suggestionsOpen && lock.open && workspace !== null ? (
        <ItemViewSuggestions
          key={itemId}
          itemId={itemId}
          workspaceId={workspace.workspaceId}
          container={container}
          onApply={async (view) => {
            const saved = await addSuggestedView(view);
            if (saved) await container.reload();
            return saved;
          }}
          onClose={() => {
            setSuggestionsOpen(false);
          }}
          onSaved={(view) => {
            setSuggestionsOpen(false);
            selectView(view.id);
          }}
        />
      ) : null}
      {actionsOpen ? (
        <Dialog
          open
          swipeToClose
          title="Item actions"
          onClose={() => {
            setActionsOpen(false);
          }}
        >
          {itemActions(() => {
            flushSync(() => {
              setActionsOpen(false);
            });
          })}
        </Dialog>
      ) : null}

      {lock.closingSoon && lock.unlockedUntil !== null && !zen ? (
        <Text variant="note" role="status" tone="muted" className="px-5 py-1 sm:px-8">
          Locks again at {clockTime(lock.unlockedUntil)}
        </Text>
      ) : null}

      {/* A fixed-height strip between the item's own controls and the body, so the body keeps the
          one scroller it always had. Absent for every note that is not a daily note. */}
      {dailyDate === null || zen ? null : <DailyNoteBar date={dailyDate} itemId={itemId} />}

      <InlineCommentCard itemId={itemId} />

      <div className={`flex flex-1 ${paneClip}`}>
        <SimpleViewContext value={tour ? 'guided' : compactProject ? 'simple' : null}>
          <ViewToolSlot value={viewToolSlot}>
            <ItemBody
              itemId={itemId}
              title={title}
              bodyKind={bodyKind}
              lockNoun={lockNoun}
              lock={lock}
              lockHolderTitle={lockHolderTitle}
              onUnlock={unlockAndFocus}
              loadingView={loadingPreviewView}
              showingDocument={showingDocument}
              showChildren={showChildren}
              active={active}
              views={views}
              container={container}
              paneIndex={paneIndex}
              proseEditor={proseEditor}
              contextView={
                contextualView ??
                (showingComments ? (
                  <section aria-label="Comments" className={paneScroller}>
                    <div className="mx-auto w-full max-w-3xl px-4 py-4 sm:px-8">
                      {commentsOn ? (
                        <CommentsPane key={itemId} itemId={itemId} conversation />
                      ) : details.item === null ? null : (
                        <EnableDiscussionTool
                          onTurnOn={async () => {
                            const refused = await details.setSettings({ comments: true });
                            if (refused === null) readComments(itemId).refresh();
                            return refused;
                          }}
                        />
                      )}
                    </div>
                  </section>
                ) : undefined)
              }
              editorHostsControls={editorHostsControls}
              mobileItemControls={mobileItemControls}
              onOpen={onOpen}
              onOpenBeside={onOpenBeside}
              onOpenPinned={onOpenPinned}
              toolsInRow={views.length > 0 && !zen}
            />
          </ViewToolSlot>
        </SimpleViewContext>

        {zen ? null : (
          <ItemPanels
            itemId={itemId}
            container={container}
            details={details}
            panelOpen={panelOpen && (panelPane !== 'comments' || lock.open)}
            overlayDetails={overlayDetails}
            panelPane={panelPane}
            initialViewId={settingsViewId}
            focusThreadId={commentThreadId}
            onPanelPaneChange={(pane) => {
              setCommentThreadId(null);
              setPanelPane(pane);
            }}
            onTogglePanel={togglePanel}
            historyOpen={historyOpen && lock.open}
            onCloseHistory={() => {
              setHistoryOpen(false);
            }}
          />
        )}
      </div>

      <ItemDialogs
        open={dialog}
        onClose={() => {
          setDialog(null);
        }}
        tree={tree}
        itemId={itemId}
        workspaceId={workspace?.workspaceId ?? null}
        title={title}
        lockNoun={lockNoun}
        lock={lock}
        getAccessToken={getAccessToken}
      />
      {petDialogOpen && workspace !== null ? (
        <NoteChatDrawer
          workspaceId={workspace.workspaceId}
          rootItemId={itemId}
          itemNoun={lockNoun}
          activeRunId={petJob?.runId}
          activeDecisionId={petJob?.decisionId}
          onClose={closeNoteChat}
          onItemRefresh={tree.updateLoadedItem}
        />
      ) : null}
    </>
  );
}
