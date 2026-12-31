import { LinkedMessage } from '@nix/web-foundation/layout/chat-message-actions';
import { memoryModeOf } from '../../memory-mode';
import { type PetConnection, type PetProfile, type PetSettings } from '@nix/api-client';
import { Button, Text } from '@nix/ui';
import {
  Fragment,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { type NixClient } from '@nix/api-client';
import { type ProgramPiece } from '../../../openui/fence';
import { PetAvatar } from '../../pet-avatar';
import { PetChatViewport } from '../../pet-chat-viewport';
import { PetWorkTools } from '../../work-tools/pet-work-tools';
import { type ConversationJobEntry } from '../conversation-jobs';
import { PetEmptyState } from './empty-state';
import { PetMessageEditor } from './message-editor';
import { PetMessageRow } from './message-row';
import { workingSentence } from '../../work-tools/read-sentence';
import { toolInsertIndex } from './tool-insert-index';

/** The one status line while the pet works: what it is doing, plus whole seconds elapsed. */
function WorkingText({ sentence }: { readonly sentence: string }): ReactElement {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds((value) => value + 1);
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <Text variant="note" tone="muted" className="min-w-0 truncate motion-safe:animate-pulse">
      {seconds > 0 ? `${sentence} ${String(seconds)}s` : sentence}
    </Text>
  );
}

type Message = NonNullable<PetConnection['messages']>[number];

