import {
  LinkedMessage,
  useChatReadingPosition,
  useLinkedMessage,
} from '@nix/web-foundation/layout/chat-message-actions';
import { MessageActions } from './chat-productivity';
import { DraftLinks, SharedMessage, withLinks } from './shared-item';
import { ChatBack, JumpToLatest, PersonAvatar, DayDivider, chatDay } from './chat-details';
import { fileKindLabel, formatBytes } from '@nix/web-collections/items/file-facts';
import { formatTime } from '@nix/web-foundation/lib/date-format';
import { useCacheInvalidation } from '@nix/web-platform/api/use-cache-invalidation';
import { directMessages, files, objectCapabilityUrl, type DirectAttachment } from '@nix/api-client';
import { Button, Icon, Text, Textarea } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import {
  chatBubble,
  chatCanvas,
  chatComposerSurface,
  chatHeader,
  chatInput,
  chatAction,
  revealPastedText,
  chatGutter,
  useFollowChatResize,
} from '@nix/web-foundation/layout/chat-surface';
import {
  ArrowUp,
  Check,
  Download,
  FileText,
  LoaderCircle,
  LockKeyhole,
  Paperclip,
  X,
} from 'lucide-react';
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

import { useLoad } from './use-load';
import type { DirectDraft, DraftFile } from './use-direct-drafts';

const maximumAttachments = 8;
const refreshMs = 5000;

/** Refreshing moves the newest page forward. Keep its contiguous prefix and files, even
 * when an older request resolves after the refresh. After a longer gap the new cursor wins. */
function joinHistory(
  earlier: directMessages.DirectMessagePage,
  latest: directMessages.DirectMessagePage,
): directMessages.DirectMessagePage {
  const from = latest.before;
  const last = earlier.items.at(-1);
  if (from == null || !last || last.position + 1 < from) return latest;
  const prefix = earlier.items.filter((message) => message.position < from);
  if (prefix.length === 0) return latest;
  const ids = new Set(prefix.map((message) => message.id));
  return {
    ...latest,
    before: earlier.before,
    items: [...prefix, ...latest.items],
    attachments: [
      ...earlier.attachments.filter((file) => ids.has(file.messageId)),
      ...latest.attachments,
    ],
  };
}

/** Keep balanced path segments such as /Release_(mobile) and leave prose outside the link. */
function linkText(candidate: string): string {
  let parentheses = 0;
  let brackets = 0;
  for (const char of candidate) {
    if (char === '(') parentheses++;
    if (char === ')') parentheses--;
    if (char === '[') brackets++;
    if (char === ']') brackets--;
  }
  let end = candidate.length;
  while (end > 0) {
    const char = candidate.charAt(end - 1);
    if (char === ')' && parentheses < 0) parentheses++;
    else if (char === ']' && brackets < 0) brackets++;
    else if (!".,!?;:…’”»'".includes(char)) break;
    end--;
  }
  return candidate.slice(0, end);
}

function textWithLinks(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
    const value = linkText(match[0]);
    const index = match.index;
    const url = URL.canParse(value) ? new URL(value) : null;
    if (url === null) continue;
    parts.push(text.slice(start, index));
    parts.push(
      <a
        key={index}
        className="font-semibold text-current underline underline-offset-2 hover:decoration-2"
        href={url.href}
        target="_blank"
        rel="noreferrer"
      >
        {value}
      </a>,
    );
    start = index + value.length;
  }
  parts.push(text.slice(start));
  return parts;
}

