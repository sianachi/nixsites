import { pets, type NixClient } from '@nix/api-client';
import { Button, Icon, Input, Segmented, Tag, Text, focusRing, useUndo } from '@nix/ui';
import {
  ListChecks,
  MessageCircle,
  MessageSquareText,
  MessagesSquare,
  PawPrint,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
} from '@nix/web-foundation/components/states/status-panels';
import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { NewChatNote } from '@nix/web-pets/pets/chat/new-chat-note';
import {
  kindLabels,
  type ChatKind,
  type ChatRow,
  type ConversationRows,
} from './use-conversation-rows';

export type KindFilter = 'all' | ChatKind;

const filterOptions: readonly { readonly value: KindFilter; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'companion', label: 'AI' },
  { value: 'chat_note', label: 'Chat notes' },
  { value: 'group_chat', label: 'Group chats' },
  { value: 'thread', label: 'Threads' },
  { value: 'job', label: 'Jobs' },
];

const icons: Record<ChatKind, LucideIcon> = {
  companion: PawPrint,
  chat_note: MessageSquareText,
  group_chat: MessagesSquare,
  thread: MessageCircle,
  job: ListChecks,
};

const emptyByKind: Record<ChatKind, string> = {
  companion: 'Your AI conversations appear here once you have chatted.',
  chat_note: 'Chat notes you save or start appear here.',
  group_chat: 'Group chats appear here once you start one.',
  thread: 'Message threads you can read appear here.',
  job: 'Jobs you hand to your pet appear here.',
};

type CompanionTarget = Exclude<ChatRow['open'], { readonly to: string }>;

/**
 * Makes `to` the active pet and answers the pet that was active, or undefined when nothing was
 * changed. Read fresh each time, so it also works as an undo after the page has gone; with
 * `onlyFrom` it leaves a choice made since alone.
 */
async function switchPet(
  client: NixClient,
  to: string | null,
  onlyFrom?: string,
): Promise<string | null | undefined> {
  const current = await client.query(pets.settings(), { forceRefresh: true });
  const from = current.settings.activePetId;
  if (from === to || (onlyFrom !== undefined && from !== onlyFrom)) return undefined;
  await client.execute(
    pets.saveSettings(current.revision, { ...current.settings, activePetId: to }),
  );
  window.dispatchEvent(new Event('nix-pet-settings-changed'));
  return from;
}

