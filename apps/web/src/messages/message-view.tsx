import {
  LinkedMessage,
  useChatReadingPosition,
  useLinkedMessage,
} from '@nix/web-foundation/layout/chat-message-actions';
import { ChatProductivity, MessageActions } from '../chats/chat-productivity';
import { useLoad } from '../chats/use-load';
import { useComposerClearance } from './use-composer-clearance';
import {
  ChatBack,
  JumpToLatest,
  DayDivider,
  chatDay,
  groupFaces,
  GroupAvatar,
  PersonAvatar,
} from '../chats/chat-details';
import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import { ChevronRight, LockKeyhole, MessageSquare, PawPrint } from 'lucide-react';
import {
  chatBubble,
  chatCanvas,
  chatHeader,
  chatGutter,
  useFollowChatResize,
} from '@nix/web-foundation/layout/chat-surface';
import {
  isNixApiError,
  messages,
  navigation,
  type MessageThread,
  type NotificationsPageResponse,
  notifications,
  pets as petsResource,
  principal as principalResource,
  readGroupChat,
  readMessage,
  type GroupChat,
  type Item,
  type Message,
  type MessageAddressee,
  type MessagePetState,
  type PetConnection,
  type PetProfile,
} from '@nix/api-client';
import { Button, Icon, Skeleton, Text, focusRing } from '@nix/ui';
import {
  lazy,
  Suspense,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';

import { formatTime } from '@nix/web-foundation/lib/date-format';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { ChatSkills } from '@nix/web-pets/pets/chat/chat-skills';
import { PetDiagnostics } from '@nix/web-pets/pets/chat/pet-diagnostics';
import { NewGroupChatLink } from '@nix/web-pets/pets/chat/new-group-chat-link';
import { PetMessageText } from '@nix/web-pets/pets/pet-message-text';

import { SharedMessage } from '../chats/shared-item';
import { useChatDrafts } from '../chats/use-direct-drafts';
import { GroupDetails } from './group-details';
import { MessageComposer } from './message-composer';

const PetWorkTools = lazy(async () => ({
  default: (await import('@nix/web-pets/pets/work-tools/pet-work-tools')).PetWorkTools,
}));

/** Pets answer after the request returns, so a thread that addressed one is re-read for a while. */
const POLL_MS = 3000;
const POLL_FOR_MS = 3 * 60_000;
/** Messages further apart than this start a new group, even from the same author. */
const GROUP_MS = 5 * 60_000;
const MAX_MESSAGES = 300;

type MessageRow = Pick<Item, 'id' | 'type' | 'createdAt' | 'workspaceId' | 'properties'>;
interface ThreadState {
  readonly rows: readonly MessageRow[];
  readonly failed: boolean;
  readonly older: boolean;
  readonly turns: ReadonlyMap<string, readonly MessagePetState[]>;
}

type Unavailable = 'missing-chat' | 'missing-message';

function accessDenied(reason: unknown): boolean {
  return isNixApiError(reason) && [401, 403, 404, 423].includes(reason.status ?? 0);
}

function threadState(data: MessageThread): ThreadState {
  return {
    failed: false,
    older: data.older,
    turns: new Map(data.turns.map((row) => [row.messageId, row.pets])),
    rows: data.replies.map(({ id, createdAt, message }) => ({
      id,
      createdAt,
      type: 'message',
      workspaceId: data.root.workspaceId,
      properties: message ? { $message: message } : {},
    })),
  };
}

/** Core returns the ordered replies and pet states together. Refresh that snapshot after
 * a send, an approval or a retry, and while the thread is awaiting a pet reply. */
function useThread(
  seed: MessageThread,
  version: number,
  shouldPoll: () => boolean,
  updateRoot: (root: Item) => void,
  onDenied: (reason: Unavailable) => void,
) {
  const client = useApiClient();
  const [thread, setThread] = useState(() => threadState(seed));
  const denied = useEffectEvent(onDenied);
  useEffect(() => {
    const unavailable = seed.root.type === 'chat' ? 'missing-chat' : 'missing-message';
    const controller = new AbortController();
    let busy = false;
    const load = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        const value = await client.query(navigation.messageThread(seed.selectedId), {
          signal: controller.signal,
          forceRefresh: true,
        });
        if (!controller.signal.aborted) {
          if (value.root.id === seed.root.id && value.root.workspaceId === seed.root.workspaceId) {
            updateRoot(value.root);
            setThread(threadState(value));
          } else {
            denied(unavailable);
          }
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (accessDenied(reason)) {
          denied(unavailable);
          return;
        }
        setThread((current) => ({ ...current, failed: true }));
      } finally {
        busy = false;
      }
    };
    if (version > 0) void load();
    const refreshGroup = () => {
      if (seed.root.type === 'chat' && !document.hidden) void load();
    };
    let lastRead = Date.now();
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (shouldPoll() || (seed.root.type === 'chat' && Date.now() - lastRead >= 8000)) {
        lastRead = Date.now();
        void load();
      }
    }, POLL_MS);
    document.addEventListener('visibilitychange', refreshGroup);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshGroup);
    };
  }, [client, version, shouldPoll, seed, updateRoot]);
  return thread;
}

