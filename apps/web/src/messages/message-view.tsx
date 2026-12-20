import {
  isNixApiError,
  messages,
  navigation,
  type MessageThread,
  notifications,
  pets as petsResource,
  principal as principalResource,
  readGroupChat,
  readMessage,
  type Item,
  type Message,
  type MessageAddressee,
  type MessagePetState,
  type PetConnection,
  type PetProfile,
} from '@nix/api-client';
import { Button, Skeleton, Text, focusRing, initialsOf } from '@nix/ui';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';

import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { ChatSkills } from '@nix/web-pets/pets/chat/chat-skills';
import { PetDiagnostics } from '@nix/web-pets/pets/chat/pet-diagnostics';
import { NewGroupChatLink } from '@nix/web-pets/pets/chat/new-group-chat-link';
import { PetMessageText } from '@nix/web-pets/pets/pet-message-text';

import { GroupChatEditor } from './group-chat-editor';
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

const replyFooters = new Set<HTMLElement>();

function publishReplyClearance(): void {
  let clearance = 0;
  for (const footer of replyFooters) {
    const rect = footer.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0)
      clearance = Math.max(clearance, window.innerHeight - rect.top);
  }
  const style = document.documentElement.style;
  const property = '--message-composer-clearance';
  const next = clearance > 0 ? `${String(clearance)}px` : '';
  if (style.getPropertyValue(property) === next) return;
  if (next === '') style.removeProperty(property);
  else style.setProperty(property, next);
  window.dispatchEvent(new Event('nix-message-composer-resized'));
}

type MessageRow = Pick<Item, 'id' | 'type' | 'createdAt' | 'workspaceId' | 'properties'>;
interface ThreadState {
  readonly rows: readonly MessageRow[];
  readonly failed: boolean;
  readonly older: boolean;
  readonly denied: boolean;
  readonly turns: ReadonlyMap<string, readonly MessagePetState[]>;
}
const deniedThread: ThreadState = {
  rows: [],
  failed: false,
  older: false,
  denied: true,
  turns: new Map(),
};

