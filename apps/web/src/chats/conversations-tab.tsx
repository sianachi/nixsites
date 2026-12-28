import { pets, type NixClient } from '@nix/api-client';
import {
  Button,
  Icon,
  Input,
  Menu,
  Popover,
  Text,
  focusRing,
  useUndo,
  type MenuEntry,
} from '@nix/ui';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ListChecks,
  MessageCircle,
  MessageSquareText,
  PawPrint,
  Search,
  SquarePen,
  Users,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { chatDay, GroupAvatar, PersonAvatar } from './chat-details';
import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
} from '@nix/web-foundation/components/states/status-panels';
import { formatTime } from '@nix/web-foundation/lib/date-format';
import { useAiConfigured } from '@nix/web-platform/api/use-ai-configured';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { NewChatNote } from '@nix/web-pets/pets/chat/new-chat-note';
import {
  kindLabels,
  type ChatKind,
  type ChatRow,
  type ConversationRows,
} from './use-conversation-rows';

export type KindFilter = 'all' | 'unread' | ChatKind;

const filterOptions: readonly { readonly value: KindFilter; readonly label: string }[] = [
  { value: 'direct', label: 'Direct' },
  { value: 'companion', label: 'AI' },
  { value: 'chat_note', label: 'Chat notes' },
  { value: 'group_chat', label: 'Group chats' },
  { value: 'thread', label: 'Threads' },
  { value: 'job', label: 'Jobs' },
];

const icons: Record<ChatKind, LucideIcon> = {
  direct: MessageCircle,
  companion: PawPrint,
  chat_note: MessageSquareText,
  group_chat: Users,
  thread: MessageCircle,
  job: ListChecks,
};