const STATUS_TEXT: Record<MessagePetState['status'], string> = {
  pending: 'is waiting for your approval',
  working: 'is answering',
  answered: 'answered',
  failed: 'could not answer',
  declined: 'was not asked',
  expired: 'was not approved in time',
};

/**
 * Who wrote a message. Pets show their own avatar (the viewer's pets know their appearance; another
 * person's pet shows the default one). Nix holds no profile photos, so people show their initials.
 */
function appearanceOf(
  pets: readonly PetProfile[],
  id: string,
): { readonly appearance: PetProfile['appearance'] } | undefined {
  const found = pets.find((pet) => pet.id === id);
  return found ? { appearance: found.appearance } : undefined;
}

function ChatAvatar({
  author,
  pets,
  working = false,
}: {
  readonly working?: boolean;
  readonly author: Message['author'];
  readonly pets: readonly PetProfile[];
}): ReactNode {
  if (author.kind === 'pet') {
    return (
      <span className="flex size-10 shrink-0 items-center justify-center" aria-hidden="true">
        <PetAvatar
          {...appearanceOf(pets, author.id)}
          label={author.name}
          size="header"
          state={working ? 'working' : 'idle'}
        />
      </span>
    );
  }
  return <PersonAvatar id={author.id} name={author.name} small />;
}

/** Where each pet this message addressed stands. Only the pets' owner gets rows, so others see nothing. */
function PetTurns({
  rows,
  refresh,
  item,
  pets,
  onStarted,
  onWorking,
}: {
  readonly item: MessageRow;
  readonly rows: readonly MessagePetState[];
  readonly refresh: () => void;
  readonly pets: readonly PetProfile[];
  readonly onStarted: () => void;
  readonly onWorking: (itemId: string, working: boolean) => void;
}): ReactNode {
  const client = useApiClient();
  const working = rows.some((row) => row.status === 'working');
  useEffect(() => {
    onWorking(item.id, working);
  }, [item.id, working, onWorking]);
  useEffect(
    () => () => {
      onWorking(item.id, false);
    },
    [item.id, onWorking],
  );
  /** Resolves to why it did not work, or null. */
  async function decide(petId: string, approve: boolean): Promise<string | null> {
    let problem: string | null = null;
    try {
      await client.execute(
        approve ? messages.approvePetTurn(item.id, petId) : messages.dismissPetTurn(item.id, petId),
      );
      if (approve) onStarted();
    } catch (failure) {
      problem =
        isNixApiError(failure) && failure.detail ? failure.detail : 'That did not work. Try again.';
    }
    // The row refresh shows what is true now (it may have expired).
    if (!approve || problem) refresh();
    return problem;
  }

  return (
    <>
      {rows.map((row) => (
        <PetTurn
          key={row.petId}
          row={row}
          item={item}
          pet={pets.find((pet) => pet.id === row.petId)}
          onDecide={(approve) => decide(row.petId, approve)}
        />
      ))}
    </>
  );
}

/**
 * What a working pet has asked to do in the workspace: the pet chat's own cards, with the same Approve and Reject,
 * for the changes (and reads) that wait on the owner. Reads the pet's turn conversation while it runs.
 */
