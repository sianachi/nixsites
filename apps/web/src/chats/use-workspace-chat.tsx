import { directMessages, isCanceledError } from '@nix/api-client';
import { useUndo } from '@nix/ui';
import {
  ChatActionsContext,
  type ChatActions,
  type SharedChatItem,
} from '@nix/web-foundation/layout/chat-actions';
import { guardUnsavedWork } from '@nix/web-foundation/lib/pending-work';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { parseMessageHref } from './message-target';
import { ChatDraftProvider } from './chat-drafts';

export interface PanelController {
  readonly open: boolean;
  readonly params: URLSearchParams;
  readonly sharing: SharedChatItem | null;
  readonly suggestedName: string | null;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly expand: () => void;
  readonly select: (params: URLSearchParams) => void;
  readonly filter: (params: URLSearchParams) => void;
  readonly cancelShare: () => void;
  readonly clearSuggestion: () => void;
}

// Swapping the desktop aside for the phone dialog would remount any form open inside it.
export const HoldPanelLayout = createContext<(() => () => void) | null>(null);

export function useChatFormGuard(dirty: boolean, open = true): void {
  const hold = use(HoldPanelLayout);
  useLayoutEffect(() => (open ? hold?.() : undefined), [hold, open]);
  useEffect(() => (open && dirty ? guardUnsavedWork() : undefined), [open, dirty]);
}

const Panel = createContext<PanelController | null>(null);
export function useWorkspaceChat(): PanelController | null {
  return use(Panel);
}

/** Preserve the route, editor and scroll position behind the panel. The full page alone owns the URL. */
export function WorkspaceChatProvider({
  workspaceId,
  viewerId,
  closeSettings,
  children,
}: {
  readonly workspaceId: string;
  readonly viewerId: string | null;
  readonly closeSettings?: (() => void) | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const api = useApiClient();
  const { notify } = useUndo();
  const navigate = useNavigate();
  const location = useLocation();
  const page = `/w/${workspaceId}/chats`;
  const full = location.pathname === page || location.pathname === page + '/';
  const [visible, setVisible] = useState(false);
  const [params, setParams] = useState(() => new URLSearchParams());
  const [sharing, setSharing] = useState<SharedChatItem | null>(null);
  const [suggestedName, setSuggestedName] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const close = useCallback(() => {
    pending.current?.abort();
    setVisible(false);
    setSuggestedName(null);
    setSharing(null);
  }, []);
  const select = useCallback(
    (next: URLSearchParams) => {
      pending.current?.abort();
      setParams(next);
      setSharing(null);
      setSuggestedName(null);
      if (full) {
        void navigate({ pathname: page, search: next.toString() });
      } else {
        setVisible(true);
      }
    },
    [full, navigate, page],
  );
  // Following a normal Chats link should never leave a duplicate conversation running behind it.
  if (full && visible) {
    setVisible(false);
    setSharing(null);
    setSuggestedName(null);
  }

  const actions = useMemo<ChatActions>(
    () => ({
      workspaceId,
      viewerId,
      dismiss: close,
      followMessage(href) {
        const message = parseMessageHref(href, window.location.origin);
        if (!message) return false;
        if (message.workspaceId === workspaceId) select(message.params);
        else
          void navigate({
            pathname: `/w/${message.workspaceId}/chats`,
            search: message.params.toString(),
          });
        return true;
      },
      message(personId) {
        if (personId === viewerId) return;
        pending.current?.abort();
        const task = new AbortController();
        pending.current = task;
        void api
          .execute(directMessages.open(workspaceId, personId), { signal: task.signal })
          .then(({ id }) => {
            if (task.signal.aborted) return;
            pending.current = null;
            closeSettings?.();
            select(new URLSearchParams({ direct: id }));
          })
          .catch((reason: unknown) => {
            if (!task.signal.aborted && !isCanceledError(reason))
              notify('Could not open this private conversation.');
          });
      },
      findPerson(name) {
        pending.current?.abort();
        setSuggestedName(name);
        setVisible(true);
      },
      share(item) {
        pending.current?.abort();
        setSharing(item);
        setSuggestedName(null);
        setParams(new URLSearchParams());
        if (full) void navigate(page);
        else setVisible(true);
      },
    }),
    [workspaceId, viewerId, api, select, notify, full, close, closeSettings, navigate, page],
  );

  const controller: PanelController = {
    open: visible && !full,
    params,
    sharing,
    suggestedName,
    close,
    select,
    filter: setParams,
    clearSuggestion: () => {
      setSuggestedName(null);
    },
    cancelShare: () => {
      setSharing(null);
    },
    toggle() {
      if (full) {
        if (location.search) void navigate(page);
      } else if (visible) close();
      else setVisible(true);
    },
    expand() {
      close();
      void navigate({ pathname: page, search: params.toString() });
    },
  };
  return (
    <ChatActionsContext value={actions}>
      <Panel value={controller}>
        <ChatDraftProvider>{children}</ChatDraftProvider>
      </Panel>
    </ChatActionsContext>
  );
}