function threadState(data: MessageThread): ThreadState {
  return {
    failed: false,
    denied: false,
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
function useThread(seed: MessageThread, version: number, shouldPoll: () => boolean) {
  const client = useApiClient();
  const [thread, setThread] = useState(() => threadState(seed));
  const { denied } = thread;
  useEffect(() => {
    if (denied) return;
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
          setThread(
            value.root.id === seed.root.id && value.root.workspaceId === seed.root.workspaceId
              ? threadState(value)
              : deniedThread,
          );
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (isNixApiError(reason) && [401, 403, 404, 423].includes(reason.status ?? 0)) {
          setThread(deniedThread);
          return;
        }
        setThread((current) => ({ ...current, failed: true }));
      } finally {
        busy = false;
      }
    };
    if (version > 0) void load();
    const timer = setInterval(() => {
      if (shouldPoll()) void load();
    }, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [client, denied, version, shouldPoll, seed]);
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

/** Initials on a colour the author keeps, from the chart palette so it follows the theme. */
const COLOURS = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
] as const;

function colourOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 997;
  return COLOURS[hash % COLOURS.length] ?? COLOURS[0];
}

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
}: {
  readonly author: Message['author'];
  readonly pets: readonly PetProfile[];
}): ReactNode {
  if (author.kind === 'pet') {
    return (
      <span className="flex size-10 shrink-0 items-center justify-center" aria-hidden="true">
        <PetAvatar {...appearanceOf(pets, author.id)} label={author.name} size="header" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex size-10 shrink-0 select-none items-center justify-center rounded-full text-sm font-medium uppercase text-background ${colourOf(author.id)}`}
    >
      {initialsOf(author.name)}
    </span>
  );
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
  item,
  mine,
  first,
  unread,
  pets,
}: {
  readonly item: MessageRow;
  readonly mine: boolean;
  readonly first: boolean;
  readonly unread: boolean;
  readonly pets: readonly PetProfile[];
}): ReactNode {
  const message = readMessage(item);
  if (message === null) return <Text tone="muted">This message cannot be shown.</Text>;
  const created = new Date(item.createdAt);
  return (
    <article
      className={`flex gap-2 ${mine ? 'flex-row-reverse' : ''} ${first ? 'mt-3' : ''}`}
      aria-label={`Message from ${message.author.name}`}
    >
      {first ? (
        <ChatAvatar author={message.author} pets={pets} />
      ) : (
        <span className="size-10 shrink-0" />
      )}
      <div
        className={`flex min-w-0 max-w-[85%] flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}
      >
        {first ? (
          <Text variant="caption" tone="muted">
            <strong className="text-foreground">{mine ? 'You' : message.author.name}</strong>
            {message.author.via ? ` via ${message.author.via}` : ''}
            {message.to.length > 0 ? ` to ${message.to.map((entry) => entry.name).join(', ')}` : ''}
            {' · '}
            <time dateTime={item.createdAt} title={created.toLocaleString()}>
              {formatRelativeTime(created)}
            </time>
            {unread ? ' · New' : ''}
          </Text>
        ) : null}
        <div
          className={`min-w-0 rounded-2xl px-3 py-2 ${
            mine ? 'rounded-br-sm bg-accent-fill/15' : 'rounded-bl-sm bg-surface'
          }`}
        >
          <PetMessageText text={message.text} workspaceId={item.workspaceId} generatedUi={false} />
        </div>
      </div>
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

/**
 * The thread as one chronological column. `root` is the thread's first message, and replies post under it; or it is
 * a group chat item, which holds the messages itself: the first message posts under the chat, the rest under that one.
 */
function Chat({
  seed,
  unread,
  viewerId,
  pets,
}: {
  readonly seed: MessageThread;
  readonly unread: ReadonlySet<string>;
  readonly viewerId: string | null;
  readonly pets: readonly PetProfile[];
}): ReactNode {
  const [root, setRoot] = useState(seed.root);
  const holder = root.type === 'chat';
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
  const { rows: replies, turns, denied, failed, older } = useThread(seed, version, shouldPoll);
  // What was just sent shows at once: the text while it travels, then the message until the re-read holds it.
  const [pending, setPending] = useState<string | null>(null);
  const [sent, setSent] = useState<readonly Item[]>([]);
  const thread = useMemo(() => {
    const read = holder ? replies : [root, ...replies];
    return [...read, ...sent.filter((item) => !read.some((row) => row.id === item.id))];
  }, [holder, root, replies, sent]);
  // A group chat addresses its own pets in every message; anyone else who joined the thread is added.
  const participants = useMemo(() => {
    const own = new Set(pets.map((pet) => pet.id));
    const fixed: MessageAddressee[] = (readGroupChat(root)?.pets ?? [])
      .filter((pet) => own.has(pet.id))
      .map((pet) => ({ id: pet.id, name: pet.name, kind: 'pet' }));
    return [
      ...fixed,
      ...chatParticipants(thread, viewerId, pets).filter(
        (entry) => !fixed.some((pet) => pet.id === entry.id),
      ),
    ];
  }, [root, thread, viewerId, pets]);
  const aiConfigured = useAiConfigured();
  const newGroupChat = aiConfigured && pets.length > 0;
  const end = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = footer.current;
    if (!node) return;
    replyFooters.add(node);
    const measure = (): void => {
      publishReplyClearance();
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    if (node.parentElement) observer?.observe(node.parentElement);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    window.addEventListener('nix-mobile-nav-resized', measure);
    measure();
    return () => {
      replyFooters.delete(node);
      observer?.disconnect();
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      window.removeEventListener('nix-mobile-nav-resized', measure);
      measure();
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [thread.length, pending]);
  const startPolling = (): void => {
    setVersion((current) => current + 1);
    pollUntilRef.current = Date.now() + POLL_FOR_MS;
  };

  if (denied) return <Text tone="muted">This message is unavailable.</Text>;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {holder || newGroupChat ? (
        <div className="flex justify-end gap-1 border-b border-divider px-3">
          {holder ? <GroupChatEditor chat={root} pets={pets} onChanged={setRoot} /> : null}
          {newGroupChat ? <NewGroupChatLink workspaceId={root.workspaceId} /> : null}
        </div>
      ) : null}
      {/* Skills belong to the item that holds the thread (a group chat is its own holder); a thread with no holder has nowhere to keep them. */}
      {holder || root.parentId ? (
        <div className="border-b border-divider">
          <ChatSkills
            itemId={holder ? root.id : (root.parentId ?? '')}
            workspaceId={root.workspaceId}
          />
        </div>
      ) : null}
      <div
        role="log"
        aria-label="Conversation"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3 md:px-8"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-1">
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
          ) : holder && thread.length === 0 && pending === null ? (
            <Text tone="muted" role="status">
              No messages yet. Write the first one below.
            </Text>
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
            const first =
              prior === undefined ||
              before?.author.id !== message?.author.id ||
              before?.author.via !== message?.author.via ||
              new Date(item.createdAt).getTime() - new Date(prior.createdAt).getTime() > GROUP_MS;
            return (
              <div key={item.id} className="flex flex-col gap-1">
                <ChatMessage
                  item={item}
                  mine={message?.author.kind === 'person' && message.author.id === viewerId}
                  first={first}
                  unread={unread.has(item.id)}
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
          {pending === null ? null : (
            <div className="mt-3 flex flex-col items-end gap-1 pr-12" role="status">
              <Text className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-accent-fill/15 px-3 py-2">
                {pending}
              </Text>
              <Text variant="caption" tone="muted">
                Sending…
              </Text>
            </div>
          )}
          <div ref={end} />
        </div>
      </div>
      <footer ref={footer} className="shrink-0 border-t border-divider px-4 py-3 md:px-8">
        <div className="mx-auto w-full max-w-3xl">
          <MessageComposer
            workspaceId={root.workspaceId}
            parentId={holder ? (thread[0]?.id ?? root.id) : root.id}
            label="Message"
            focusOnMount={holder}
            replyTo={participants}
            petProfiles={pets}
            modelScopeId={root.id}
            discussByDefault={participants.filter((entry) => entry.kind === 'pet').length >= 2}
            onPending={setPending}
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
export function MessageView({ itemId }: { readonly itemId: string }): ReactNode {
  return <MessageScreen key={itemId} itemId={itemId} />;
}

function MessageScreen({ itemId }: { readonly itemId: string }): ReactNode {
  const client = useApiClient();
  const [seed, setSeed] = useState<MessageThread | null | undefined>(undefined);
  const [retry, setRetry] = useState(0);
  const [retryable, setRetryable] = useState(false);
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  const marked = useRef(false);
  const [viewerId, setViewerId] = useState<string | null>(null);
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

  useEffect(() => {
    const controller = new AbortController();
    marked.current = false;
    client
      .query(navigation.messageThread(itemId), { signal: controller.signal, forceRefresh: true })
      .then((value) => {
        if (controller.signal.aborted) return;
        setSeed(value);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setRetryable(!isNixApiError(reason) || ![401, 403, 404, 423].includes(reason.status ?? 0));
        setSeed(null);
      });
    return () => {
      controller.abort();
    };
  }, [client, itemId, retry]);

  useEffect(() => {
    if (marked.current || !seed) return;
    marked.current = true;
    void (async () => {
      try {
        const page = await client.query(notifications.list({ unreadOnly: true }), {
          forceRefresh: true,
        });
        const mine = page.items.filter(
          (entry) => entry.kind === 'message' && entry.itemId === itemId,
        );
        if (mine.length === 0) return;
        setUnread(new Set([itemId]));
        for (const entry of mine) await client.execute(notifications.markRead(entry.id));
      } catch {
        // Read state is a convenience; the message still shows.
      }
    })();
  }, [client, seed, itemId]);

  if (seed === undefined) return <Skeleton shape="block" />;
  if (seed === null && retryable)
    return (
      <div role="status">
        Messages could not be loaded.
        <Button
          variant="secondary"
          onClick={() => {
            setSeed(undefined);
            setRetry((value) => value + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  if (seed === null) return <Text tone="muted">This message is unavailable.</Text>;
  return <Chat seed={seed} unread={unread} viewerId={viewerId} pets={petProfiles} />;
}