function PetTurnTools({
  item,
  row,
}: {
  readonly item: MessageRow;
  readonly row: MessagePetState;
}): ReactNode {
  const client = useApiClient();
  const [runtime, setRuntime] = useState<PetConnection | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const load = (): void => {
      client
        .execute(
          petsResource.runtime({
            operation: 'read',
            workspaceId: item.workspaceId,
            petId: row.petId,
            messageId: item.id,
          }),
          { signal: controller.signal },
        )
        .then((loaded) => {
          if (!controller.signal.aborted) setRuntime(loaded);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [client, item.id, item.workspaceId, row.petId]);
  if (!runtime?.tools?.length) return null;
  return (
    <div className="pl-12">
      <Suspense fallback={null}>
        <PetWorkTools
          client={client}
          runtime={runtime}
          workspaceId={item.workspaceId}
          petId={row.petId}
          petName={row.name}
          messageId={item.id}
          onChange={setRuntime}
        />
      </Suspense>
    </div>
  );
}

/**
 * One pet's turn. Working is the pet's typing bubble; one with no provider key points to Settings.
 */
function PetTurn({
  row,
  item,
  pet,
  onDecide,
}: {
  readonly row: MessagePetState;
  readonly item: MessageRow;
  readonly pet: PetProfile | undefined;
  readonly onDecide: (approve: boolean) => Promise<string | null>;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const decide = (approve: boolean): void => {
    setBusy(true);
    setProblem(null);
    void onDecide(approve)
      .then(setProblem)
      .finally(() => {
        setBusy(false);
      });
  };
  if (row.status === 'working') {
    return (
      <>
        <div className="flex items-end gap-2" role="status" aria-label={`${row.name} is answering`}>
          <ChatAvatar
            working
            author={{ id: row.petId, kind: 'pet', name: row.name }}
            pets={pet ? [pet] : []}
          />
          <span
            className="flex gap-1 rounded-2xl rounded-bl-sm bg-surface px-3 py-3"
            aria-hidden="true"
          >
            {['', '[animation-delay:150ms]', '[animation-delay:300ms]'].map((delay) => (
              <span
                key={delay}
                className={`size-1.5 rounded-full bg-muted motion-safe:animate-pulse ${delay}`}
              />
            ))}
          </span>
        </div>
        <PetTurnTools item={item} row={row} />
      </>
    );
  }
  const needsKey = row.status === 'failed' && row.code === 'pets.no_provider_key';
  // Turns that failed under the retired sharing review start again.
  const legacyRetry = row.status === 'failed' && row.code === 'pets.sharing_required';
  return (
    <div className="flex flex-col gap-1 pl-12">
      <div className="flex flex-wrap items-center gap-2">
        <Text variant="note" tone="muted">
          {row.name} {STATUS_TEXT[row.status]}
          {row.reason && row.status !== 'pending' ? `: ${row.reason}` : ''}
        </Text>
        {row.memory ? (
          <Text variant="note" tone="muted">
            Wants to remember: {row.memory}
          </Text>
        ) : null}
        {row.status === 'pending' || row.memory ? (
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                decide(true);
              }}
            >
              {row.memory ? 'Remember' : 'Approve'}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                decide(false);
              }}
            >
              Dismiss
            </Button>
          </>
        ) : null}
        {legacyRetry ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              decide(true);
            }}
          >
            Try again
          </Button>
        ) : null}
        {row.status === 'failed' ? (
          <PetDiagnostics
            surface="group chat"
            itemId={item.id}
            petId={row.petId}
            code={row.code ?? 'pets.turn_failed'}
          />
        ) : null}
        {needsKey ? (
          <Link
            to={`/w/${item.workspaceId}/settings?tab=pets`}
            className={`text-sm underline ${focusRing}`}
          >
            Add a provider key in Settings
          </Link>
        ) : null}
      </div>
      {problem === null ? null : (
        <Text variant="note" role="alert">
          {problem}
        </Text>
      )}
    </div>
  );
}

function ChatMessage({
  root,
  item,
  mine,
  first,
  unread,
  group,
  pets,
}: {
  readonly root: Item;
  readonly item: MessageRow;
  readonly mine: boolean;
  readonly first: boolean;
  readonly unread: boolean;
  readonly group: GroupChat | null;
  readonly pets: readonly PetProfile[];
}): ReactNode {
  const actions = useChatActions();
  const { ref, highlight } = useLinkedMessage<HTMLElement>(item.id);
  const message = readMessage(item);
  if (message === null) return <Text tone="muted">This message cannot be shown.</Text>;
  const created = new Date(item.createdAt);
  // The group header already names the people who get every message.
  const addressed = message.to.filter(
    (entry) => entry.kind !== 'person' || !group?.people?.some((person) => person.id === entry.id),
  );
  return (
    <article
      ref={ref}
      className={`${highlight} group/turn flex min-w-0 items-start gap-2 ${mine ? 'justify-end' : ''} ${first ? 'mt-2' : ''}`}
      aria-label={`Message from ${message.author.name}`}
    >
      {mine ? null : first && actions && message.author.kind === 'person' && !message.author.via ? (
        <button
          type="button"
          className={`flex min-h-(--control-lg) shrink-0 self-start rounded-full hover:brightness-110 any-pointer-coarse:min-w-(--control-lg) ${focusRing}`}
          aria-label={`Message ${message.author.name} privately`}
          title={`Message ${message.author.name} privately`}
          onClick={() => {
            actions.message(message.author.id);
          }}
        >
          <ChatAvatar author={message.author} pets={pets} />
        </button>
      ) : first ? (
        <ChatAvatar author={message.author} pets={pets} />
      ) : (
        <span className="size-10 shrink-0" />
      )}
      <div
        className={`flex min-w-0 max-w-[86%] flex-col gap-1 @lg:max-w-[80%] ${mine ? 'items-end' : 'items-start'}`}
      >
        {first ? (
          <Text variant="note" tone="muted" className="px-1">
            <strong className="text-foreground">{mine ? 'You' : message.author.name}</strong>
            {message.author.via ? ` via ${message.author.via}` : ''}
            {addressed.length > 0 ? ` to ${addressed.map((entry) => entry.name).join(', ')}` : ''}
            {' · '}
            <time dateTime={item.createdAt} title={created.toLocaleString()}>
              {formatTime(created)}
            </time>
            {unread ? ' · New' : ''}
          </Text>
        ) : null}
        <div className={`max-w-full ${chatBubble(mine)}`}>
          <SharedMessage
            text={message.text}
            workspace={item.workspaceId}
            renderText={(text) => (
              <PetMessageText text={text} workspaceId={item.workspaceId} generatedUi={false} />
            )}
          />
        </div>
      </div>
      <MessageActions
        target={{
          workspaceId: item.workspaceId,
          kind: root.type === 'chat' ? 'group' : 'thread',
          conversationId: root.id,
          messageId: item.id,
        }}
        text={message.text}
        author={mine ? 'You' : message.author.name}
        beforeBubble={mine}
      />
    </article>
  );
}

