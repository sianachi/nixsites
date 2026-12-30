import { voiceControl } from '@nix/web-foundation/lib/voice-control';
import type { ChatActions } from '@nix/web-foundation/layout/chat-actions';
import { chatLinkEntries } from '@nix/web-collections/items/item-menu-entries';
import type { MenuAction } from '@nix/ui';
import {
  Users,
  Clock,
  Download,
  FileText,
  Globe,
  Lock,
  LockOpen,
  MessageSquare,
  Network,
  PanelRightClose,
  Upload,
} from 'lucide-react';
import type { NavigateFunction } from 'react-router';

import type { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import type { useItemLock } from '../../locks/use-item-lock';
import type { useOptionalWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import type { ItemDialogName } from './item-dialogs';
import { clockTime } from './lock-copy';

export interface ItemActionArgs {
  readonly itemId: string;
  readonly chats?: ChatActions | null;
  readonly title: string;
  readonly lockNoun: string;
  readonly lock: ReturnType<typeof useItemLock>;
  readonly workspace: ReturnType<typeof useOptionalWorkspace>;
  readonly visibility: ReturnType<typeof useHiddenItems>;
  readonly navigate: NavigateFunction;
  readonly onNavigateAway: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
  readonly sitesEnabled: boolean;
  readonly hasSite: boolean | null;
  readonly openReview?: (() => void) | undefined;
  readonly openSitePane: () => void;
  readonly openDocument?: (() => void) | undefined;
  readonly historyOpen: boolean;
  readonly setHistoryOpen: (open: boolean) => void;
  readonly openDialog: (name: ItemDialogName) => void;
}

/** The item's actions, in menu order: one list feeds the desktop menu and the phone sheet. */
export function itemActionEntries({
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
  openReview,
  openSitePane,
  openDocument,
  historyOpen,
  setHistoryOpen,
  openDialog,
}: ItemActionArgs): MenuAction[] {
  return [
    ...(openReview
      ? [{ key: 'collaboration', label: 'Review & share', icon: Users, onSelect: openReview }]
      : []),
    ...(workspace && lock.open
      ? chatLinkEntries(chats ?? null, workspace.workspaceId, itemId, title)
      : []),
    ...(workspace && lock.open
      ? [
          {
            key: 'focus-graph',
            label: 'Focus in graph',
            buttonRef: voiceControl('Focus in graph'),
            icon: Network,
            onSelect: () => {
              onNavigateAway?.();
              void navigate(
                `/w/${encodeURIComponent(workspace.workspaceId)}/graph?focus=${encodeURIComponent(itemId)}`,
              );
            },
          },
        ]
      : []),
    ...(visibility.enabled && visibility.hiddenSet.has(itemId)
      ? [
          {
            key: 'visibility',
            label: 'Show for me',
            onSelect: () => {
              visibility.show(itemId, title);
            },
          },
        ]
      : []),
    ...(workspace && lock.open
      ? [
          {
            key: 'message',
            label: 'Send a message',
            icon: MessageSquare,
            onSelect: () => {
              openDialog('message');
            },
          },
        ]
      : []),
    {
      key: 'move',
      label: 'Move item',
      onSelect: () => {
        openDialog('move');
      },
    },
    ...(openDocument === undefined
      ? []
      : [
          {
            key: 'document',
            label: 'Open document',
            buttonRef: voiceControl('Open document'),
            icon: FileText,
            onSelect: openDocument,
          },
        ]),
    {
      key: 'export',
      label: 'Export',
      icon: Download,
      onSelect: () => {
        openDialog('export');
      },
    },
    ...(sitesEnabled
      ? [
          {
            key: 'site',
            label: hasSite === false ? 'Publish as a site…' : 'Site',
            icon: Globe,
            onSelect: openSitePane,
          },
        ]
      : []),
    {
      key: 'import',
      label: 'Import',
      icon: Upload,
      onSelect: () => {
        openDialog('import');
      },
    },
    ...(lock.open
      ? [
          {
            key: 'history',
            label: historyOpen ? 'Close history' : 'History',
            buttonRef: voiceControl(historyOpen ? 'Close history' : 'History'),
            icon: Clock,
            onSelect: () => {
              setHistoryOpen(!historyOpen);
            },
          },
          {
            key: 'lock',
            label:
              lock.unlockedUntil === null
                ? `Lock this ${lockNoun}`
                : `Lock settings, open until ${clockTime(lock.unlockedUntil)}`,
            icon: lock.locked ? LockOpen : Lock,
            onSelect: () => {
              openDialog('lock');
            },
          },
        ]
      : []),
    ...(onClose === undefined
      ? []
      : [{ key: 'close-pane', label: 'Close pane', icon: PanelRightClose, onSelect: onClose }]),
  ];
}
