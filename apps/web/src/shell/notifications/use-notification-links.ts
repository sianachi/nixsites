import { collaborationHref } from '../../collaboration/use-collaboration';
import { navigation, type NotificationDto } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useWorkspaceChat } from '../../chats/use-workspace-chat';

/** Resolve a message only when opened. Its current path is permission checked by Core.
 * A notification's body, including any links written by its author, is never a destination. */
export function useNotificationLinks(
  workspaceId: string,
  openItem: (id: string) => void,
): {
  readonly openChat: (href: string) => void;
  readonly openNoticeItem: (id: string, notice: NotificationDto) => void;
} {
  const client = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const panel = useWorkspaceChat();
  const select = panel?.open ? panel.select : null;
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [location.key, select, panel?.params]);

  const openChat = useCallback(
    (href: string) => {
      pending.current?.abort();
      const current = `/w/${workspaceId}/chats?`;
      if (select && href.startsWith(current))
        select(new URLSearchParams(href.slice(current.length)));
      else void navigate(href);
    },
    [workspaceId, select, navigate],
  );

  const openNoticeItem = useCallback(
    (id: string, notice: NotificationDto) => {
      pending.current?.abort();
      const workspace = notice.workspaceId;
      if (workspace && (notice.collaboration || (notice.kind === 'comment' && notice.commentId))) {
        void navigate(collaborationHref(workspace, id, notice.threadId ?? notice.commentId));
        return;
      }
      if (notice.kind !== 'message' || !workspace) {
        openItem(id);
        return;
      }
      const request = new AbortController();
      pending.current = request;
      void client
        .query(navigation.itemPath(workspace, id), { signal: request.signal, forceRefresh: true })
        .then(({ path }) => {
          if (request.signal.aborted) return;
          // Only climb a continuous thread. A separate note under a group owns its own discussion.
          const parent = path.findLast((node) => node.type !== 'message');
          if (parent?.type === 'chat') openChat(`/w/${workspace}/chats?group=${parent.id}`);
          else openItem(id);
        })
        .catch(() => {
          // The standard item route handles locked, inaccessible and unavailable messages.
          if (!request.signal.aborted) openItem(id);
        });
    },
    [client, navigate, openChat, openItem],
  );
  return { openChat, openNoticeItem };
}