/**
 * Everyone in the chat besides the viewer, as a reply addresses them by default: people who wrote or were
 * addressed, the viewer's agents (a token's posts), and the viewer's own pets (another person's pet cannot be
 * addressed). Order is first appearance.
 */
export function chatParticipants(
  thread: readonly MessageRow[],
  viewerId: string | null,
  pets: readonly PetProfile[],
): MessageAddressee[] {
  const own = new Set(pets.map((pet) => pet.id));
  const found = new Map<string, MessageAddressee>();
  const add = (entry: MessageAddressee): void => {
    if (entry.id === viewerId || found.has(entry.id)) return;
    if (entry.kind === 'pet' && !own.has(entry.id)) return;
    found.set(entry.id, entry);
  };
  for (const item of thread) {
    const message = readMessage(item);
    if (message === null) continue;
    const { author } = message;
    if (author.kind === 'pet') add({ id: author.id, name: author.name, kind: 'pet' });
    else if (author.tokenId && author.via)
      add({ id: author.tokenId, name: author.via, kind: 'agent' });
    else add({ id: author.id, name: author.name, kind: 'person' });
    for (const entry of message.to) add(entry);
  }
  return [...found.values()];
}

/** Only mark notices for messages actually returned to this reader. A notice can arrive after the reply. */
function useReadMessageNotices(
  thread: readonly MessageRow[],
  hasUnread: boolean,
  onRead?: () => void,
): ReadonlySet<string> {
  const client = useApiClient();
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  const acknowledge = useEffectEvent(() => {
    onRead?.();
  });
  const ids = thread.map((message) => message.id).join(',');
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    const { signal } = controller;
    const visible = new Set(ids.split(','));
    const inactive = () => signal.aborted || document.hidden;
    let pending = false;
    async function read(): Promise<void> {
      if (inactive() || pending) return;
      pending = true;
      try {
        let cursor: string | null = null;
        const found = new Map<string, string>();
        do {
          const page: NotificationsPageResponse = await client.query(
            notifications.list({ unreadOnly: true, ...(cursor ? { cursor } : {}) }),
            {
              signal,
              forceRefresh: true,
            },
          );
          if (inactive()) return;
          for (const entry of page.items) {
            if (entry.kind === 'message' && entry.itemId && visible.has(entry.itemId)) {
              found.set(entry.id, entry.itemId);
            }
          }
          cursor = page.nextCursor;
        } while (cursor && hasUnread && found.size < visible.size);
        if (!found.size) return;
        setUnread((previous) => new Set([...previous, ...found.values()]));
        for (const id of found.keys()) {
          if (inactive()) return;
          await client.execute(notifications.markRead(id), { signal });
        }
        if (!inactive()) acknowledge();
      } catch {
        // Read state is a convenience. The conversation stays available.
      } finally {
        pending = false;
      }
    }
    const refresh = () => {
      void read();
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [client, ids, hasUnread]);
  return unread;
}

