import { LinkedMessage } from '@nix/web-foundation/layout/chat-message-actions';
import { ChatProductivity } from '../chats/chat-productivity';
import { FollowUpDestination } from '../chats/follow-up-destination';
import { chatLinkPreview } from '../chats/chat-link-preview';
import { useCacheInvalidation } from '@nix/web-platform/api/use-cache-invalidation';
import { automations, directMessages, type DirectConversation } from '@nix/api-client';
import { Button, Icon, Text } from '@nix/ui';
import {
  Activity,
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useState,
  type ReactElement,
} from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { MessagesSquare } from 'lucide-react';
import { ChatBack } from '../chats/chat-details';
import { isRecord } from '@nix/web-foundation/lib/guards';
import { paneColumn } from '@nix/web-foundation/layout/regions';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { AutomationsTab } from '../chats/automations-tab';
import { ConversationsTab, type KindFilter } from '../chats/conversations-tab';
import { useConversationRows, type ChatRow } from '../chats/use-conversation-rows';
import { useLoad } from '../chats/use-load';
import { DirectThread } from '../chats/direct-thread';
import { useChatDrafts } from '../chats/use-direct-drafts';
import { useWorkspaceChat, type PanelController } from '../chats/use-workspace-chat';
import { PendingItem } from '../chats/shared-item';
import type { StudioContext } from '../shell/shell-context';
import { NewDirectMessage } from '../chats/new-direct-message';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';

const NewGroupChat = lazy(async () => ({
  default: (await import('./group-chat-page')).NewGroupChat,
}));

const PetConversation = lazy(async () => ({
  default: (await import('./pet-page')).PetConversationPane,
}));
const GroupConversation = lazy(async () => ({
  default: (await import('../messages/message-view')).MessageView,
}));

type Tab = 'conversations' | 'automations';

const kinds = new Set<string>([
  'unread',
  'direct',
  'companion',
  'chat_note',
  'group_chat',
  'thread',
  'job',
]);

export function ChatsPage(): ReactElement {
  const { workspaceId } = useWorkspace();
  return <Chats key={workspaceId} workspaceId={workspaceId} />;
}

