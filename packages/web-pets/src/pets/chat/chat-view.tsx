import { NewChatNote } from './new-chat-note';
import { PetDiagnostics } from './pet-diagnostics';
import { PetModelPicker, useChatModels } from './pet-model-picker';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { NewGroupChatLink } from './new-group-chat-link';
import { ChatSkills } from './chat-skills';
import { ChatMessage } from './chat-message';
import { ChatFind } from './chat-find';
import { dayKey, dayLabel } from './chat-days';
import { SaveInsightNote, type SavedInsight } from './save-insight-note';
import {
  isNixApiError,
  conversations,
  items,
  type Conversation,
  type ConversationMessage,
} from '@nix/api-client';
import { Button, Icon, Text, Textarea, Checkbox, ScrollRegion, useUndo } from '@nix/ui';
import { Search } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { PetChatViewport } from '../pet-chat-viewport';
import { PetMessageText } from '../pet-message-text';
import { earlierPieces } from '../../openui/fence';
import { useAccessibleWorkspaces } from '@nix/web-workspaces/workspaces/workspace-context';
import { isAborted } from '@nix/web-foundation/lib/guards';
import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

// Generic next steps: they only fill the composer, so no request and no prompt is involved.
const FOLLOW_UPS = ['Summarise this', 'Turn this into tasks', 'What should I do next?'];
// Unsent text is kept per device and chat, and cleared once it is sent.
const draftKey = (itemId: string) => `nix.chat.draft:${itemId}`;