function UnavailableThread({
  group,
  onBackToChats,
  onRetry,
}: {
  readonly group: boolean;
  readonly onBackToChats: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
}): ReactNode {
  return (
    <div
      className={`${chatCanvas} flex min-w-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-5 text-center`}
    >
      <div className="flex flex-col items-center gap-2" role="status">
        <span className="mb-2 grid size-16 place-items-center rounded-full bg-view-selected text-accent-text">
          <Icon icon={onRetry ? MessageSquare : LockKeyhole} size="lg" />
        </span>
        <Text variant="h4" as="h2">
          {onRetry
            ? 'Messages could not be loaded.'
            : group
              ? 'This chat is unavailable'
              : 'This message is unavailable'}
        </Text>
        <Text variant="bodySmall" tone="muted" className="max-w-xs text-balance">
          {onRetry
            ? 'Check your connection and try again.'
            : 'The link may be out of date, or you may not have access.'}
        </Text>
      </div>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {onBackToChats ? (
          <Button variant="secondary" onClick={onBackToChats}>
            Back to chats
          </Button>
        ) : null}
        {onRetry ? <Button onClick={onRetry}>Try again</Button> : null}
      </div>
    </div>
  );
}

/** Show who is in an empty room before a message goes to anyone. */
function EmptyGroup({
  group,
  pets,
  viewerId,
}: {
  readonly group: GroupChat;
  readonly pets: readonly PetProfile[];
  readonly viewerId: string | null;
}): ReactNode {
  const people = group.people ?? [];
  const others = people.filter((person) => person.id !== viewerId);
  const faces = people.slice(0, 3);
  const companions = group.pets.slice(0, 5 - faces.length);
  const more = people.length + group.pets.length - faces.length - companions.length;
  return (
    <div className="my-auto flex flex-col items-center gap-2 px-3 py-6 text-center" role="status">
      <div className="mb-2 flex -space-x-1.5" aria-hidden>
        {faces.map((person) => (
          <span key={person.id} className="flex rounded-full bg-background ring-2 ring-background">
            <PersonAvatar id={person.id} name={person.name} />
          </span>
        ))}
        {companions.map((pet) => {
          const profile = pets.find((entry) => entry.id === pet.id);
          return (
            <span key={pet.id} className="flex rounded-full bg-background ring-2 ring-background">
              <span className="grid size-11 place-items-center rounded-full bg-series-4/35">
                {profile ? (
                  <PetAvatar
                    appearance={profile.appearance}
                    motion="reduced"
                    size="header"
                    label=""
                  />
                ) : (
                  <Icon icon={PawPrint} />
                )}
              </span>
            </span>
          );
        })}
        {more > 0 ? (
          <span className="grid size-11 place-items-center rounded-full bg-view-selected ring-2 ring-background">
            <Text as="span" variant="bodySmall">
              +{more}
            </Text>
          </span>
        ) : null}
      </div>
      <Text variant="h4" as="h3">
        Start the conversation
      </Text>
      <Text variant="bodySmall" tone="muted" className="max-w-sm break-words">
        {others.length === 1
          ? `${others[0]?.name ?? 'The other member'} will be notified when you send a message.`
          : 'Your messages notify the other people in this group.'}
      </Text>
    </div>
  );
}

/**
 * The thread as one chronological column. `root` is the thread's first message, and replies post under it; or it is
 * a group chat item, which holds the messages itself: the first message posts under the chat, the rest under that one.
 */
