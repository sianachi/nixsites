import type { MenuAction, MenuEntry } from '@nix/ui';
import type { ChatActions } from '@nix/web-foundation/layout/chat-actions';
import { Link, Send, Star } from 'lucide-react';

import { useBookmarksStore } from './use-bookmarks';
import { copyItemLink } from '@nix/web-foundation/lib/item-link';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { childrenHiddenInTree, type TreeItem, type WorkspaceTree } from './use-workspace-tree';

/**
 * Menu entries that mean the same thing wherever an item appears - a sidebar row, a tab, a list
 * row, a card, a calendar entry - built once so their wording and feedback cannot drift apart.
 * They are built when a menu opens, so they read the bookmark shelf at that moment instead of
 * subscribing every row to it.
 */

export function bookmarkEntry(itemId: string): MenuEntry {
  const { keptIds, toggle } = useBookmarksStore.getState();
  return {
    kind: 'action',
    label: keptIds.has(itemId) ? 'Remove bookmark' : 'Bookmark',
    icon: Star,
    onSelect: () => {
      void toggle(itemId);
    },
  };
}

/** Sharing prepares a draft. No permission follows the link. */
export function chatLinkEntries(
  actions: ChatActions | null,
  workspaceId: string,
  itemId: string,
  title: string,
): MenuAction[] {
  if (workspaceId !== actions?.workspaceId) return [];
  return [
    {
      kind: 'action',
      key: 'send-to-chat',
      label: 'Send to chat',
      icon: Send,
      onSelect: () => {
        actions.share({ id: itemId, title });
      },
    },
  ];
}

/** Copies the item's link and says whether that worked - in words a sighted person sees too. */
export function copyLinkEntry(workspaceId: string, itemId: string, title: string): MenuEntry {
  return {
    kind: 'action',
    label: 'Copy link',
    icon: Link,
    onSelect: () => {
      void copyItemLink(workspaceId, itemId).then((copied) => {
        publishNotice({
          key: 'copy-link',
          message: copied
            ? `Link to ${title || 'Untitled'} copied.`
            : 'The link could not be copied. Your browser refused access to the clipboard.',
        });
      });
    },
  };
}

/** Hides or shows an item's children in the tree for everyone, with an Undo notice. */
export function treeChildrenEntry(tree: WorkspaceTree, item: TreeItem): MenuAction {
  const hidden = childrenHiddenInTree(item);
  const title = item.title || 'Untitled';
  const apply = (hide: boolean, undo: boolean): void => {
    void tree.setHideChildren(item.id, hide, item.hideChildren ?? null).then(({ refusal }) => {
      publishNotice({
        key: 'item-visibility',
        message: refusal ?? `${title}: children ${hide ? 'hidden from' : 'shown in'} tree.`,
        ...(refusal === null && undo
          ? {
              action: {
                label: 'Undo',
                onAction: () => {
                  apply(!hide, false);
                },
              },
            }
          : {}),
      });
    });
  };
  return {
    key: 'tree-children',
    label: hidden ? 'Show children in tree' : 'Hide children in tree',
    onSelect: () => {
      apply(!hidden, true);
    },
  };
}