const emptyByKind: Record<ChatKind, string> = {
  direct: 'Start a private conversation with someone in this workspace.',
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

function RowAvatar({ row }: { readonly row: ChatRow }): ReactElement {
  if (row.kind === 'group_chat') return <GroupAvatar faces={row.faces ?? []} />;
  if (row.personId) return <PersonAvatar name={row.title} id={row.personId} />;
  if (row.appearance) {
    return (
      <span
        className="grid size-11 shrink-0 place-items-center rounded-full bg-series-4/35"
        aria-hidden
      >
        <PetAvatar appearance={row.appearance} size="header" motion="reduced" label="" />
      </span>
    );
  }
  const tint = row.kind === 'companion' ? 'bg-series-4/20' : 'bg-foreground/7';
  return (
    <span aria-hidden className={`grid size-11 shrink-0 place-items-center rounded-full ${tint}`}>
      <Icon icon={icons[row.kind]} />
    </span>
  );
}

function Row({
  row,
  busy,
  onCompanion,
  onSelect,
}: {
  readonly onSelect: ((to: string) => void) | undefined;
  readonly row: ChatRow;
  readonly busy: boolean;
  readonly onCompanion: (target: CompanionTarget) => void;
}): ReactElement {
  const details =
    [
      row.who && row.at ? `With ${row.who}` : '',
      row.status ?? '',
      row.routine === null ? '' : `Started by routine ${row.routine}`,
    ]
      .filter(Boolean)
      .join(' · ') || kindLabels[row.kind];
  const date = row.at ? new Date(row.at) : null;
  const day = date ? chatDay(date) : null;
  const body = (
    <>
      <RowAvatar row={row} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
        <span className="flex min-w-0 items-baseline justify-between gap-2">
          <Text as="span" variant="h5" className="min-w-0" title={row.title} truncate>
            <span className="sr-only">{kindLabels[row.kind]}: </span>
            {row.title}
          </Text>
          {date && row.at ? (
            <time className="shrink-0" dateTime={row.at} title={date.toLocaleString()}>
              <Text
                as="span"
                variant="caption"
                className="tabular-nums"
                tone={row.selected ? 'default' : row.needsYou ? 'accent' : 'muted'}
              >
                {day === 'Today' ? formatTime(date) : day}
              </Text>
            </time>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center justify-between gap-2">
          <Text
            as="span"
            variant="bodySmall"
            tone={row.needsYou || row.selected ? 'default' : 'muted'}
            className={row.needsYou ? 'min-w-0 font-semibold' : 'min-w-0'}
            title={row.draft?.trim() ? row.draft : details}
            truncate
          >
            {row.draft ? (
              <>
                <span className="font-semibold text-accent-text">Draft · </span>
                {row.draft}
              </>
            ) : (
              details
            )}
          </Text>
          {row.unreadCount ? (
            <Text
              as="span"
              variant="caption"
              className="min-w-6 shrink-0 rounded-full bg-accent-fill px-1.5 py-0.5 text-center font-bold text-background"
            >
              {row.unreadCount}
              <span className="sr-only"> unread</span>
            </Text>
          ) : row.needsYou ? (
            <span className="size-2.5 shrink-0 rounded-full bg-accent-fill">
              <span className="sr-only">Needs you</span>
            </span>
          ) : null}
        </span>
      </span>
    </>
  );
  const className = `flex min-h-18 w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2.5 transition-colors active:bg-accent/25 ${row.selected ? 'bg-accent/30 hover:bg-accent/40' : 'hover:bg-foreground/5'} ${focusRing}`;
  return (
    <li className="min-w-0">
      {'to' in row.open && onSelect ? (
        <button
          type="button"
          className={className}
          aria-current={row.selected ? 'page' : undefined}
          onClick={() => {
            if ('to' in row.open) onSelect(row.open.to);
          }}
        >
          {body}
        </button>
      ) : 'to' in row.open ? (
        <Link
          to={row.open.to}
          className={className}
          aria-current={row.selected ? 'page' : undefined}
        >
          {body}
        </Link>
      ) : (
        <button
          type="button"
          className={className}
          aria-current={row.selected ? 'page' : undefined}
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
  onNewDirect,
  automationsOpen,
  onAutomations,
  onPet,
  onSelect,
  onNewGroup,
  compact = false,
  sharing = false,
  children,
}: {
  readonly onSelect?: ((to: string) => void) | undefined;
  readonly onNewGroup?: (() => void) | undefined;
  readonly compact?: boolean;
  readonly sharing?: boolean;
  readonly workspaceId: string;
  readonly data: ConversationRows;
  readonly kind: KindFilter;
  readonly query: string;
  readonly onKind: (kind: KindFilter) => void;
  readonly onNewDirect: () => void;
  readonly automationsOpen: boolean;
  readonly onAutomations: () => void;
  readonly onPet: () => void;
  readonly children: ReactNode;
  readonly onQuery: (query: string) => void;
}): ReactElement {
  const aiConfigured = useAiConfigured();
  const aiReady = aiConfigured && data.pet !== null;
  // Ignore a stale AI filter while AI is off.
  const kind = requestedKind === 'companion' && !aiConfigured ? 'all' : requestedKind;
  const client = useApiClient();
  const navigate = useNavigate();
  const search = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [showThreads, setShowThreads] = useState(false);
  const [newNote, setNewNote] = useState(false);
  const undo = useUndo();

  const failed = 'Could not open the AI conversation. Check your pet connection and try again.';

  async function startNew(): Promise<void> {
    if (busy || !aiReady) return;
    setBusy(true);
    setFailure('');
    try {
      await client.execute(pets.runtime({ operation: 'reset', workspaceId, petId: data.pet.id }));
      setBusy(false);
      onPet();
    } catch {
      setFailure(failed);
      setBusy(false);
    }
  }

  /** Switching to another pet changes the active pet, with an undo action. */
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
      setBusy(false);
      onPet();
    } catch {
      setFailure(failed);
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const shown = data.rows.filter((row) => {
    if (
      kind === 'unread' ? !row.needsYou || row.kind === 'job' : kind !== 'all' && row.kind !== kind
    )
      return false;
    return (
      !needle ||
      [row.title, row.who, row.status, row.draft].some((value) =>
        value?.toLowerCase().includes(needle),
      )
    );
  });
  const needs = shown.filter((row) => row.needsYou);
  const rest = shown.filter((row) => !row.needsYou);
  const split = kind === 'all' && !needle;
  const sections = [
    { label: 'Needs you', rows: needs },
    {
      label: 'Recent',
      rows: split
        ? rest.filter((row) => row.at && row.kind !== 'thread' && row.kind !== 'job')
        : rest,
    },
    { label: 'Pets', rows: split ? rest.filter((row) => !row.at) : [] },
    {
      label: 'Threads and jobs',
      rows: split ? rest.filter((row) => row.kind === 'thread' || row.kind === 'job') : [],
    },
  ].filter((section) => section.rows.length > 0);
  const options = filterOptions.filter((o) =>
    sharing
      ? o.value === 'direct' || o.value === 'group_chat'
      : aiConfigured || o.value !== 'companion',
  );
  const selected = options.find((o) => o.value === kind);
  const actions: MenuEntry[] = [
    { label: 'New message', icon: MessageCircle, onSelect: onNewDirect },
    {
      label: 'Group chat',
      icon: Users,
      onSelect: onNewGroup ?? (() => void navigate(`/w/${workspaceId}/pet/group/new?from=chats`)),
    },
  ];
  if (aiReady && !sharing) {
    actions.push({
      label: 'AI conversation',
      icon: PawPrint,
      disabled: busy,
      onSelect: () => void startNew(),
    });
    actions.push({
      label: 'Chat note',
      icon: MessageSquareText,
      onSelect: () => {
        setNewNote(true);
      },
    });
  }
  const newAction = (
    <Menu label="New chat" items={actions}>
      {(trigger) => (
        <Button
          {...trigger}
          variant="ghost"
          className={compact ? 'w-(--control-lg) shrink-0' : ''}
          aria-label="New chat"
          title="New chat"
        >
          <Icon icon={SquarePen} size="sm" />
          <Text
            as="span"
            variant="bodySmall"
            tone="accent"
            className={compact ? 'sr-only' : 'font-semibold'}
          >
            New chat
          </Text>
        </Button>
      )}
    </Menu>
  );
  const partial = data.failed.length > 0 && data.rows.length > 0;
  const onlyPets = data.failed.every((source) => source.startsWith('conversations with '));
  const problem = onlyPets ? 'Pet history unavailable' : 'Some chats unavailable';
  return (
    <>
      {compact ? null : (
        <header className="flex min-h-19 shrink-0 items-center justify-between gap-2 px-4">
          <Text variant="h3" as="h1">
            {sharing ? 'Send to chat' : 'Chats'}
          </Text>
          {newAction}
        </header>
      )}
      {newNote && aiReady ? (
        <NewChatNote
          sourceWorkspaceIds={[workspaceId]}
          onClose={() => {
            setNewNote(false);
          }}
        />
      ) : null}
      <div className="shrink-0 px-3">
        <div className={compact ? 'flex min-w-0 items-center gap-1 pt-3' : ''}>
          <div className="relative flex min-w-0 flex-1 items-center">
            <span className="pointer-events-none absolute left-3 text-muted">
              <Icon icon={Search} size="sm" />
            </span>
            <Input
              ref={search}
              type="search"
              aria-label="Search chats"
              placeholder="Search chats"
              value={query}
              className="border-divider bg-background pl-10 pr-12"
              onChange={(event) => {
                onQuery(event.currentTarget.value);
              }}
            />
            {query !== '' ? (
              <Button
                variant="subtle"
                className="absolute right-0 w-(--control-md)"
                title="Clear search"
                aria-label="Clear search"
                onClick={() => {
                  onQuery('');
                  search.current?.focus();
                }}
              >
                <Icon icon={X} size="sm" />
              </Button>
            ) : null}
          </div>
          {compact ? newAction : null}
        </div>
        <div className="flex min-w-0 items-center gap-1 py-2">
          {(['all', 'unread'] as const).map((value) => (
            <Button
              key={value}
              variant={kind === value ? 'ghost' : 'subtle'}
              aria-pressed={kind === value}
              className={`h-9 shrink-0 px-2.5 ${kind === value ? 'bg-accent/15' : ''}`}
              onClick={() => {
                onKind(value);
              }}
            >
              <Text
                as="span"
                variant="bodySmall"
                tone={kind === value ? 'accent' : 'muted'}
                className="font-semibold"
              >
                {value === 'all' ? 'All' : 'Unread'}
              </Text>
            </Button>
          ))}
          <Menu
            label="Kind of chat"
            items={options.map((option) => ({
              label: option.label,
              role: 'menuitemradio',
              checked: option.value === kind,
              onSelect: () => {
                onKind(option.value);
              },
            }))}
          >
            {(trigger) => (
              <Button
                {...trigger}
                variant={selected ? 'ghost' : 'subtle'}
                title="Filter by type"
                aria-label={selected ? `Filter by type, ${selected.label}` : 'Filter by type'}
                className={`ml-auto h-9 min-w-0 gap-1 px-2 ${selected ? 'bg-accent/15' : ''}`}
              >
                <Text
                  as="span"
                  variant="bodySmall"
                  tone={selected ? 'accent' : 'muted'}
                  className="min-w-0 font-semibold"
                  truncate
                >
                  {selected?.label ?? 'Type'}
                </Text>
                <Icon icon={ChevronDown} size="sm" />
              </Button>
            )}
          </Menu>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {failure !== '' ? (
          <div className="flex items-start gap-1 px-2 py-2">
            <Text variant="note" role="alert">
              {failure}
            </Text>
            <Button
              variant="subtle"
              aria-label="Dismiss error"
              title="Dismiss error"
              onClick={() => {
                setFailure('');
              }}
            >
              <Icon icon={X} size="sm" />
            </Button>
          </div>
        ) : null}
        {data.loading && shown.length === 0 ? (
          <LoadingPanel label="chats" />
        ) : data.failed.length > 0 && data.rows.length === 0 ? (
          <ErrorPanel
            title="Chats could not be loaded"
            detail="Check your connection and try again."
            action={<Button onClick={data.retry}>Try again</Button>}
          />
        ) : shown.length === 0 ? (
          <EmptyPanel
            title={
              needle
                ? 'Nothing matches'
                : kind === 'unread'
                  ? 'All caught up'
                  : selected
                    ? `No ${selected.label.toLowerCase()}`
                    : 'No chats yet'
            }
            detail={
              needle
                ? 'Try a different name or clear the search.'
                : kind === 'unread'
                  ? 'There are no unread chats.'
                  : kind === 'all'
                    ? 'Choose New chat to start a conversation.'
                    : emptyByKind[kind]
            }
          />
        ) : (
          sections.map((group) => {
            const secondary = group.label === 'Threads and jobs' && sections.length > 1;
            return (
              <section key={group.label} aria-label={group.label} className="min-w-0">
                {secondary ? (
                  <Button
                    className="mt-2 w-full justify-start gap-2 px-3"
                    variant="subtle"
                    aria-expanded={showThreads}
                    onClick={() => {
                      setShowThreads((open) => !open);
                    }}
                  >
                    <Icon icon={showThreads ? ChevronDown : ChevronRight} size="sm" />
                    <Text as="span" variant="bodySmall" tone="muted" className="flex-1 text-left">
                      {group.label}
                    </Text>
                    <Text as="span" variant="note" tone="muted">
                      {group.rows.length}
                    </Text>
                  </Button>
                ) : (
                  <Text
                    variant="note"
                    tone="muted"
                    as="h2"
                    className={
                      (group.label === 'Recent' && needs.length === 0) || sections.length === 1
                        ? 'sr-only'
                        : 'px-3 pb-1 pt-3 font-semibold'
                    }
                  >
                    {group.label}
                  </Text>
                )}
                {secondary && !showThreads ? null : (
                  <ul className="flex min-w-0 flex-col gap-1">
                    {group.rows.map((row) => (
                      <Row
                        key={row.key}
                        row={row}
                        onSelect={onSelect}
                        busy={busy}
                        onCompanion={(target) => void openCompanion(target)}
                      />
                    ))}
                  </ul>
                )}
              </section>
            );
          })
        )}
        {data.cutOff.map((sentence) => (
          <Text key={sentence} variant="note" tone="muted">
            {sentence}
          </Text>
        ))}
        {data.canLoadMore && kind !== 'direct' && kind !== 'companion' ? (
          <Button variant="ghost" disabled={data.loadingMore} onClick={data.loadMore}>
            {data.loadingMore ? 'Loading older chats…' : 'Show older chats'}
          </Button>
        ) : null}
        {children}
      </div>
      {sharing ? null : (
        <footer className="flex shrink-0 items-center gap-2 border-t border-divider px-3 py-2">
          <Button
            variant={automationsOpen ? 'ghost' : 'subtle'}
            aria-pressed={automationsOpen}
            className={`min-w-0 flex-1 justify-start gap-2 ${automationsOpen ? 'bg-view-selected' : ''}`}
            onClick={onAutomations}
          >
            <Icon icon={Workflow} size="sm" />
            <Text variant="bodySmall" className="flex-1 text-left" as="span">
              Automations
            </Text>
            <Icon icon={ChevronRight} size="sm" />
          </Button>
          {partial && (kind === 'all' || !onlyPets || kind === 'companion') ? (
            <Popover
              label={problem}
              className="w-72"
              trigger={(trigger) => (
                <Button {...trigger} variant="subtle" aria-label={problem} title={problem}>
                  <Icon icon={AlertCircle} size="sm" />
                </Button>
              )}
            >
              <div className="flex flex-col items-start gap-2">
                <Text variant="h5">{problem}</Text>
                <Text variant="bodySmall" role="alert">
                  Could not load {data.failed.join(', ')}.
                </Text>
                <Button variant="secondary" onClick={data.retry}>
                  Try again
                </Button>
              </div>
            </Popover>
          ) : null}
        </footer>
      )}
    </>
  );
}