export function ChatView({
  itemId,
  workspaceId,
}: {
  readonly itemId: string;
  readonly workspaceId: string;
}): ReactNode {
  const client = useApiClient();
  const { workspaces } = useAccessibleWorkspaces();
  const [needsSetup, setNeedsSetup] = useState(false);
  const undo = useUndo();
  // The reply being kept as a note (its form opens under it), and what was already kept.
  const [insight, setInsight] = useState<ConversationMessage | null>(null);
  const [saved, setSaved] = useState<Readonly<Record<string, SavedInsight>>>({});
  const [chat, setChat] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<readonly ConversationMessage[]>([]);
  // Each message's view of the generated-UI blocks before it, so a patch can find what it changes.
  const piecesBefore = useMemo(() => earlierPieces(messages), [messages]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [finding, setFinding] = useState(false);
  const thread = useRef<HTMLDivElement | null>(null);
  const composer = useRef<HTMLTextAreaElement | null>(null);
  // The chat whose stored draft has been read; saving waits for it so a fresh '' never wipes it.
  const draftOf = useRef<string | null>(null);
  const [sendError, setSendError] = useState<{
    message: string;
    code?: string | undefined;
    traceId?: string | undefined;
    requestId?: string | undefined;
  } | null>(null);
  const { saved: petSettings } = usePetSettings();
  const [showModels, setShowModels] = useState(false);
  const { modelFor, chooseModel } = useChatModels(itemId);
  const profiles = petSettings?.settings.profiles;
  const pet =
    profiles?.find((entry) => entry.id === chat?.petId) ??
    profiles?.find((entry) => entry.id === petSettings?.settings.activePetId);
  const model = pet ? modelFor(pet) : '';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingSources, setEditingSources] = useState(false);
  // null: the checklist shows the chat's current sources.
  const [sources, setSources] = useState<readonly string[] | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef<{
    text: string;
    requestId: string;
    sourceKey: string;
    model: string;
  } | null>(null);
  const tail = useRef<string | undefined>(undefined);
  const running = chat?.turn?.status === 'running';
  const streamedText = running ? (chat.turn?.text ?? '') : '';
  const streaming = streamedText !== '';
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    let previousRevision: number | undefined;
    tail.current = undefined;
    queueMicrotask(() => {
      if (!isAborted(controller.signal)) {
        setChat(null);
        setMessages([]);
        setCursor(null);
        setNeedsSetup(false);
        setDraft(browserStorage()?.getItem(draftKey(itemId)) ?? '');
        draftOf.current = itemId;
        setFinding(false);
        setSendError(null);
        setShowModels(false);
        setError('');
        setEditingSources(false);
        setSources(null);
        setInsight(null);
        setSaved({});
        pending.current = null;
      }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const value = await client.query(conversations.conversation(itemId), {
          signal: controller.signal,
          forceRefresh: true,
        });
        if (isAborted(controller.signal)) return;
        setChat(value);
        if (previousRevision !== value.revision) {
          const page = await client.query(
            conversations.messages(itemId, tail.current ? { cursor: tail.current } : {}),
            { signal: controller.signal, forceRefresh: true },
          );
          if (isAborted(controller.signal)) return;
          const last = page.items.at(-1);
          if (last) tail.current = last.seq;
          setMessages((previous) => [
            ...previous.filter((existing) => !page.items.some((entry) => entry.id === existing.id)),
            ...page.items,
          ]);
          setCursor(page.nextCursor);
          previousRevision = value.revision;
        }
        setError('');
      } catch (cause) {
        if (!isAborted(controller.signal)) {
          // A missing chat starts the setup flow, which is its own message.
          if (isNixApiError(cause) && cause.status === 404) setNeedsSetup(true);
          else setError('The conversation could not be loaded.');
        }
      } finally {
        if (!isAborted(controller.signal)) timer = setTimeout(() => void refresh(), 2000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, itemId]);
  useEffect(() => {
    if (draftOf.current !== itemId) return;
    const storage = browserStorage();
    try {
      if (draft) storage?.setItem(draftKey(itemId), draft);
      else storage?.removeItem(draftKey(itemId));
    } catch {
      // A full or blocked store only loses the keep-across-reload.
    }
  }, [draft, itemId]);
  // Puts text in the composer for the person to edit; Undo brings back what was there.
  function fill(text: string, label: string) {
    const prior = draft;
    pending.current = null;
    setDraft(text);
    composer.current?.focus();
    undo.push(label, () => {
      setDraft(prior);
    });
  }
  async function send() {
    if (!draft.trim() || running || busy || chat === null) return;
    setBusy(true);
    setSendError(null);
    try {
      const submittedDraft = draft;
      const text = draft.trim();
      const sourceIds = [...chat.sourceWorkspaceIds].sort();
      const sourceKey = sourceIds.join(',');
      const request =
        pending.current?.text === text &&
        pending.current.sourceKey === sourceKey &&
        pending.current.model === model
          ? pending.current
          : { text, requestId: crypto.randomUUID(), sourceKey, model };
      pending.current = request;
      setChat(
        await client.execute(
          conversations.send(itemId, {
            text: request.text,
            requestId: request.requestId,
            ...(request.model ? { model: request.model } : {}),
          }),
          {
            signal: lifetime.current?.signal,
          },
        ),
      );
      pending.current = null;
      setDraft((current) => (current === submittedDraft ? '' : current));
    } catch (cause) {
      const problem = isNixApiError(cause) ? cause : undefined;
      setSendError({
        message:
          problem?.code.startsWith('conversations.') && problem.detail?.trim()
            ? problem.detail
            : 'The send could not be confirmed. Your draft is ready to send again.',
        code: problem?.code,
        traceId: problem?.traceId,
        requestId: pending.current?.requestId,
      });
    } finally {
      setBusy(false);
    }
  }
  async function more() {
    if (!cursor) return;
    setBusy(true);
    try {
      const page = await client.query(conversations.messages(itemId, { cursor }), {
        forceRefresh: true,
        signal: lifetime.current?.signal,
      });
      const last = page.items.at(-1);
      if (last) tail.current = last.seq;
      setMessages((previous) => [
        ...previous,
        ...page.items.filter((entry) => !previous.some((existing) => existing.id === entry.id)),
      ]);
      setCursor(page.nextCursor);
    } catch {
      setError('More messages could not be loaded.');
    } finally {
      setBusy(false);
    }
  }
  const nameOf = (id: string) =>
    workspaces.find((entry) => entry.id === id)?.name ?? 'Unavailable workspace';
  const currentSources = chat
    ? chat.sourceWorkspaceIds.filter((id) =>
        workspaces.some((entry) => entry.id === id && entry.lifecycleState === 'active'),
      )
    : [];
  const checked = sources ?? currentSources;
  function applySources(chosen: readonly string[], previous: readonly string[], revision: number) {
    setBusy(true);
    void client
      .execute(conversations.sources(itemId, chosen, revision, true), {
        signal: lifetime.current?.signal,
      })
      .then((value) => {
        setChat(value);
        setEditingSources(false);
        setSources(null);
        undo.push(`Sources changed to ${chosen.map(nameOf).join(', ')}`, async () => {
          // Re-read the revision: replies or other edits may have moved it since.
          const latest = await client.query(conversations.conversation(itemId), {
            forceRefresh: true,
          });
          setChat(
            await client.execute(conversations.sources(itemId, previous, latest.revision, true)),
          );
        });
      })
      .catch(() => {
        setError('Sources could not be changed. Reload and try again.');
      })
      .finally(() => {
        setBusy(false);
      });
  }
  function keepAsNote(info: SavedInsight, messageId: string) {
    setInsight(null);
    setSaved((previous) => ({ ...previous, [messageId]: info }));
    undo.push(`Saved “${info.title}” to ${info.workspaceName}`, async () => {
      await client.execute(items.deleteItem(info.workspaceId, info.itemId));
      setSaved((current) =>
        Object.fromEntries(Object.entries(current).filter(([key]) => key !== messageId)),
      );
    });
  }
  function questionBefore(index: number): string {
    for (let at = index - 1; at >= 0; at--)
      if (messages[at]?.role === 'user') return messages[at]?.text ?? '';
    return '';
  }
  return (
    <section aria-label="Chat note" className="@container flex h-full min-h-0 flex-col gap-2">
      {needsSetup ? (
        <NewChatNote
          existingItemId={itemId}
          sourceWorkspaceIds={[workspaceId]}
          onClose={() => {
            setNeedsSetup(false);
          }}
        />
      ) : null}
      {error ? <Text role="alert">{error}</Text> : null}
      {!chat ? (
        <Text role="status">Loading conversation…</Text>
      ) : (
        <>
          <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-2">
            <div className="flex min-w-0 shrink-0 flex-col gap-2">
              <div className="flex min-w-0 items-center gap-2 border-b border-divider px-3 @sm:px-4">
                <Button
                  variant="ghost"
                  aria-label="Find in conversation"
                  title="Find in conversation"
                  aria-expanded={finding}
                  onClick={() => {
                    setFinding(!finding);
                  }}
                >
                  <Icon icon={Search} size="sm" />
                </Button>
                <Text variant="note" tone="muted" className="min-w-0 flex-1 truncate">
                  Sources: {chat.sourceWorkspaceIds.map(nameOf).join(', ')}
                </Text>
                <NewGroupChatLink workspaceId={workspaceId} />
                {chat.canEdit ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-expanded={editingSources}
                    onClick={() => {
                      setSources(null);
                      setEditingSources(!editingSources);
                    }}
                  >
                    Change sources
                  </Button>
                ) : null}
              </div>
              {finding ? (
                <ChatFind
                  root={thread}
                  version={`${String(messages.length)}:${String(streamedText.length)}`}
                  onClose={() => {
                    setFinding(false);
                  }}
                />
              ) : null}
              {chat.canEdit ? <ChatSkills itemId={itemId} workspaceId={workspaceId} /> : null}
              {chat.canEdit && editingSources ? (
                <ScrollRegion
                  aria-label="Chat sources"
                  className="max-h-48 overflow-y-auto px-3 pb-2 @sm:px-4"
                >
                  <fieldset aria-label="AI answers from" className="flex flex-col gap-2">
                    <legend>
                      <Text as="span" variant="h5">
                        Sources for future turns
                      </Text>
                    </legend>
                    {workspaces
                      .filter((entry) => entry.lifecycleState === 'active')
                      .map((entry) => (
                        <Checkbox
                          key={entry.id}
                          label={entry.name}
                          checked={checked.includes(entry.id)}
                          onChange={(event) => {
                            setSources(
                              event.currentTarget.checked
                                ? [...checked, entry.id]
                                : checked.filter((id) => id !== entry.id),
                            );
                          }}
                        />
                      ))}
                    {checked.some(
                      (id) => id !== workspaceId && !chat.sourceWorkspaceIds.includes(id),
                    ) ? (
                      <Text variant="note">
                        People who can read this chat will see answers drawn from{' '}
                        {checked
                          .filter(
                            (id) => id !== workspaceId && !chat.sourceWorkspaceIds.includes(id),
                          )
                          .map(nameOf)
                          .join(', ')}
                        .
                      </Text>
                    ) : null}
                    <Text variant="note" tone="muted">
                      {running
                        ? 'Applies to your next question.'
                        : 'Your companion reads these only.'}
                    </Text>
                    <Button
                      disabled={
                        busy ||
                        !checked.length ||
                        (checked.length === currentSources.length &&
                          checked.every((id) => currentSources.includes(id)))
                      }
                      onClick={() => {
                        applySources(checked, chat.sourceWorkspaceIds, chat.revision);
                      }}
                    >
                      Apply sources
                    </Button>
                  </fieldset>
                </ScrollRegion>
              ) : null}
            </div>
            <div ref={thread} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
              <PetChatViewport
                // Not the streamed length: the reply grows in place and the viewport must not re-anchor per token.
                latestKey={`${messages.at(-1)?.id ?? ''}:${String(streaming)}`}
                showLatestOnScroll
              >
                {messages.map((message, index) => {
                  const kept = saved[message.id];
                  const day = dayKey(message.createdAt);
                  const previous = messages[index - 1];
                  return (
                    <Fragment key={message.id}>
                      {day !== null && (!previous || dayKey(previous.createdAt) !== day) ? (
                        <div role="separator" className="flex items-center gap-3">
                          <span className="h-px flex-1 bg-divider" />
                          <Text as="span" variant="caption" tone="muted">
                            {dayLabel(message.createdAt)}
                          </Text>
                          <span className="h-px flex-1 bg-divider" />
                        </div>
                      ) : null}
                      <ChatMessage
                        message={message}
                        latest={index === messages.length - 1 && !streaming}
                        workspaceId={workspaceId}
                        sourceWorkspaceIds={chat.sourceWorkspaceIds}
                        earlierPieces={piecesBefore[index]}
                        onAsk={setDraft}
                        onEdit={
                          chat.canSend && !running
                            ? () => {
                                fill(message.text, 'Message put in the box to edit');
                              }
                            : undefined
                        }
                        suggestions={
                          chat.canSend && !running && index === messages.length - 1 && !streaming
                            ? FOLLOW_UPS
                            : undefined
                        }
                        onSuggest={(text) => {
                          fill(text, 'Suggestion put in the message box');
                        }}
                        onSave={() => {
                          setInsight(insight?.id === message.id ? null : message);
                        }}
                        sourceNames={(message.sourceWorkspaceIds ?? []).map(nameOf)}
                        saved={
                          kept
                            ? {
                                href: `/w/${kept.workspaceId}?item=${kept.itemId}`,
                                workspaceName: kept.workspaceName,
                              }
                            : undefined
                        }
                        below={
                          insight?.id === message.id ? (
                            <SaveInsightNote
                              text={message.text}
                              initialTitle={
                                questionBefore(index).replace(/\s+/g, ' ').trim().slice(0, 80) ||
                                'Conversation insight'
                              }
                              initialWorkspaceId={workspaceId}
                              onSaved={(info) => {
                                keepAsNote(info, message.id);
                              }}
                              onClose={() => {
                                setInsight(null);
                              }}
                            />
                          ) : undefined
                        }
                      />
                    </Fragment>
                  );
                })}
                {!messages.length ? (
                  <Text tone="muted">Ask a question about your selected workspaces.</Text>
                ) : null}
                {cursor ? (
                  <Button variant="secondary" disabled={busy} onClick={() => void more()}>
                    Load more messages
                  </Button>
                ) : null}
                {streaming ? (
                  <article
                    data-pet-latest-message=""
                    aria-live="off"
                    className="flex shrink-0 flex-col gap-1"
                  >
                    <Text as="span" variant="caption" tone="muted">
                      AI
                    </Text>
                    <PetMessageText
                      text={streamedText}
                      workspaceId={workspaceId}
                      sourceWorkspaceIds={chat.sourceWorkspaceIds}
                      streaming
                      readOnly
                      earlierPieces={piecesBefore.at(-1)}
                    />
                  </article>
                ) : null}
              </PetChatViewport>
              {chat.turn?.error ? <Text role="alert">{chat.turn.error}</Text> : null}
              {sendError ? <Text role="alert">{sendError.message}</Text> : null}
              {chat.canSend && (sendError || chat.turn?.error) ? (
                <PetDiagnostics
                  surface="chat note"
                  itemId={itemId}
                  requestId={sendError?.requestId ?? chat.turn?.requestId}
                  code={sendError?.code ?? 'pets.turn_failed'}
                  traceId={sendError?.traceId}
                />
              ) : null}
              {running ? (
                <div className="mx-auto flex w-full max-w-2xl items-center gap-2 px-3 @sm:px-4">
                  <Text role="status" tone="muted" className="flex-1">
                    A reply is in progress, answering from {currentSources.map(nameOf).join(', ')}…
                  </Text>
                  {chat.canSend ? (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        void client
                          .execute(conversations.cancel(itemId), {
                            signal: lifetime.current?.signal,
                          })
                          .then(setChat)
                          .catch(() => {
                            setError('The reply could not be cancelled.');
                          })
                      }
                    >
                      Stop reply
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {chat.canSend ? (
                <form
                  className="mx-auto flex w-full max-w-2xl flex-col gap-1 p-3 @sm:p-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                  }}
                >
                  <Text variant="caption" tone="muted">
                    Chat note · {currentSources.map(nameOf).join(', ') || 'No available sources'}
                  </Text>
                  {pet ? (
                    <details
                      key={itemId}
                      onToggle={(event) => {
                        setShowModels(event.currentTarget.open);
                      }}
                    >
                      <summary className="min-h-8 cursor-pointer text-sm">Chat model</summary>
                      {showModels ? (
                        <PetModelPicker
                          key={[pet.id, pet.provider].join(':')}
                          pet={pet}
                          label={pet.name + ' model'}
                          value={model}
                          onChange={(next) => {
                            chooseModel(pet, next);
                          }}
                          disabled={running || busy}
                        />
                      ) : null}
                    </details>
                  ) : null}
                  <div className="flex min-w-0 items-end gap-2">
                    <Textarea
                      ref={composer}
                      aria-label="Message"
                      placeholder="Ask a follow-up…"
                      value={draft}
                      maxLength={8000}
                      onChange={(event) => {
                        pending.current = null;
                        setDraft(event.currentTarget.value);
                      }}
                      onKeyDown={(event) => {
                        // Ctrl or Cmd with Enter always sends; plain Enter sends only with a mouse and
                        // keyboard (a phone has no Shift, so there it stays a newline).
                        if (
                          event.key === 'Enter' &&
                          !event.nativeEvent.isComposing &&
                          (event.metaKey ||
                            event.ctrlKey ||
                            (!event.shiftKey && window.matchMedia('(pointer: fine)').matches))
                        ) {
                          event.preventDefault();
                          void send();
                        }
                      }}
                    />
                    <Button type="submit" disabled={busy || running || !draft.trim()}>
                      Send
                    </Button>
                  </div>
                </form>
              ) : (
                <Text
                  role="status"
                  tone="muted"
                  className="mx-auto w-full max-w-2xl px-3 pb-3 @sm:px-4"
                >
                  Sending is unavailable. An editor can check source access and the AI connection,
                  or update the sources.
                </Text>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