function AttachmentCard({
  workspace,
  id,
  attachment,
}: {
  readonly workspace: string;
  readonly id: string;
  readonly attachment: DirectAttachment;
}): ReactElement {
  const client = useApiClient();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function download(): Promise<void> {
    setFailed(false);
    setBusy(true);
    try {
      const result = await client.query(directMessages.download(workspace, id, attachment.id), {
        forceRefresh: true,
      });
      if (!result.url) throw new Error('The file is unavailable.');
      window.location.assign(objectCapabilityUrl(result.url));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0">
      <Button
        variant="secondary"
        aria-label={`Download ${attachment.name}`}
        title={`Download ${attachment.name}`}
        className="h-auto min-h-(--control-lg) w-full min-w-0 justify-start gap-3 rounded-md border-0 bg-background/65 px-3 py-2 text-left hover:bg-background active:bg-surface"
        disabled={busy}
        onClick={() => void download()}
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-accent/15 text-accent-text">
          <Icon icon={FileText} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <Text as="span" variant="bodySmall" className="font-semibold" truncate>
            {attachment.name}
          </Text>
          <Text as="span" variant="note" tone="muted">
            {fileKindLabel(attachment.name, attachment.mediaType)} · {formatBytes(attachment.bytes)}
          </Text>
        </span>
        <Icon icon={busy ? LoaderCircle : Download} size="sm" />
      </Button>
      {failed ? (
        <Text role="alert" className="text-danger" variant="note">
          Could not download this file.
        </Text>
      ) : null}
    </div>
  );
}

function DirectTurn({
  id,
  label,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  const { ref, highlight } = useLinkedMessage<HTMLElement>(id);
  return (
    <article
      ref={ref}
      aria-label={label}
      className={`group/turn flex min-w-0 shrink-0 flex-col gap-1 ${highlight}`}
    >
      {children}
    </article>
  );
}

export function DirectThread({
  linkedPosition,
  workspace,
  id,
  back,
  onActivity,
  composer,
}: {
  readonly workspace: string;
  readonly id: string;
  readonly back: () => void;
  readonly onActivity: () => void;
  readonly composer: DirectDraft;
  readonly linkedPosition?: number;
}): ReactElement {
  const client = useApiClient();
  const [unreadPosition, setUnreadPosition] = useState<number>();
  const thread = useLoad(
    id,
    async (api, signal) => {
      const result = await api.query(directMessages.read(workspace, id), {
        signal,
        forceRefresh: true,
      });
      const firstUnread = result.items.find(
        (message) => !message.mine && message.position > result.conversation.readPosition,
      );
      if (!signal.aborted && firstUnread !== undefined) {
        setUnreadPosition((position) => position ?? firstUnread.position);
      }
      return result;
    },
    { merge: joinHistory, keepOnDisconnect: true },
  );
  useCacheInvalidation(
    (prefix) => prefix[0] === 'directMessages' && prefix[1] === workspace,
    () => {
      if (!document.hidden) thread.reload();
    },
  );
  const refreshThread = useEffectEvent(() => {
    if (!document.hidden) thread.reload();
  });
  const [paging, setPaging] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState(false);
  const {
    value: { text: draft, attachments, links, busy, error, retry },
    update,
    uploads,
  } = composer;
  function setError(message: string): void {
    update((current) => ({ ...current, error: message }));
  }
  function setAttachments(change: (files: readonly DraftFile[]) => readonly DraftFile[]): void {
    update((current) => ({ ...current, attachments: change(current.attachments) }));
  }
  const fileInput = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scrollAnchor = useRef<{ height: number; top: number } | null>(null);
  const page = thread.state.status === 'ready' ? thread.state.data : null;

  const linked = use(LinkedMessage);
  const missing =
    page && linked && !page.items.some((entry) => entry.id === linked) ? linked : null;
  const earlierLink = useLoad(
    `linked:${id}:${missing ?? ''}:${String(linkedPosition)}`,
    async (api, signal) => {
      if (
        !missing ||
        !linkedPosition ||
        !Number.isSafeInteger(linkedPosition) ||
        linkedPosition < 1 ||
        linkedPosition >= Number.MAX_SAFE_INTEGER
      )
        return null;
      const earlier = await api.query(directMessages.read(workspace, id, linkedPosition + 1), {
        signal,
        forceRefresh: true,
      });
      const entry = earlier.items.find(
        (row) => row.id === missing && row.position === linkedPosition,
      );
      return entry
        ? { entry, files: earlier.attachments.filter((file) => file.messageId === missing) }
        : null;
    },
  );
  const earlier = missing && earlierLink.state.status === 'ready' ? earlierLink.state.data : null;
  const loaded = page !== null;
  const { following, atLatest, onScroll, showJump, showLatest } = useChatReadingPosition(
    log,
    loaded && (!missing || earlierLink.state.status !== 'loading'),
  );
  const latest = page?.items.at(-1)?.position;
  const unread = page?.conversation.unread ?? 0;
  const acknowledged = useRef(0);
  const before = page?.before;

  useEffect(() => {
    const refresh = () => {
      refreshThread();
    };
    const timer = window.setInterval(refresh, refreshMs);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  useLayoutEffect(() => {
    const viewport = log.current;
    if (!viewport) return;
    if (scrollAnchor.current) {
      const anchor = scrollAnchor.current;
      viewport.scrollTop = anchor.top + viewport.scrollHeight - anchor.height;
      scrollAnchor.current = null;
    } else if (following.current) viewport.scrollTop = viewport.scrollHeight;
  }, [latest, before, draft, attachments.length, links.length, following]);

  useFollowChatResize(log, following, loaded);

  function acknowledge(position: number): void {
    if (acknowledged.current >= position) return;
    acknowledged.current = position;
    setReadError(false);
    void client
      .execute(directMessages.markRead(workspace, id, position))
      .then(() => {
        onActivity();
      })
      .catch(() => {
        acknowledged.current = 0;
        setReadError(true);
      });
  }

  useEffect(() => {
    if (!atLatest || latest === undefined || unread === 0 || readError || document.hidden) return;
    acknowledge(latest);
  });

  async function loadEarlier(): Promise<void> {
    if (before == null || paging) return;
    setPaging(true);
    setError('');
    try {
      const earlier = await client.query(directMessages.read(workspace, id, before), {
        forceRefresh: true,
      });
      const viewport = log.current;
      if (viewport)
        scrollAnchor.current = { height: viewport.scrollHeight, top: viewport.scrollTop };
      thread.update((current) => joinHistory(earlier, current));
    } catch {
      setError('Earlier messages could not be loaded.');
    } finally {
      setPaging(false);
    }
  }

  async function stage(entry: DraftFile): Promise<void> {
    const controller = new AbortController();
    uploads.current.set(entry.key, controller);
    const { signal } = controller;
    try {
      const started = await client.execute(
        directMessages.startAttachment(workspace, id, entry.file, entry.key),
        { signal },
      );
      await files.putUploadCapability(started.url ?? null, entry.file, signal);
      await client.execute(directMessages.completeAttachment(workspace, id, started.id), {
        signal,
      });
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const status = await client.query(
          directMessages.attachmentStatus(workspace, id, started.id),
          { signal, forceRefresh: true },
        );
        if (status.status === 'ready') {
          setAttachments((items) =>
            items.map((item) =>
              item.key === entry.key ? { ...item, upload: started.id, state: 'ready' } : item,
            ),
          );
          return;
        }
        if (status.status !== 'pending') break;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1500));
        if (signal.aborted) return;
      }
      throw new Error('The attachment could not be prepared.');
    } catch {
      if (!signal.aborted)
        setAttachments((items) =>
          items.map((item) => (item.key === entry.key ? { ...item, state: 'failed' } : item)),
        );
    } finally {
      uploads.current.delete(entry.key);
    }
  }

  function addFiles(incoming: FileList | readonly File[]): void {
    if (busy) return;
    const selected = Array.from(incoming);
    const available = maximumAttachments - attachments.length;
    setError(selected.length > available ? 'A message can include up to eight files.' : '');
    const added = selected.slice(0, available).map((file): DraftFile => ({
      key: crypto.randomUUID(),
      file,
      upload: null,
      state: 'uploading',
    }));
    setAttachments((items) => [...items, ...added]);
    for (const entry of added) void stage(entry);
  }

  function retryUpload(entry: DraftFile): void {
    const next: DraftFile = {
      ...entry,
      key: crypto.randomUUID(),
      upload: null,
      state: 'uploading',
    };
    setAttachments((items) => items.map((item) => (item.key === entry.key ? next : item)));
    void stage(next);
  }

  function remove(key: string): void {
    uploads.current.get(key)?.abort();
    setAttachments((items) => items.filter((item) => item.key !== key));
  }

  const canSend =
    !busy &&
    (draft.trim() !== '' || attachments.length > 0 || links.length > 0) &&
    attachments.every((entry) => entry.state === 'ready');

  async function send(): Promise<void> {
    if (!canSend) return;
    const text = withLinks(draft, workspace, links);
    const ready = attachments.flatMap((entry) => entry.upload ?? []);
    const key = ready.join(',');
    const messageId =
      retry?.text === text && retry.uploads === key ? retry.id : crypto.randomUUID();
    update((current) => ({
      ...current,
      busy: true,
      error: '',
      retry: { text, uploads: key, id: messageId },
    }));
    try {
      await client.execute(
        directMessages.send(workspace, id, { id: messageId, text, attachments: ready }),
      );
      showLatest();
      setUnreadPosition(undefined);
      // Another item can be shared into this thread while the previous send is in flight.
      update((current) => ({
        ...current,
        busy: false,
        text: '',
        retry: null,
        attachments: [],
        links: current.links.filter((entry) => !links.includes(entry)),
      }));
      thread.reload();
      onActivity();
    } catch {
      update((current) => ({
        ...current,
        busy: false,
        error: 'Could not send the message. Your draft is still here.',
      }));
    } finally {
      input.current?.focus({ preventScroll: true });
    }
  }

  if (page === null) {
    const failed = thread.state.status === 'error';
    return (
      <section className="min-w-0 flex-1 p-4">
        <Button variant="secondary" onClick={back}>
          Back to chats
        </Button>
        <Text role={failed ? 'alert' : 'status'} className="mt-3">
          {failed ? 'This conversation could not be opened.' : 'Loading conversation…'}
        </Text>
        {failed ? (
          <Button variant="secondary" onClick={thread.reload}>
            Try again
          </Button>
        ) : null}
      </section>
    );
  }

  const name = page.conversation.otherName;
  const personId = page.conversation.otherId;
  const allMessages = earlier ? [earlier.entry, ...page.items] : page.items;
  const filesByMessage = new Map<string, DirectAttachment[]>();
  for (const file of earlier ? [...earlier.files, ...page.attachments] : page.attachments) {
    const list = filesByMessage.get(file.messageId) ?? [];
    list.push(file);
    filesByMessage.set(file.messageId, list);
  }
  return (
    <section
      aria-label={`Conversation with ${name}`}
      className={`${chatCanvas} @container relative flex min-h-0 min-w-0 flex-1 flex-col`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
        setDragging(!busy);
      }}
      onDragLeave={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        addFiles(event.dataTransfer.files);
      }}
    >
      {dragging ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-3 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-accent bg-surface-raised/95 px-4 text-center"
        >
          <Icon icon={Paperclip} />
          <Text variant="h4">Drop files to attach</Text>
          <Text variant="bodySmall" tone="muted">
            Review them before sending to {name}.
          </Text>
        </div>
      ) : null}
      <header className={chatHeader}>
        <ChatBack onBack={back} />
        <PersonAvatar id={personId} name={name} />
        <div className="flex min-w-0 flex-col">
          <Text as="h2" variant="h4" title={name} truncate>
            {name}
          </Text>
          <Text
            as="span"
            role="status"
            variant="note"
            tone="muted"
            className="inline-flex items-center gap-1"
          >
            <Icon icon={LockKeyhole} size="sm" />
            {thread.state.status === 'ready' && thread.state.reconnecting
              ? 'Reconnecting…'
              : 'Private conversation'}
          </Text>
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={log}
          role="log"
          aria-label="Messages"
          className={`${chatGutter} min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pt-4 pb-2 @lg:pb-4`}
          onScroll={onScroll}
        >
          <div className="mx-auto flex min-h-full min-w-0 w-full max-w-3xl flex-col gap-1.5">
            {before == null ? null : (
              <Button
                variant="secondary"
                className="shrink-0 self-center"
                disabled={paging}
                onClick={() => void loadEarlier()}
              >
                {paging ? 'Loading…' : 'Load earlier messages'}
              </Button>
            )}
            {allMessages.length === 0 ? (
              <div className="my-auto flex flex-col items-center gap-2 py-4 text-center">
                <PersonAvatar name={name} id={personId} />
                <Text variant="h4">{name}</Text>
                <Text variant="bodySmall" tone="muted">
                  Only the two of you can read messages here.
                </Text>
              </div>
            ) : null}
            {allMessages.map((message, index) => {
              const created = new Date(message.createdAt);
              const previous = allMessages[index - 1];
              const next = allMessages[index + 1];
              const dayStart =
                !previous || new Date(previous.createdAt).toDateString() !== created.toDateString();
              const grouped =
                next?.mine === message.mine &&
                next.position !== unreadPosition &&
                new Date(next.createdAt).getTime() - created.getTime() < 5 * 60_000 &&
                new Date(next.createdAt).toDateString() === created.toDateString();
              const attached = filesByMessage.get(message.id) ?? [];
              return (
                <DirectTurn key={message.id} id={message.id} label={message.mine ? 'You' : name}>
                  {dayStart ? <DayDivider label={chatDay(created)} /> : null}
                  {message.position === unreadPosition ? (
                    <DayDivider label="New messages" unread />
                  ) : null}
                  <div
                    className={`flex min-w-0 items-end gap-2 ${message.mine ? 'justify-end' : ''}`}
                  >
                    {!message.mine ? (
                      grouped ? (
                        <span className="size-9 shrink-0" />
                      ) : (
                        <PersonAvatar name={name} id={personId} small />
                      )
                    ) : null}
                    <div
                      title={created.toLocaleString()}
                      className={`${chatBubble(message.mine)} flex min-w-0 w-fit max-w-[86%] flex-col gap-2 @lg:max-w-[78%]`}
                    >
                      {message.text === '' ? null : (
                        <SharedMessage
                          workspace={workspace}
                          text={message.text}
                          renderText={(text) => (
                            <Text className="whitespace-pre-wrap wrap-anywhere">
                              {textWithLinks(text)}
                            </Text>
                          )}
                        />
                      )}
                      {attached.map((file) => (
                        <AttachmentCard
                          key={file.id}
                          workspace={workspace}
                          id={id}
                          attachment={file}
                        />
                      ))}
                    </div>
                    <MessageActions
                      target={{
                        workspaceId: workspace,
                        kind: 'direct',
                        conversationId: id,
                        messageId: message.id,
                      }}
                      position={message.position}
                      text={message.text}
                      author={message.mine ? 'You' : name}
                      beforeBubble={message.mine}
                    />
                  </div>
                  <time
                    className={
                      grouped
                        ? 'sr-only'
                        : `flex items-center gap-1 text-muted ${next ? 'mb-2' : ''} ${message.mine ? 'self-end pr-1' : 'pl-12'}`
                    }
                    dateTime={message.createdAt}
                    title={created.toLocaleString()}
                  >
                    <Text as="span" variant="caption" tone="muted" className="tabular-nums">
                      {formatTime(created)}
                    </Text>
                    {message.mine ? <Icon icon={Check} label="Sent" size="sm" /> : null}
                  </time>
                  {earlier?.entry.id === message.id ? <DayDivider label="Recent messages" /> : null}
                </DirectTurn>
              );
            })}
            {missing && !earlier ? (
              <Text role="status" variant="note" tone="muted">
                {earlierLink.state.status === 'loading'
                  ? 'Finding message…'
                  : 'The linked message is unavailable.'}
              </Text>
            ) : null}
          </div>
        </div>
        {showJump ? <JumpToLatest onJump={showLatest} unread={unread} /> : null}
      </div>
      <div className={`${chatGutter} shrink-0 pb-4 pt-2`}>
        <form
          className={`${chatComposerSurface} mx-auto flex min-w-0 w-full max-w-3xl flex-col gap-2 p-2`}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          {readError ? (
            <Text role="status" tone="muted" variant="note">
              Could not update unread status.{' '}
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  if (latest !== undefined) acknowledge(latest);
                }}
              >
                Try again
              </Button>
            </Text>
          ) : null}
          {error === '' ? null : (
            <Text role="alert" className="text-danger" variant="note">
              {error}
            </Text>
          )}
          <DraftLinks draft={composer} recipient={personId} />
          {attachments.length === 0 ? null : (
            <ul
              className="flex max-h-32 min-w-0 flex-wrap gap-2 overflow-y-auto"
              aria-label="Attachments"
              aria-live="polite"
            >
              {attachments.map((entry) => (
                <li
                  key={entry.key}
                  className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-view-row pl-2"
                >
                  <Icon
                    icon={entry.state === 'uploading' ? LoaderCircle : FileText}
                    size="sm"
                    className={entry.state === 'uploading' ? 'motion-safe:animate-spin' : ''}
                  />
                  <span className="flex min-w-0 flex-col py-1">
                    <Text
                      as="span"
                      variant="bodySmall"
                      className="font-semibold"
                      title={entry.file.name}
                      truncate
                    >
                      {entry.file.name}
                    </Text>
                    <Text as="span" variant="caption" tone="muted">
                      {formatBytes(entry.file.size)} ·{' '}
                      {entry.state === 'uploading'
                        ? 'Preparing…'
                        : entry.state === 'failed'
                          ? 'Upload failed'
                          : 'Ready'}
                    </Text>
                  </span>
                  {entry.state === 'failed' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        retryUpload(entry);
                      }}
                    >
                      Retry
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="subtle"
                    className={chatAction}
                    disabled={busy}
                    onClick={() => {
                      remove(entry.key);
                    }}
                    aria-label={`Remove ${entry.file.name}`}
                    title="Remove attachment"
                  >
                    <Icon icon={X} size="sm" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex min-w-0 items-end gap-2">
            <input
              type="file"
              hidden
              multiple
              ref={fileInput}
              onChange={(event) => {
                if (event.currentTarget.files) addFiles(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
            />
            <Button
              type="button"
              variant="subtle"
              className={chatAction}
              disabled={busy || attachments.length >= maximumAttachments}
              aria-label="Attach files"
              title="Attach files"
              onClick={() => fileInput.current?.click()}
            >
              <Icon icon={Paperclip} />
            </Button>
            <Textarea
              ref={input}
              tone="plain"
              className={chatInput}
              aria-label="Message"
              rows={1}
              autoGrow
              maxLength={12000}
              value={draft}
              readOnly={busy}
              placeholder={`Message ${name}`}
              onChange={(event) => {
                const text = event.currentTarget.value;
                update((current) => ({ ...current, text }));
              }}
              onPaste={(event) => {
                if (event.clipboardData.files.length > 0) addFiles(event.clipboardData.files);
                else revealPastedText(event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.nativeEvent.isComposing &&
                  // Some IMEs can clear isComposing on the Enter that accepts a candidate.
                  // eslint-disable-next-line @typescript-eslint/no-deprecated
                  event.nativeEvent.keyCode !== 229 &&
                  !event.shiftKey &&
                  (event.ctrlKey ||
                    event.metaKey ||
                    !window.matchMedia('(any-pointer: coarse)').matches)
                ) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <Button
              type="submit"
              disabled={!canSend}
              aria-label={busy ? 'Sending…' : 'Send'}
              title="Send"
              className={chatAction}
            >
              <Icon
                icon={busy ? LoaderCircle : ArrowUp}
                className={busy ? 'motion-safe:animate-spin' : ''}
              />
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