function Chat({
  onBackToChats,
  onDenied,
  seed,
  hasUnread,
  connectedPetIds,
  onRead,
  viewerId,
  pets,
}: {
  readonly onBackToChats?: (() => void) | undefined;
  readonly seed: MessageThread;
  readonly onDenied: (reason: Unavailable) => void;
  readonly hasUnread: boolean;
  readonly connectedPetIds: readonly string[] | undefined;
  readonly onRead?: (() => void) | undefined;
  readonly viewerId: string | null;
  readonly pets: readonly PetProfile[];
}): ReactNode {
  const [root, setRoot] = useState(seed.root);
  const holder = root.type === 'chat';
  const draft = useChatDrafts().forThread(`group:${root.id}`);
  const [version, setVersion] = useState(0);
  // Turns still working keep the thread re-read, past the window after a post; when one ends, read once more.
  const working = useRef(new Set<string>());
  const pollUntilRef = useRef(0);
  const shouldPoll = useCallback(
    () => working.current.size > 0 || Date.now() < pollUntilRef.current,
    [],
  );
  const onWorking = useCallback((itemId: string, isWorking: boolean) => {
    if (isWorking) working.current.add(itemId);
    else if (working.current.delete(itemId)) setVersion((current) => current + 1);
  }, []);
  const {
    rows: replies,
    turns,
    failed,
    older,
  } = useThread(seed, version, shouldPoll, setRoot, (reason) => {
    if (holder) draft.clear();
    onDenied(reason);
  });
  // What was just sent shows at once: the text while it travels, then the message until the re-read holds it.
  const [pending, setPending] = useState<string | null>(null);
  const [sent, setSent] = useState<readonly Item[]>([]);
  const thread = useMemo(() => {
    const read = holder ? replies : [root, ...replies];
    return [...read, ...sent.filter((item) => !read.some((row) => row.id === item.id))];
  }, [holder, root, replies, sent]);
  const linked = use(LinkedMessage);
  const missing = linked && !thread.some((entry) => entry.id === linked) ? linked : null;
  const previous = useLoad(`earlier:${root.id}:${missing ?? ''}`, async (api, signal) => {
    if (!older || !missing || !/^[0-9a-f-]{36}$/.test(missing)) return null;
    const options = { signal, forceRefresh: true };
    const source = await api.query(navigation.messageThread(missing), options);
    if (source.root.id !== root.id || source.root.workspaceId !== root.workspaceId) return null;
    const { item, lock } = await api.query(navigation.openItem(missing), options);
    if (lock.locked && !lock.unlockedUntil) return null;
    return item.type === 'message' && item.workspaceId === root.workspaceId ? item : null;
  });
  const earlier = missing && previous.state.status === 'ready' ? previous.state.data : null;
  const log = useRef<HTMLDivElement>(null);
  const {
    following: follow,
    atLatest,
    onScroll,
    showJump,
    showLatest,
  } = useChatReadingPosition(log, !missing || previous.state.status !== 'loading');
  const unread = useReadMessageNotices(atLatest ? thread : [], hasUnread, onRead);
  const aiConfigured = useAiConfigured();
  const [showDetails, setShowDetails] = useState(false);
  const group = useMemo(() => readGroupChat(root), [root]);
  const ownerId = group?.ownerId ?? seed.groupCreatorId;
  const people = group?.people ?? [];
  const names = [
    ...people.map((person) => (person.id === viewerId ? 'You' : person.name)),
    ...(group?.pets ?? []).map((pet) =>
      viewerId === ownerId && connectedPetIds && !connectedPetIds.includes(pet.id)
        ? `${pet.name} (offline)`
        : pet.name,
    ),
  ].join(', ');
  // Core resolves the people on every group post. Never re-add a removed member from old messages.
  // Only the viewer's own enabled pets can be addressed automatically.
  const participants = useMemo(() => {
    if (!holder) return chatParticipants(thread, viewerId, pets);
    if (!aiConfigured || !viewerId || viewerId !== ownerId) return [];
    const own = new Set(pets.map((pet) => pet.id));
    return (group?.pets ?? [])
      .filter((pet) => own.has(pet.id) && (!connectedPetIds || connectedPetIds.includes(pet.id)))
      .map((pet): MessageAddressee => ({ id: pet.id, name: pet.name, kind: 'pet' }));
  }, [holder, group, thread, viewerId, pets, ownerId, aiConfigured, connectedPetIds]);
  const newGroupChat = aiConfigured && pets.length > 0;
  const footer = useRef<HTMLElement>(null);
  useComposerClearance(footer, !onBackToChats);
  useFollowChatResize(log, follow);
  useLayoutEffect(() => {
    const viewport = log.current;
    if (viewport && follow.current) viewport.scrollTop = viewport.scrollHeight;
  }, [thread.length, pending, follow]);
  const startPolling = (): void => {
    setVersion((current) => current + 1);
    pollUntilRef.current = Date.now() + POLL_FOR_MS;
  };

  return (
    <div className={`${chatCanvas} @container flex min-h-0 min-w-0 flex-1 flex-col`}>
      {holder || newGroupChat || onBackToChats ? (
        <header className={chatHeader}>
          {onBackToChats ? <ChatBack onBack={onBackToChats} /> : null}
          {holder ? (
            <>
              <button
                type="button"
                aria-label="Group details"
                aria-haspopup="dialog"
                title="Group details"
                onClick={() => {
                  setShowDetails(true);
                }}
                className={`group/details -mx-1 flex min-h-(--control-lg) min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left hover:bg-foreground/7 active:bg-accent/10 ${focusRing}`}
              >
                <GroupAvatar faces={groupFaces(group, pets)} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1">
                    <Text variant="h4" as="span" title={root.title} truncate>
                      {root.title || 'Group chat'}
                    </Text>
                    <Icon
                      icon={ChevronRight}
                      size="sm"
                      className="shrink-0 text-muted group-hover/details:text-accent-text"
                    />
                  </span>
                  <span className="flex min-w-0 items-center gap-1 text-muted">
                    <span
                      className="inline-flex shrink-0"
                      role="img"
                      aria-label="Private group"
                      title="Only group members can read this chat"
                    >
                      <Icon icon={LockKeyhole} size="sm" />
                    </span>
                    <Text variant="note" tone="muted" as="span" title={names} truncate>
                      {names || 'Only you'}
                    </Text>
                  </span>
                </span>
              </button>
              {aiConfigured && group?.pets.length ? (
                <ChatSkills compact itemId={root.id} workspaceId={root.workspaceId} />
              ) : null}
              {showDetails ? (
                <GroupDetails
                  key={group?.revision ?? 0}
                  chat={root}
                  canUseAi={aiConfigured}
                  pets={pets}
                  viewerId={viewerId}
                  onChanged={setRoot}
                  onRefresh={() => {
                    setVersion((current) => current + 1);
                  }}
                  onClose={() => {
                    setShowDetails(false);
                  }}
                  onLeft={draft.clear}
                  onBackToChats={onBackToChats}
                />
              ) : null}
            </>
          ) : (
            <div className="flex-1" />
          )}
          {newGroupChat && !onBackToChats ? (
            <NewGroupChatLink workspaceId={root.workspaceId} />
          ) : null}
        </header>
      ) : null}
      {!holder && root.parentId ? (
        <div className="border-b border-divider">
          <ChatSkills itemId={root.parentId} workspaceId={root.workspaceId} />
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={log}
          role="log"
          aria-label="Conversation"
          onScroll={onScroll}
          className={`${chatGutter} min-h-0 flex-1 overflow-y-auto overscroll-contain py-4`}
        >
          <div className="mx-auto flex min-h-full min-w-0 w-full max-w-3xl flex-col gap-1">
            {failed ? (
              <div className="flex flex-wrap items-center gap-2">
                <Text tone="muted" role="status">
                  Messages could not be loaded.
                </Text>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setVersion((current) => current + 1);
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : group && people.length > 0 && thread.length === 0 && pending === null ? (
              <EmptyGroup group={group} pets={pets} viewerId={viewerId} />
            ) : holder && thread.length === 0 && pending === null ? (
              <Text tone="muted" role="status">
                {group?.pets.length === 0
                  ? 'Only you are here. Add people from Edit group chat.'
                  : 'No messages yet. Write the first one below.'}
              </Text>
            ) : null}
            {earlier ? (
              <ChatMessage
                root={root}
                item={earlier}
                mine={readMessage(earlier)?.author.id === viewerId}
                first
                unread={false}
                group={group}
                pets={pets}
              />
            ) : null}
            {older ? (
              <Text variant="note" tone="muted">
                Only the newest {MAX_MESSAGES} messages are shown.
              </Text>
            ) : null}
            {thread.map((item, index) => {
              const message = readMessage(item);
              const prior = thread[index - 1];
              const before = prior ? readMessage(prior) : null;
              const dayStart =
                !prior ||
                new Date(prior.createdAt).toDateString() !==
                  new Date(item.createdAt).toDateString();
              const first =
                dayStart ||
                before?.author.id !== message?.author.id ||
                before?.author.via !== message?.author.via ||
                new Date(item.createdAt).getTime() - new Date(prior.createdAt).getTime() > GROUP_MS;
              return (
                <div key={item.id} className="flex flex-col gap-1">
                  {dayStart ? <DayDivider label={chatDay(new Date(item.createdAt))} /> : null}
                  <ChatMessage
                    root={root}
                    item={item}
                    mine={message?.author.kind === 'person' && message.author.id === viewerId}
                    first={first}
                    unread={unread.has(item.id)}
                    group={group}
                    pets={pets}
                  />
                  {message?.to.some((entry) => entry.kind === 'pet') ? (
                    <PetTurns
                      rows={turns.get(item.id) ?? []}
                      refresh={() => {
                        setVersion((current) => current + 1);
                      }}
                      item={item}
                      pets={pets}
                      onStarted={startPolling}
                      onWorking={onWorking}
                    />
                  ) : null}
                </div>
              );
            })}
            {missing && !earlier ? (
              <Text role="status" variant="note" tone="muted">
                {previous.state.status === 'loading'
                  ? 'Finding message…'
                  : 'The linked message is unavailable.'}
              </Text>
            ) : null}
            {pending === null ? null : (
              <div className="mt-3 flex flex-col items-end gap-1" role="status">
                <Text className={`max-w-[85%] whitespace-pre-wrap ${chatBubble(true)}`}>
                  {pending}
                </Text>
                <Text variant="caption" tone="muted">
                  Sending…
                </Text>
              </div>
            )}
          </div>
        </div>
        {showJump ? <JumpToLatest onJump={showLatest} /> : null}
      </div>
      <footer ref={footer} className={`${chatGutter} shrink-0 pb-4 pt-2`}>
        <div className="mx-auto w-full max-w-3xl">
          <MessageComposer
            workspaceId={root.workspaceId}
            parentId={holder ? (thread[0]?.id ?? root.id) : root.id}
            label="Message"
            draft={holder ? draft : undefined}
            groupName={holder ? root.title : undefined}
            focusOnMount={holder && !onBackToChats}
            replyTo={participants}
            petProfiles={pets}
            modelScopeId={root.id}
            discussByDefault={participants.filter((entry) => entry.kind === 'pet').length >= 2}
            onPending={(body) => {
              if (body) showLatest();
              setPending(body);
            }}
            onPosted={(posted, addressedPet) => {
              setSent((current) => [...current, posted]);
              if (addressedPet) startPolling();
              else setVersion((current) => current + 1);
            }}
          />
        </div>
      </footer>
    </div>
  );
}

/**
 * A message and the thread under it, as a chat. Opening it marks the notices that point at it read, which is
 * the only read state: a recipient's own, and the sender never sees it.
 */
interface MessageViewProps {
  readonly itemId: string;
  readonly hasUnread?: boolean;
  readonly groupListed?: boolean;
  readonly connectedPetIds?: readonly string[];
  readonly onRead?: (() => void) | undefined;
  readonly onBackToChats?: (() => void) | undefined;
}
export function MessageView(props: MessageViewProps): ReactNode {
  return (
    <ChatProductivity>
      <MessageScreen key={props.itemId} {...props} />
    </ChatProductivity>
  );
}

function MessageScreen({
  itemId,
  onBackToChats,
  hasUnread = false,
  groupListed = false,
  connectedPetIds,
  onRead,
}: MessageViewProps): ReactNode {
  const client = useApiClient();
  const [seed, setSeed] = useState<MessageThread | Unavailable | 'loading' | 'retryable'>(
    'loading',
  );
  const actions = useChatActions();
  const [viewerId, setViewerId] = useState<string | null>(actions?.viewerId ?? null);
  const drafts = useChatDrafts();
  const forgetGroup = useEffectEvent(() => {
    drafts.forThread(`group:${itemId}`).clear();
  });
  const [petProfiles, setPetProfiles] = useState<readonly PetProfile[]>([]);

  // Who "mine" is, and the viewer's pets' looks. Both are conveniences: without them every message sits left.
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    client
      .query(principalResource.currentPrincipal(), options)
      .then((me) => {
        if (!controller.signal.aborted && typeof me.id === 'string') setViewerId(me.id);
      })
      .catch(() => undefined);
    client
      .query(petsResource.settings(), options)
      .then((saved) => {
        if (!controller.signal.aborted && Array.isArray(saved.settings.profiles))
          setPetProfiles(saved.settings.profiles);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [client]);

  // An invitation may arrive while an unavailable link is open. The row is a
  // reason to ask Core again, never permission to render a cached thread.
  const inChats = Boolean(onBackToChats);
  const loadThread = seed === 'loading' || (seed === 'missing-chat' && groupListed);
  useEffect(() => {
    if (!loadThread) return;
    const controller = new AbortController();
    client
      .query(navigation.messageThread(itemId), { signal: controller.signal, forceRefresh: true })
      .then((value) => {
        if (controller.signal.aborted) return;
        setSeed(value);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (accessDenied(reason)) forgetGroup();
        setSeed(
          accessDenied(reason) ? (inChats ? 'missing-chat' : 'missing-message') : 'retryable',
        );
      });
    return () => {
      controller.abort();
    };
  }, [client, itemId, inChats, loadThread]);

  if (seed === 'loading')
    return (
      <>
        {onBackToChats ? <ChatBack onBack={onBackToChats} /> : null}
        <Skeleton shape="block" />
      </>
    );
  if (typeof seed === 'string')
    return (
      <UnavailableThread
        group={seed === 'missing-chat'}
        onBackToChats={onBackToChats}
        onRetry={
          seed === 'retryable'
            ? () => {
                setSeed('loading');
              }
            : undefined
        }
      />
    );
  return (
    <Chat
      onBackToChats={onBackToChats}
      onDenied={setSeed}
      seed={seed}
      hasUnread={hasUnread}
      connectedPetIds={connectedPetIds}
      onRead={onRead}
      viewerId={viewerId}
      pets={petProfiles}
    />
  );
}