export function MessageList({
  activity = 'thinking',
  client,
  workspaceId,
  pet,
  settings,
  runtime,
  messages: stored,
  piecesBefore,
  running,
  busy,
  sending,
  hasDraft,
  approvalPending,
  workspaceAccess,
  suggestions,
  onPick,
  onAsk,
  setRuntime,
  reportNeedsDecision,
  applyWithoutAsking,
  applyExemptToolIds,
  noteScope,
  editing,
  setEditing,
  enterToSend,
  resendTurn,
  retryLastTurn,
  onSaveInsight,
  jobEntries,
  onAttachToJob,
  inChats = false,
}: {
  readonly activity?: 'working' | 'thinking';
  readonly inChats?: boolean;
  readonly client: NixClient;
  readonly workspaceId: string;
  readonly pet: PetProfile;
  readonly settings: PetSettings;
  readonly runtime: PetConnection;
  readonly messages: readonly Message[];
  readonly piecesBefore: readonly (readonly ProgramPiece[] | undefined)[];
  readonly running: boolean;
  readonly busy: boolean;
  /** A message on its way to the server: shown now, so the send never looks ignored. */
  readonly sending: string;
  readonly hasDraft: boolean;
  readonly approvalPending: boolean;
  readonly workspaceAccess: boolean;
  readonly suggestions: readonly string[];
  readonly onPick: (suggestion: string) => void;
  readonly onAsk: (text: string) => void;
  readonly setRuntime: (runtime: PetConnection) => void;
  readonly reportNeedsDecision: (toolIds: readonly string[]) => void;
  readonly applyWithoutAsking: boolean;
  readonly applyExemptToolIds: readonly string[];
  readonly noteScope:
    { readonly rootItemId: string; readonly title: string; readonly readOnly: boolean } | undefined;
  readonly editing: { readonly id: string; readonly text: string } | null;
  readonly setEditing: (value: { readonly id: string; readonly text: string } | null) => void;
  readonly enterToSend: boolean;
  readonly resendTurn: (text: string, replaceFromMessageId: string) => unknown;
  readonly retryLastTurn: () => void;
  readonly onSaveInsight: (text: string) => void;
  readonly jobEntries?: readonly ConversationJobEntry[] | undefined;
  readonly onAttachToJob?: ((text: string) => void) | undefined;
}): ReactElement {
  // The model's reasoning is one transient line in place of "is thinking", never a message.
  const reasoning = stored.findLast((m) => m.id.includes(':draft:reasoning:'))?.text ?? '';
  const reasoningLine = reasoning.trim().split('\n').at(-1) ?? '';
  const linked = use(LinkedMessage);
  const shown = stored.filter((m) => !m.id.includes(':draft:reasoning:'));
  // The optimistic row stands in until the runtime holds the real message: a user message with this
  // text that was not there when sending began (an earlier turn may have said the same).
  const [sentWhen, setSentWhen] = useState<{ text: string; ids: ReadonlySet<string> } | null>(null);
  if ((sentWhen?.text ?? '') !== sending)
    setSentWhen(sending === '' ? null : { text: sending, ids: new Set(shown.map((m) => m.id)) });
  const arrived =
    sentWhen?.text === sending &&
    shown.some((m) => m.role === 'user' && m.text === sending && !sentWhen.ids.has(m.id));
  const messages: readonly Message[] =
    sending === '' || arrived
      ? shown
      : [...shown, { id: 'sending-user', role: 'user', text: sending }];
  // The watch hands over a new runtime up to four times a second. Rows are memoised, so the
  // callbacks they receive must keep one identity; they read the latest props through a ref.
  const latestProps = useRef({ onAsk, retryLastTurn, onSaveInsight, setEditing, onAttachToJob });
  useLayoutEffect(() => {
    latestProps.current = { onAsk, retryLastTurn, onSaveInsight, setEditing, onAttachToJob };
  });
  const stable = useMemo(
    () => ({
      onAsk: (text: string) => {
        latestProps.current.onAsk(text);
      },
      onRegenerate: () => {
        latestProps.current.retryLastTurn();
      },
      onSave: (text: string) => {
        latestProps.current.onSaveInsight(text);
      },
      onEdit: (message: { readonly id: string; readonly text: string }) => {
        latestProps.current.setEditing({ id: message.id, text: message.text });
      },
      onAttach: (text: string) => {
        latestProps.current.onAttachToJob?.(text);
      },
    }),
    [],
  );
  const entriesByMessage = new Map<string, ConversationJobEntry[]>();
  const messageIds = new Set(messages.map((message) => message.id));
  const detachedEntries: ConversationJobEntry[] = [];
  for (const entry of jobEntries ?? []) {
    const anchor = entry.afterMessageId;
    if (anchor === undefined || !messageIds.has(anchor)) {
      // Finished work that hangs off a message of an earlier conversation stays out of a new one;
      // anything still waiting on the person is kept wherever its message went.
      if (anchor === undefined || entry.finished !== true) detachedEntries.push(entry);
      continue;
    }
    const anchored = entriesByMessage.get(anchor) ?? [];
    anchored.push(entry);
    entriesByMessage.set(anchor, anchored);
  }

  const newestJob = jobEntries?.at(-1);
  const latestJobId =
    !running && !busy && newestJob?.afterMessageId === messages.at(-1)?.id
      ? newestJob?.id
      : undefined;
  const renderEntry = (entry: ConversationJobEntry) => (
    <div
      key={entry.id}
      data-pet-latest-message={entry.id === latestJobId ? '' : undefined}
      className="min-w-0"
    >
      {entry.content}
    </div>
  );

  const tools = (
    <PetWorkTools
      client={client}
      runtime={runtime}
      workspaceId={workspaceId}
      petId={pet.id}
      petName={pet.name}
      onChange={setRuntime}
      onNeedsDecisionChange={reportNeedsDecision}
      applyWithoutAsking={applyWithoutAsking}
      applyExemptToolIds={applyExemptToolIds}
      noteScope={noteScope}
      memoryMode={memoryModeOf(settings)}
    />
  );
  return (
    <PetChatViewport
      quiet
      latestKey={`${messages.at(-1)?.id ?? ''}:${runtime.tools?.at(-1)?.id ?? ''}:${running ? 'thinking' : 'idle'}:${approvalPending ? 'approval' : ''}:${jobEntries?.at(-1)?.id ?? ''}`}
    >
      {inChats && linked && !messages.some((message) => message.id === linked) ? (
        <Text role="status" variant="note" tone="muted">
          The linked message isn’t in this companion’s current conversation.
        </Text>
      ) : null}
      {messages.length === 0 ? (
        <>
          {detachedEntries.length === 0 ? (
            <PetEmptyState
              pet={pet}
              workspaceAccess={workspaceAccess}
              suggestions={suggestions}
              onPick={onPick}
            />
          ) : null}
          {tools}
        </>
      ) : (
        (() => {
          const splitAt = toolInsertIndex(messages);
          // Only the last turn can be redone: its user message and the reply after it.
          const lastUserIndex = messages.map((message) => message.role).lastIndexOf('user');
          const lastReplyIndex = messages.findIndex(
            (message, index) =>
              index > lastUserIndex &&
              message.id === `${messages[lastUserIndex]?.id ?? ''}:assistant`,
          );
          const idle = !running && !busy;
          const row = (message: Message, index: number) => {
            const edit = editing?.id === message.id ? editing : null;
            const quiet = !idle || edit !== null;
            return (
              <Fragment key={message.id}>
                <PetMessageRow
                  appearance={pet.appearance}
                  petId={pet.id}
                  inChats={inChats}
                  message={message}
                  petName={pet.name}
                  workspaceId={workspaceId}
                  // While a card waits it is the scroll anchor; your own message still wins (it is yours).
                  latest={
                    latestJobId === undefined &&
                    index === messages.length - 1 &&
                    (!approvalPending || message.role === 'user')
                  }
                  onAsk={stable.onAsk}
                  applyWithoutAsking={applyWithoutAsking}
                  earlierPieces={piecesBefore[index]}
                  followsLockedRead={runtime.lockedRead}
                  noteScope={noteScope}
                  editor={
                    edit ? (
                      <PetMessageEditor
                        text={edit.text}
                        enterToSend={enterToSend}
                        busy={running || busy}
                        onChange={(text) => {
                          setEditing({ id: message.id, text });
                        }}
                        onSend={() => {
                          void resendTurn(edit.text, message.id);
                        }}
                        onCancel={() => {
                          setEditing(null);
                        }}
                      />
                    ) : undefined
                  }
                  onEdit={!quiet && index === lastUserIndex ? stable.onEdit : undefined}
                  onRegenerate={
                    !quiet && index === lastReplyIndex ? stable.onRegenerate : undefined
                  }
                  followUp={!quiet && !approvalPending && index === lastReplyIndex}
                  onAttachToJob={
                    !quiet &&
                    !runtime.lockedRead &&
                    !message.id.includes(':draft:') &&
                    onAttachToJob
                      ? stable.onAttach
                      : undefined
                  }
                  onSave={
                    !quiet && message.role === 'assistant' && !message.id.includes(':draft:')
                      ? stable.onSave
                      : undefined
                  }
                />
                {entriesByMessage.get(message.id)?.map(renderEntry)}
              </Fragment>
            );
          };
          return (
            <>
              {messages.slice(0, splitAt).map((message, index) => row(message, index))}
              {tools}
              {messages.slice(splitAt).map((message, offset) => row(message, splitAt + offset))}
            </>
          );
        })()
      )}
      {detachedEntries.map(renderEntry)}
      {runtime.state === 'error' ? (
        // At the turn that failed, after the last row, where the reply would have been.
        <div className="flex items-center justify-between gap-2">
          <Text role="alert">{runtime.reason || 'The response did not finish. Try again.'}</Text>
          <Button variant="ghost" onClick={retryLastTurn}>
            Try again
          </Button>
        </div>
      ) : null}
      {(running || sending !== '') && !hasDraft && !approvalPending ? (
        // Mirror the header pose while the reply is in progress.
        <div className="flex items-center gap-2" aria-hidden="true">
          <PetAvatar
            appearance={pet.appearance}
            state={activity}
            label={`${pet.name}: ${activity}`}
            size="compact"
          />
          <WorkingText
            sentence={
              reasoningLine === ''
                ? workingSentence(
                    runtime.tools?.findLast(
                      (t) => t.status === 'claimed' || t.status === 'pending',
                    ),
                  )
                : reasoningLine
            }
          />
        </div>
      ) : null}
    </PetChatViewport>
  );
}
