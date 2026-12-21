import { Icon, Text, cn, focusRing, inkWashStates, useUndo } from '@nix/ui';
import {
  CalendarClock,
  CalendarDays,
  CircleCheck,
  LayoutDashboard,
  MessagesSquare,
  Columns2,
  FilePlus,
  FolderInput,
  ChevronRight,
  LayoutTemplate,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';

import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { itemPresentation } from '../items/item-presentation';
import { HomebaseContinuation } from './homebase-continuation';
import type { WorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { recentItems } from '@nix/web-foundation/lib/recent-items';
import { useOpenItem } from '../tabs/use-open-item';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';

/** The ISO 8601 week number of a local date: weeks start on Monday, week 1 holds 4 January. */
export function isoWeek(date: Date): number {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

function greeting(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function useLocalTime(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = new Date(now);
    next.setHours(now.getHours() + 1, 0, 0, 0);
    const timeout = window.setTimeout(() => {
      setNow(new Date());
    }, next.getTime() - Date.now());
    return () => {
      window.clearTimeout(timeout);
    };
  }, [now]);
  return now;
}

interface Action {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  readonly icon: LucideIcon;
  readonly to?: string;
  readonly onSelect?: () => void;
}

/**
 * The workspace's start screen, shown while no item is open: a greeting, the actions people start
 * a session with beside the items they opened last on this browser. One column on a phone.
 */
export function Homebase({
  tree,
  onImport,
  onOpenStructured,
}: {
  readonly tree: WorkspaceTree;
  readonly onOpenStructured: () => void;
  readonly onImport: () => void;
}): ReactNode {
  const { workspaceId, workspace } = useWorkspace();
  const { openPreview } = useOpenItem();
  const navigate = useNavigate();
  const undo = useUndo();
  const name = useSessionStore((state) => state.profile?.name.trim() ?? '');
  const firstName = name.includes('@') ? '' : name.split(/\s+/)[0];
  const { hiddenSet } = useHiddenItems();
  const [history] = useState(() => recentItems(workspaceId));
  const [latest, ...earlier] = history.filter((entry) => !hiddenSet.has(entry.itemId));
  const now = useLocalTime();
  const home = `/w/${workspaceId}`;

  function createNote(): void {
    void tree.create(null, 'Untitled note').then((outcome) => {
      if (outcome.id !== null) {
        const createdId = outcome.id;
        openPreview(createdId);
        undo.push('Created "Untitled note"', async () => {
          const removed = await tree.remove(createdId);
          if (removed.refusal === null) void navigate(home);
          else publishNotice({ key: 'new-note-undo-failed', message: removed.refusal });
        });
      } else
        publishNotice({
          key: 'new-note-failed',
          message: outcome.refusal ?? 'That could not be created.',
        });
    });
  }

  const quick: Action[] = [
    {
      key: 'my-day',
      label: 'My Day',
      detail: 'Plan your day',
      icon: LayoutDashboard,
      to: `${home}/my-day`,
    },

    {
      key: 'note',
      label: tree.isCreating ? 'Creating…' : 'New note',
      detail: 'Start writing',
      icon: FilePlus,
      onSelect: createNote,
    },
    ...(workspace.canUseDailyNotes
      ? [
          {
            key: 'daily',
            label: "Today's note",
            detail: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' }).format(
              now,
            ),
            icon: CalendarClock,
            to: `${home}/daily`,
          },
        ]
      : []),
  ];
  const more: Action[] = [
    {
      key: 'chats',
      label: 'Chats',
      detail: 'Every conversation and automation in one place',
      icon: MessagesSquare,
      to: `${home}/chats`,
    },
    {
      key: 'habits',
      label: 'Habits',
      detail: 'Track and complete habits from every source',
      icon: CircleCheck,
      to: `${home}/habits`,
    },
    {
      key: 'calendar',
      label: 'Calendar',
      detail: 'Events and dated items',
      icon: CalendarDays,
      to: `${home}/calendar`,
    },
    {
      key: 'structured',
      label: 'New list, board or tracker',
      detail: 'Choose a layout for tasks, habits or forms',
      icon: Columns2,
      onSelect: onOpenStructured,
    },
    {
      key: 'templates',
      label: 'Templates',
      detail: 'Start from a saved structure',
      icon: LayoutTemplate,
      to: `${home}/templates`,
    },
    {
      key: 'import',
      label: 'Import',
      detail: 'Notes, documents or an archive',
      icon: FolderInput,
      onSelect: onImport,
    },
    {
      key: 'settings',
      label: 'Settings',
      detail: 'This workspace and your account',
      icon: Settings,
      to: `${home}/settings`,
    },
  ];

  return (
    <div className="@container mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-7 px-5 pt-7 pb-10 sm:px-7 sm:pt-9 lg:px-10 lg:pt-11">
      <header className="flex min-w-0 flex-col gap-2">
        <Text as="h1" variant="h1" className="min-w-0 wrap-anywhere @max-xl:text-2xl">
          {greeting(now.getHours())}
          {firstName ? `, ${firstName}` : ''}
        </Text>
        <div className="flex min-w-0 items-center gap-2 @xl:gap-3">
          <Text as="p" variant="body" tone="muted" className="text-base @xl:text-md">
            {new Intl.DateTimeFormat(undefined, {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
            }).format(now)}
          </Text>
          <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-divider" />
          <Text as="p" variant="kicker" tone="muted" className="shrink-0 font-semibold">
            Week {isoWeek(now)}
          </Text>
        </div>
      </header>

      <section aria-labelledby="homebase-start" className="flex min-w-0 flex-col gap-3 @xl:gap-4">
        <Text as="h2" variant="h6" id="homebase-start" className="sr-only">
          Start something
        </Text>
        {latest ? (
          <HomebaseContinuation
            key={latest.itemId}
            recent={latest}
            tree={tree}
            hidden={hiddenSet}
            onOpen={() => {
              openPreview(latest.itemId, latest.viewId);
            }}
          />
        ) : null}
        <ul
          className={cn('grid gap-2 @xl:gap-4', quick.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}
        >
          {quick.map((action, index) => (
            <li key={action.key} className="min-w-0">
              <HomeAction
                action={action}
                kind={index === 0 ? 'primary' : 'quick'}
                disabled={action.key === 'note' && (tree.status !== 'ready' || tree.isCreating)}
              />
            </li>
          ))}
        </ul>
      </section>

      <div className="grid min-w-0 gap-7 @xl:mt-2 @xl:grid-cols-5 @xl:gap-8 @3xl:gap-12">
        <section aria-labelledby="homebase-recent" className="min-w-0 @xl:col-span-3">
          <Text as="h2" variant="h4" id="homebase-recent" className="border-b border-divider pb-3">
            Recently viewed
          </Text>
          {earlier.length === 0 ? (
            <div className="flex flex-col gap-1 py-4">
              <Text variant="bodySmall">
                {latest ? 'Your last item is above.' : 'Notes you open show up here.'}
              </Text>
              <Text variant="note" tone="muted">
                Start with a new note, or pick one in the Explorer.
              </Text>
            </div>
          ) : (
            <ul>
              {earlier.map((entry) => {
                const item = tree.find(entry.itemId);
                const title = (item?.title ?? entry.title) || 'Untitled';
                const parent =
                  item?.parentId == null || hiddenSet.has(item.parentId)
                    ? null
                    : tree.find(item.parentId);
                return (
                  <li key={entry.itemId} className="border-b border-divider">
                    <button
                      type="button"
                      className={cn(
                        'flex min-h-14 w-full min-w-0 items-center gap-3 rounded-sm py-2 text-left',
                        inkWashStates,
                        focusRing,
                      )}
                      onClick={() => {
                        openPreview(entry.itemId, entry.viewId);
                      }}
                    >
                      <Icon
                        icon={itemPresentation(item, entry.viewKind ?? entry.viewId).icon}
                        size="sm"
                        className="shrink-0 text-accent-text"
                      />
                      <Text
                        as="span"
                        variant="bodySmall"
                        truncate
                        className="min-w-0 flex-1 font-medium"
                      >
                        {title}
                      </Text>
                      {parent && parent.id !== latest?.itemId ? (
                        <Text as="span" variant="note" tone="muted" truncate className="max-w-1/3">
                          {parent.title || 'Untitled'}
                        </Text>
                      ) : null}
                      <Icon icon={ChevronRight} size="sm" className="shrink-0 text-muted" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section aria-labelledby="homebase-more" className="min-w-0 @xl:col-span-2">
          <Text as="h2" variant="h4" id="homebase-more" className="border-b border-divider pb-3">
            More
          </Text>
          <ul className="pt-1">
            {more.map((action) => (
              <li key={action.key}>
                <HomeAction action={action} kind="more" />
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function HomeAction({
  action,
  kind,
  disabled = false,
}: {
  readonly action: Action;
  readonly kind: 'primary' | 'quick' | 'more';
  readonly disabled?: boolean;
}): ReactNode {
  const primary = kind === 'primary';
  const small = kind === 'more';
  const className = cn(
    'flex w-full min-w-0 items-center gap-2 rounded-lg no-underline disabled:opacity-45 motion-safe:transition-colors',
    small
      ? ['min-h-(--control-lg) gap-3 py-1 text-left', inkWashStates]
      : [
          'h-full min-h-24 flex-col justify-center rounded-card border px-1.5 py-3 text-center @xl:flex-row @xl:justify-start @xl:gap-3 @xl:px-4 @xl:text-left',
          primary
            ? 'border-accent-fill bg-accent-fill hover:bg-accent-fill-hover active:bg-accent-fill-hover'
            : 'border-divider bg-background hover:bg-surface active:bg-accent/10',
        ],
    focusRing,
  );
  const body = (
    <>
      <span
        className={cn(
          'flex shrink-0 items-center justify-center text-accent-text',
          !small && '@xl:size-10 @xl:rounded-lg @xl:bg-accent/10',
          primary && 'text-background @xl:bg-background/10',
        )}
      >
        <Icon icon={action.icon} size={small ? 'sm' : 'md'} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <Text
          as="span"
          variant={small ? 'bodySmall' : 'h5'}
          className={cn(!small && 'text-base @xl:text-md', primary && 'text-background')}
        >
          {action.label}
        </Text>
        {small ? null : (
          <Text
            as="span"
            variant="note"
            tone={primary ? 'default' : 'muted'}
            className={cn('hidden @xl:block', primary && 'text-background')}
          >
            {action.detail}
          </Text>
        )}
      </span>
    </>
  );
  return action.to === undefined ? (
    <button
      type="button"
      className={className}
      disabled={disabled}
      onClick={action.onSelect}
      title={small ? action.detail : undefined}
    >
      {body}
    </button>
  ) : (
    <Link to={action.to} className={className} title={small ? action.detail : undefined}>
      {body}
    </Link>
  );
}