export function Chats({
  workspaceId,
  panel,
  tree,
}: {
  readonly workspaceId: string;
  readonly panel?: PanelController;
  readonly tree?: StudioContext['tree'];
}): ReactElement {
  const client = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [petSession, setPetSession] = useState(0);
  const drafts = useChatDrafts();
  const controller = useWorkspaceChat();
  const sharing = controller?.sharing;
  const [newGroup, setNewGroup] = useState(false);
  const [newMessage, setNewMessage] = useState(false);
  const [olderDirect, setOlderDirect] = useState<{
    readonly items: readonly DirectConversation[];
    readonly before: string | null;
    readonly beforeId: string | null;
  } | null>(null);
  const [loadingDirect, setLoadingDirect] = useState(false);
  const [directError, setDirectError] = useState(false);
  const [routeParams, setParams] = useSearchParams();
  const params = panel?.params ?? routeParams;
  const tab: Tab = params.get('tab') === 'automations' ? 'automations' : 'conversations';
  const kindParam = params.get('kind') ?? '';
  const kind: KindFilter = kinds.has(kindParam) ? (kindParam as KindFilter) : 'all';
  const query = params.get('q') ?? '';
  const rules = useLoad(`rules:${workspaceId}`, async (client, signal) => {
    const { items } = await client.query(automations.list(workspaceId), {
      signal,
      forceRefresh: true,
    });
    return items;
  });
  const data = useConversationRows(workspaceId, rules.state);
  const selected = params.get('direct');
  const group = params.get('group') ?? params.get('thread');
  const followUpId = params.get('followUp');
  const linked = params.get('at');
  const groupRow = group ? data.rows.find((row) => row.key === `group_chat:${group}`) : undefined;
  const pet = params.get('pet') === '1';
  const profileId = pet && selected === null && group === null ? params.get('profile') : null;
  const automationsOpen = tab === 'automations';
  const hasConversation = selected !== null || group !== null || pet;
  const activeUrl = `/w/${workspaceId}/chats?${selected !== null ? `direct=${selected}` : group !== null ? `group=${group}` : 'pet=1'}`;
  const direct = useLoad(
    `direct:${workspaceId}`,
    (api, signal) => api.query(directMessages.list(workspaceId), { signal, forceRefresh: true }),
    { keepOnDisconnect: true },
  );
  useCacheInvalidation(
    (prefix) => prefix[0] === 'directMessages' && prefix[1] === workspaceId,
    () => {
      if (!document.hidden) direct.reload();
    },
  );
  const refreshList = useEffectEvent(() => {
    if (document.hidden) return;
    direct.reload();
    data.refresh();
  });
  useEffect(() => {
    const refresh = () => {
      refreshList();
    };
    const timer = window.setInterval(refresh, 8000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const directPage = direct.state.status === 'ready' ? direct.state.data : null;
  const visibleOlder = directPage ? olderDirect : null;
  const allDirect = new Map(
    [...(visibleOlder?.items ?? []), ...(directPage?.items ?? [])].map((entry) => [
      entry.id,
      entry,
    ]),
  );
  const directRows: ChatRow[] = [...allDirect.values()].map((entry) => ({
    key: `direct:${entry.id}`,
    kind: 'direct',
    title: entry.otherName,
    personId: entry.otherId,
    status:
      entry.preview === ''
        ? 'Attachment'
        : entry.preview
          ? chatLinkPreview(entry.preview, workspaceId)
          : null,
    who: null,
    at: entry.updatedAt,
    needsYou: entry.unread > 0,
    unreadCount: entry.unread,
    routine: null,
    draft: !automationsOpen && entry.id === selected ? '' : drafts.preview(entry.id),
    open: { to: `/w/${workspaceId}/chats?direct=${entry.id}` },
  }));
  const before = visibleOlder === null ? directPage?.before : visibleOlder.before;
  const beforeId = visibleOlder === null ? directPage?.beforeId : visibleOlder.beforeId;
  async function loadDirect(): Promise<void> {
    if (before == null || beforeId == null || loadingDirect) return;
    setLoadingDirect(true);
    setDirectError(false);
    try {
      const page = await client.query(directMessages.list(workspaceId, before, beforeId), {
        forceRefresh: true,
      });
      setOlderDirect((current) => ({
        items: [...(current?.items ?? []), ...page.items],
        before: page.before ?? null,
        beforeId: page.beforeId ?? null,
      }));
    } catch {
      setDirectError(true);
    } finally {
      setLoadingDirect(false);
    }
  }
  const filters = new URLSearchParams();
  if (kind !== 'all') filters.set('kind', kind);
  if (query) filters.set('q', query);
  const listPath = `/w/${workspaceId}/chats`;
  const suffix = filters.size === 0 ? '' : `&${filters.toString()}`;
  const conversations = {
    ...data,
    loading: data.loading || direct.state.status === 'loading',
    failed:
      direct.state.status === 'error' ||
      (direct.state.status === 'ready' && direct.state.reconnecting)
        ? [...data.failed, 'direct messages']
        : data.failed,
    retry: () => {
      data.retry();
      direct.reload();
    },
    rows: [...data.rows, ...directRows]
      .filter((row) => !sharing || row.kind === 'direct' || row.kind === 'group_chat')
      .map((row) => {
        // A saved turn opens its own profile without changing the account's active Pet.
        if (!('to' in row.open))
          return {
            ...row,
            selected:
              !automationsOpen && row.open.petId === profileId && row.open.historyId === null,
          };
        if (!row.open.to.startsWith(`${listPath}?`)) return row;
        return {
          ...row,
          ...(row.kind === 'group_chat' && row.key !== `group_chat:${group ?? ''}`
            ? { draft: drafts.preview(row.key.replace('group_chat:', 'group:')) }
            : {}),
          selected:
            !automationsOpen &&
            hasConversation &&
            row.open.to === activeUrl &&
            (profileId === null || profileId === data.pet?.id),
          open: { to: row.open.to + suffix },
        };
      })
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')),
  };

  function select(next: URLSearchParams): void {
    const id = next.get('direct');
    const groupId = next.get('group');
    if (sharing && (id || groupId)) {
      const draft = drafts.forThread(id ?? `group:${groupId ?? ''}`);
      draft.update((current) =>
        current.links.some((link) => link.id === sharing.id)
          ? current
          : { ...current, links: [...current.links, sharing] },
      );
      controller.cancelShare();
    }
    if (panel) panel.select(next);
    else void navigate({ pathname: listPath, search: next.toString() });
  }

  function back(): void {
    select(filters);
  }

  // Each filter lives in the address so a reload or a shared link shows the same list.
  function change(key: string, value: string, fallback: string): void {
    const next = new URLSearchParams(params);
    if (value === fallback) next.delete(key);
    else next.set(key, value);
    if (panel) panel.filter(next);
    else setParams(next, { replace: true });
  }

  function toggleAutomations(): void {
    if (panel) {
      change('tab', automationsOpen ? 'conversations' : 'automations', 'conversations');
    } else if (!automationsOpen) {
      const next = new URLSearchParams(params);
      next.set('tab', 'automations');
      setParams(next, { state: { openedFromChats: true } });
    } else if (isRecord(location.state) && location.state.openedFromChats === true) {
      void navigate(-1);
    } else {
      // Direct links and edited filters have no matching background entry.
      change('tab', 'conversations', 'conversations');
    }
  }
  return (
    <ChatProductivity key={workspaceId}>
      <LinkedMessage value={linked}>
        {followUpId ? (
          <FollowUpDestination
            id={followUpId}
            workspaceId={workspaceId}
            replace={(next) => {
              if (panel) panel.filter(next);
              else setParams(next, { replace: true });
            }}
          />
        ) : (
          <div className={`${paneColumn} @container/chats`}>
            <div className="flex min-h-0 min-w-0 flex-1">
              <aside
                aria-label="Conversations"
                className={`${hasConversation || automationsOpen ? 'hidden sm:@2xl/chats:flex' : 'flex'} min-h-0 min-w-0 w-full shrink-0 flex-col bg-surface sm:@2xl/chats:w-[32%] sm:@2xl/chats:min-w-72 sm:@2xl/chats:max-w-96 sm:@2xl/chats:border-r sm:@2xl/chats:border-divider`}
              >
                {sharing ? (
                  <div className="shrink-0 px-3 pt-3">
                    <PendingItem item={sharing} remove={controller.cancelShare} />
                  </div>
                ) : null}
                <ConversationsTab
                  compact={!!panel}
                  sharing={!!sharing}
                  onSelect={
                    panel || sharing
                      ? (href) => {
                          if (!href.startsWith(`${listPath}?`)) {
                            panel?.close();
                            void navigate(href);
                          } else select(new URL(href, window.location.origin).searchParams);
                        }
                      : undefined
                  }
                  onNewGroup={
                    tree
                      ? () => {
                          setNewGroup(true);
                        }
                      : undefined
                  }
                  workspaceId={workspaceId}
                  data={conversations}
                  kind={kind}
                  query={query}
                  onKind={(next) => {
                    change('kind', next, 'all');
                  }}
                  onQuery={(next) => {
                    change('q', next, '');
                  }}
                  onNewDirect={() => {
                    setNewMessage(true);
                  }}
                  automationsOpen={automationsOpen}
                  onAutomations={toggleAutomations}
                  onPet={() => {
                    setPetSession((current) => current + 1);
                    select(new URLSearchParams(`pet=1${suffix}`));
                  }}
                >
                  {directError ? (
                    <Text role="alert">Could not load older direct conversations.</Text>
                  ) : null}
                  {before != null && (kind === 'all' || kind === 'direct' || kind === 'unread') ? (
                    <Button
                      variant="ghost"
                      className="h-auto min-h-(--control-md)"
                      disabled={loadingDirect}
                      onClick={() => void loadDirect()}
                    >
                      {loadingDirect ? 'Loading…' : 'Show older direct conversations'}
                    </Button>
                  ) : null}
                </ConversationsTab>
              </aside>
              {automationsOpen ? (
                <AutomationsTab
                  workspaceId={workspaceId}
                  rules={rules}
                  onBack={toggleAutomations}
                />
              ) : null}
              <Activity mode={automationsOpen ? 'hidden' : 'visible'}>
                {!hasConversation ? (
                  <div className="hidden min-w-0 flex-1 flex-col items-center justify-center gap-2 bg-view-row p-5 text-center sm:@2xl/chats:flex">
                    <span className="mb-2 grid size-16 place-items-center rounded-full bg-view-selected text-accent-text">
                      <Icon icon={MessagesSquare} size="lg" />
                    </span>
                    <Text variant="h4" as="h2">
                      Select a chat
                    </Text>
                    <Text variant="bodySmall" tone="muted">
                      Choose a conversation or start a new one.
                    </Text>
                    <Button
                      className="mt-3"
                      onClick={() => {
                        setNewMessage(true);
                      }}
                    >
                      New message
                    </Button>
                  </div>
                ) : selected !== null ? (
                  <DirectThread
                    key={selected}
                    linkedPosition={Number(params.get('position'))}
                    workspace={workspaceId}
                    id={selected}
                    back={back}
                    onActivity={direct.reload}
                    composer={drafts.forThread(selected)}
                  />
                ) : (
                  <section
                    aria-label={group !== null ? 'Group chat' : 'Pet conversation'}
                    className={paneColumn}
                  >
                    <Suspense
                      fallback={
                        <>
                          <ChatBack onBack={back} />
                          <Text role="status" className="p-3">
                            Loading conversation…
                          </Text>
                        </>
                      }
                    >
                      {group !== null ? (
                        <GroupConversation
                          key={group}
                          itemId={group}
                          connectedPetIds={data.connectedPetIds}
                          groupListed={groupRow !== undefined}
                          hasUnread={groupRow?.needsYou ?? false}
                          onRead={data.refresh}
                          onBackToChats={back}
                        />
                      ) : (
                        <PetConversation
                          key={petSession}
                          profileId={profileId}
                          workspaceId={workspaceId}
                          rootItemId={null}
                          backToChats={<ChatBack onBack={back} />}
                        />
                      )}
                    </Suspense>
                  </section>
                )}
              </Activity>
              {newGroup && tree ? (
                <Suspense fallback={<Text role="status">Loading group…</Text>}>
                  <NewGroupChat
                    tree={tree}
                    close={() => {
                      setNewGroup(false);
                    }}
                    onCreated={(id) => {
                      setNewGroup(false);
                      select(new URLSearchParams({ group: id }));
                    }}
                  />
                </Suspense>
              ) : null}
              {newMessage || controller?.suggestedName != null ? (
                <NewDirectMessage
                  initialName={controller?.suggestedName ?? ''}
                  workspace={workspaceId}
                  onClose={() => {
                    setNewMessage(false);
                    controller?.clearSuggestion();
                  }}
                  onOpen={(id) => {
                    setNewMessage(false);
                    controller?.clearSuggestion();
                    direct.reload();
                    select(new URLSearchParams({ direct: id }));
                  }}
                />
              ) : null}
            </div>
          </div>
        )}
      </LinkedMessage>
    </ChatProductivity>
  );
}