function Row({
  row,
  busy,
  onCompanion,
}: {
  readonly row: ChatRow;
  readonly busy: boolean;
  readonly onCompanion: (target: CompanionTarget) => void;
}): ReactElement {
  const body = (
    <>
      <Icon icon={icons[row.kind]} size="sm" />
      <span className="flex min-w-0 flex-1 flex-col text-start">
        <Text as="span" className="wrap-anywhere">
          <Text as="span" className="sr-only">
            {kindLabels[row.kind]}:{' '}
          </Text>
          {row.title}
        </Text>
        <Text as="span" variant="note" tone="muted" className="wrap-anywhere">
          {[
            row.who === null ? '' : `With ${row.who}`,
            row.status ?? '',
            row.routine === null ? '' : `Started by routine ${row.routine}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </span>
      {row.needsYou ? <Tag tone="accent">Needs you</Tag> : null}
      <Text as="span" variant="note" tone="muted" className="shrink-0">
        {row.at === null ? 'Now' : formatRelativeTime(new Date(row.at))}
      </Text>
    </>
  );
  const className = `flex min-h-11 w-full min-w-0 items-center gap-3 px-2 py-2 hover:bg-surface ${focusRing}`;
  return (
    <li className="min-w-0 border-b border-divider">
      {'to' in row.open ? (
        <Link to={row.open.to} className={className}>
          {body}
        </Link>
      ) : (
        <button
          type="button"
          className={className}
          disabled={busy}
          onClick={() => {
            if (!('to' in row.open)) onCompanion(row.open);
          }}
        >
          {body}
        </button>
      )}
    </li>
  );
}

export function ConversationsTab({
  workspaceId,
  data,
  kind: requestedKind,
  query,
  onKind,
  onQuery,
}: {
  readonly workspaceId: string;
  readonly data: ConversationRows;
  readonly kind: KindFilter;
  readonly query: string;
  readonly onKind: (kind: KindFilter) => void;
  readonly onQuery: (query: string) => void;
}): ReactElement {
  const aiConfigured = useAiConfigured();
  // The AI tab is gone while AI is off, so a stale choice of it shows everything.
  const kind = requestedKind === 'companion' && !aiConfigured ? 'all' : requestedKind;
  const client = useApiClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [newNote, setNewNote] = useState(false);
  const undo = useUndo();

  const failed =
    'The AI conversation could not be opened. If it is replying, wait for it to finish and try again.';

  async function startNew(): Promise<void> {
    if (busy || data.pet === null) return;
    setBusy(true);
    setFailure('');
    try {
      await client.execute(pets.runtime({ operation: 'reset', workspaceId, petId: data.pet.id }));
      void navigate(`/w/${workspaceId}/pet`);
    } catch {
      // A turn that is still running cannot be swapped out, which is the usual reason.
      setFailure(failed);
      setBusy(false);
    }
  }

  /** Opens a pet's conversation on the pet page; one that is not the active pet's switches to that pet and says so. */
  async function openCompanion(target: CompanionTarget): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      if (target.historyId !== null) {
        await client.execute(
          pets.runtime({
            operation: 'resume_history',
            workspaceId,
            petId: target.petId,
            historyId: target.historyId,
          }),
        );
      }
      const previous = await switchPet(client, target.petId);
      if (previous !== undefined) {
        undo.push(`Switched to ${target.petName}`, async () => {
          await switchPet(client, previous, target.petId);
        });
      }
      void navigate(`/w/${workspaceId}/pet`);
    } catch {
      setFailure(failed);
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const shown = data.rows.filter(
    (row) =>
      (kind === 'all' || row.kind === kind) &&
      (needle === '' || row.title.toLowerCase().includes(needle)),
  );
  const needs = shown.filter((row) => row.needsYou);
  const rest = shown.filter((row) => !row.needsYou);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Text as="span" variant="note" tone="muted">
          New chat
        </Text>
        {data.pet === null || !aiConfigured ? null : (
          <Button variant="secondary" disabled={busy} onClick={() => void startNew()}>
            AI conversation
          </Button>
        )}
        {aiConfigured ? (
          <Button
            variant="secondary"
            onClick={() => {
              setNewNote(true);
            }}
          >
            Chat note
          </Button>
        ) : null}
        <Link
          to={`/w/${workspaceId}/pet/group/new`}
          className={`inline-flex min-h-(--control-md) items-center rounded-md border border-divider px-3 hover:bg-surface any-pointer-coarse:min-h-(--control-lg) ${focusRing}`}
        >
          <Text as="span">Group chat</Text>
        </Link>
      </div>
      {newNote && aiConfigured ? (
        <NewChatNote
          sourceWorkspaceIds={[workspaceId]}
          onClose={() => {
            setNewNote(false);
          }}
        />
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Segmented
          label="Kind of chat"
          options={
            aiConfigured ? filterOptions : filterOptions.filter((o) => o.value !== 'companion')
          }
          value={kind}
          onChange={onKind}
        />
        <Input
          type="search"
          aria-label="Filter by title"
          placeholder="Filter by title"
          value={query}
          className="min-w-40 flex-1"
          onChange={(event) => {
            onQuery(event.currentTarget.value);
          }}
        />
      </div>
      {failure === '' ? null : <Text role="alert">{failure}</Text>}
      {data.failed.length === 0 ? null : (
        <Text role="alert" variant="note">
          Could not load {data.failed.join(', ')}. The rest is shown.{' '}
          <button type="button" className={`underline ${focusRing}`} onClick={data.retry}>
            Try again
          </button>
        </Text>
      )}
      {data.loading && data.rows.length === 0 ? (
        <LoadingPanel label="chats" />
      ) : data.failed.length > 0 && data.rows.length === 0 ? (
        <ErrorPanel
          title="Chats could not be loaded"
          detail="Check your connection and try again."
          action={<Button onClick={data.retry}>Try again</Button>}
        />
      ) : shown.length === 0 ? (
        needle !== '' ? (
          <EmptyPanel
            title="Nothing matches"
            detail="No chat has that in its title. Clear the filter to see them all."
          />
        ) : (
          <EmptyPanel
            title={
              kind === 'all'
                ? 'No chats yet'
                : `No ${filterOptions.find((option) => option.value === kind)?.label.toLowerCase() ?? ''}`
            }
            detail={kind === 'all' ? 'Start one with New chat above.' : emptyByKind[kind]}
          />
        )
      ) : (
        <>
          {[
            { label: 'Needs you', rows: needs },
            { label: needs.length > 0 ? 'Everything else' : 'Recent', rows: rest },
          ]
            .filter((group) => group.rows.length > 0)
            .map((group) => (
              <section
                key={group.label}
                aria-label={group.label}
                className="flex min-w-0 flex-col gap-1"
              >
                <Text variant="h5" as="h2">
                  {group.label}
                </Text>
                <ul className="min-w-0">
                  {group.rows.map((row) => (
                    <Row
                      key={row.key}
                      row={row}
                      busy={busy}
                      onCompanion={(target) => void openCompanion(target)}
                    />
                  ))}
                </ul>
              </section>
            ))}
        </>
      )}
      {data.cutOff.map((sentence) => (
        <Text key={sentence} variant="note" tone="muted">
          {sentence}
        </Text>
      ))}
      {data.canLoadMore ? (
        <Button
          variant="secondary"
          className="self-start"
          disabled={data.loadingMore}
          onClick={data.loadMore}
        >
          {data.loadingMore ? 'Loading older chats…' : 'Show older chats'}
        </Button>
      ) : null}
    </div>
  );
}
