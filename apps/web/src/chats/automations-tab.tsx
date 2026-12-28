import {
  automations,
  isNixApiError,
  type AutomationRuleResponse,
  type AutomationRunResponse,
} from '@nix/api-client';
import { Button, Icon, Input, Text, focusRing, useUndo } from '@nix/ui';
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  CalendarClock,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleX,
  Clock3,
  CornerDownRight,
  FilePlus2,
  FileText,
  FileUp,
  History,
  MessageCircle,
  MessagesSquare,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  EmptyPanel,
  ErrorPanel,
  LoadingPanel,
} from '@nix/web-foundation/components/states/status-panels';
import {
  chatAction,
  chatCanvas,
  chatGutter,
  chatHeader,
} from '@nix/web-foundation/layout/chat-surface';
import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useMutedContainerTitles } from '@nix/web-settings/settings/notifications/use-muted-container-titles';
import type { LaunchNavigationState } from '@nix/web-workspaces/launch/launch-intent';
import {
  actionTexts,
  canRunFromChats,
  originText,
  outcomeText,
  reasonText,
  ruleWarning,
  triggerText,
} from './automation-wording';
import { ChatBack } from './chat-details';
import { useLoad, type Load } from './use-load';

type Rule = AutomationRuleResponse;

function triggerAppearance(type: unknown): [LucideIcon, string] {
  switch (type) {
    case 'schedule':
      return [Clock3, 'bg-series-1/45'];
    case 'date_arrives':
      return [CalendarClock, 'bg-series-2/45'];
    case 'property_changed':
      return [SlidersHorizontal, 'bg-series-5/35'];
    case 'file_uploaded':
      return [FileUp, 'bg-series-3/40'];
    case 'item_created':
      return [FilePlus2, 'bg-series-3/40'];
    case 'message_received':
      return [MessagesSquare, 'bg-series-4/35'];
    case 'comment_added':
      return [MessageCircle, 'bg-series-4/35'];
    default:
      return [Workflow, 'bg-accent/15'];
  }
}

/** What an update body carries: the rule as Core stored it, with one field changed. */
function ruleInput(rule: Rule, enabled: boolean) {
  return {
    name: rule.name,
    enabled,
    scopeItemId: rule.scopeItemId,
    trigger: rule.trigger,
    conditions: rule.conditions,
    actions: rule.actions,
  };
}

function Runs({ ruleId }: { readonly ruleId: string }): ReactElement {
  const client = useApiClient();
  const first = useLoad(`runs:${ruleId}`, (api, signal) =>
    api.query(automations.runs(ruleId), { signal, forceRefresh: true }),
  );
  const [more, setMore] = useState<{
    items: AutomationRunResponse[];
    cursor: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  if (first.state.status === 'loading') return <Text role="status">Loading runs…</Text>;
  if (first.state.status === 'error') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Text role="alert">Runs could not be loaded.</Text>
        <Button variant="secondary" onClick={first.reload}>
          Try again
        </Button>
      </div>
    );
  }
  const items = [...first.state.data.items, ...(more?.items ?? [])];
  const cursor = more === null ? first.state.data.nextCursor : more.cursor;
  if (items.length === 0) return <Text tone="muted">It has not run yet.</Text>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul aria-label="Recent runs" className="flex min-w-0 flex-col divide-y divide-divider">
        {items.map((run) => {
          const reason = reasonText(run.reason);
          return (
            <li key={run.id} className="flex min-w-0 items-start gap-2 py-2">
              <Icon
                icon={
                  run.status === 'failed'
                    ? CircleX
                    : run.status === 'succeeded' || run.status === 'noop'
                      ? CircleCheck
                      : CirclePause
                }
                size="sm"
                className={`mt-0.5 shrink-0 ${run.status === 'failed' ? 'text-danger' : 'text-accent-text'}`}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <Text variant="bodySmall" as="span">
                    {outcomeText(run.status)} · {originText(run.origin)}
                  </Text>
                  <time dateTime={run.createdAt} title={new Date(run.createdAt).toLocaleString()}>
                    <Text variant="note" tone="muted" as="span">
                      {formatRelativeTime(new Date(run.createdAt))}
                    </Text>
                  </time>
                </div>
                {reason === null ? null : (
                  <Text variant="note" tone="muted">
                    {reason}
                  </Text>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {moreFailed ? <Text role="alert">More runs could not be loaded.</Text> : null}
      {cursor === null ? null : (
        <Button
          variant="secondary"
          className="self-start"
          disabled={loadingMore}
          onClick={() => {
            if (loadingMore) return;
            setLoadingMore(true);
            setMoreFailed(false);
            client
              .query(automations.runs(ruleId, cursor), { forceRefresh: true })
              .then((page) => {
                setMore((current) => ({
                  items: [...(current?.items ?? []), ...page.items],
                  cursor: page.nextCursor,
                }));
              })
              .catch(() => {
                setMoreFailed(true);
              })
              .finally(() => {
                setLoadingMore(false);
              });
          }}
        >
          {loadingMore ? 'Loading…' : 'Show more'}
        </Button>
      )}
    </div>
  );
}

function RuleRow({
  rule,
  workspaceId,
  when,
  actions,
  onReload,
  runsVersion,
  scopeTitle,
  readOnly,
  onSaved,
  onRemoved,
  onRefused,
}: {
  readonly rule: Rule;
  readonly workspaceId: string;
  readonly when: string;
  readonly actions: readonly string[];
  readonly onReload: () => void;
  readonly runsVersion: number;
  readonly scopeTitle: string | null;
  readonly readOnly: boolean;
  readonly onSaved: (rule: Rule) => void;
  readonly onRemoved: (ruleId: string) => void;
  readonly onRefused: () => void;
}): ReactElement {
  const client = useApiClient();
  const undo = useUndo();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'toggle' | 'run' | 'delete' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [asked, setAsked] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  // The question replaces the Delete button and the answer replaces the question, so focus is
  // carried across: to "Keep it" (the default) when asked, back to Delete when it is kept.
  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (asked) deleteButton.current?.focus();
  }, [confirming, asked]);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');

  function keep(): void {
    setConfirming(false);
    setAsked(true);
  }

  function cancelDelete(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'Escape' && busy === null) {
      event.stopPropagation();
      keep();
    }
  }

  const refused = (cause: unknown): string => {
    if (isNixApiError(cause) && cause.status === 403) {
      onRefused();
      return 'You can see this automation but not change it.';
    }
    return 'That did not work. Try again.';
  };

  async function toggle(): Promise<void> {
    if (busy !== null) return;
    setBusy('toggle');
    setFailure('');
    setNote('');
    const enabled = !rule.enabled;
    try {
      const saved = await client.execute(
        automations.update(rule.id, rule.revision, ruleInput(rule, enabled)),
      );
      onSaved(saved);
      // The undo reads the rule again, so edits made since stay.
      undo.push(`${enabled ? 'Turned on' : 'Turned off'} ${rule.name}`, async () => {
        const current = await client.query(automations.get(rule.id), { forceRefresh: true });
        onSaved(
          await client.execute(
            automations.update(current.id, current.revision, ruleInput(current, !enabled)),
          ),
        );
      });
    } catch (cause) {
      setFailure(refused(cause));
    } finally {
      setBusy(null);
    }
  }

  async function runNow(): Promise<void> {
    if (busy !== null) return;
    setBusy('run');
    setFailure('');
    setNote('');
    try {
      const run = await client.execute(automations.run(rule.id));
      setNote(`${rule.name} · ${outcomeText(run.status)}. ${reasonText(run.reason) ?? ''}`.trim());
      onReload();
    } catch (cause) {
      setFailure(refused(cause));
    } finally {
      setBusy(null);
    }
  }

  async function remove(): Promise<void> {
    if (busy !== null) return;
    setBusy('delete');
    setFailure('');
    setNote('');
    try {
      await client.execute(automations.remove(rule.id));
      onRemoved(rule.id);
      undo.notify(`Deleted ${rule.name}.`);
    } catch (cause) {
      setFailure(refused(cause));
      setBusy(null);
    }
  }

  const warning = ruleWarning(rule.disabledReason, rule.consecutiveFailures);
  const [glyph, tint] = triggerAppearance(rule.trigger.type);
  const switchLabel = rule.enabled ? 'On' : 'Off';
  return (
    <li className="flex min-w-0 flex-col gap-2 py-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className={`grid size-11 shrink-0 place-items-center rounded-full ${tint}`}>
          <Icon icon={glyph} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <Text as="h3" variant="h5" className="min-w-0 flex-1 wrap-anywhere">
              {rule.name}
            </Text>
            {readOnly ? (
              <Text as="span" variant="bodySmall" tone="muted">
                {switchLabel}
              </Text>
            ) : (
              <Button
                variant={rule.enabled ? 'ghost' : 'subtle'}
                disabled={busy !== null || confirming}
                aria-label={`${rule.enabled ? 'Turn off' : 'Turn on'} ${rule.name}`}
                title={rule.enabled ? 'Turn off' : 'Turn on'}
                className="shrink-0 gap-1.5 px-2"
                onClick={() => void toggle()}
              >
                <Text as="span" variant="bodySmall" tone={rule.enabled ? 'accent' : 'muted'}>
                  {busy === 'toggle' ? 'Saving…' : switchLabel}
                </Text>
                <Icon icon={rule.enabled ? ToggleRight : ToggleLeft} size="lg" />
              </Button>
            )}
          </div>
          <Text variant="bodySmall" className="wrap-anywhere">
            {when}
          </Text>
          {actions.map((action, index) => (
            <div
              key={index}
              className="mt-1 flex min-w-0 items-start gap-1.5 wrap-anywhere text-muted"
            >
              <Icon icon={CornerDownRight} size="sm" className="mt-0.5 shrink-0" />
              <Text as="span" variant="bodySmall" tone="muted">
                {action}
              </Text>
            </div>
          ))}
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {rule.scopeItemId === null ? null : (
              <Link
                to={`/w/${workspaceId}?item=${rule.scopeItemId}`}
                className={`inline-flex min-w-0 items-center gap-1 rounded-sm text-accent-text hover:underline ${focusRing}`}
              >
                <Icon icon={FileText} size="sm" />
                <Text
                  as="span"
                  variant="note"
                  tone="accent"
                  className="min-w-0"
                  truncate
                  title={scopeTitle ?? 'Open the item'}
                >
                  {scopeTitle ?? 'Open the item'}
                </Text>
              </Link>
            )}
            <Text as="span" variant="note" tone="muted">
              {rule.lastRunAt === null ? (
                'No runs yet'
              ) : (
                <>
                  Last run{' '}
                  <time dateTime={rule.lastRunAt} title={new Date(rule.lastRunAt).toLocaleString()}>
                    {formatRelativeTime(new Date(rule.lastRunAt))}
                  </time>
                </>
              )}
            </Text>
          </div>
        </div>
      </div>
      {warning ? (
        <div className="flex items-start gap-2 rounded-md bg-series-2/15 px-3 py-2 @lg:ml-14">
          <Icon icon={CircleAlert} size="sm" className="mt-0.5 shrink-0" />
          <Text role="status" variant="bodySmall">
            {warning}
          </Text>
        </div>
      ) : null}
      {confirming && !readOnly ? (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 rounded-md bg-danger/10 p-3 @lg:ml-14">
          <Text variant="bodySmall" role="alert" className="w-full">
            Delete {rule.name} and its run history? This can’t be undone.
          </Text>
          <Button
            ref={keepButton}
            variant="ghost"
            disabled={busy !== null}
            onKeyDown={cancelDelete}
            onClick={keep}
          >
            Keep it
          </Button>
          <Button
            variant="danger"
            aria-label={`Delete ${rule.name}`}
            disabled={busy !== null}
            onKeyDown={cancelDelete}
            onClick={() => void remove()}
          >
            {busy === 'delete' ? 'Deleting…' : 'Delete'}
          </Button>
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-1 @lg:ml-12">
          <Button
            variant="subtle"
            aria-expanded={open}
            className="mr-auto gap-1.5 px-2"
            onClick={() => {
              setOpen((value) => !value);
            }}
          >
            <Icon icon={open ? ChevronDown : History} size="sm" />
            <Text as="span" variant="bodySmall" tone="muted">
              {open ? 'Hide runs' : 'Show runs'}
              <span className="sr-only"> of {rule.name}</span>
            </Text>
          </Button>
          {!readOnly ? (
            <>
              {canRunFromChats(rule) ? (
                <Button
                  variant="ghost"
                  disabled={busy !== null}
                  aria-label={`Run ${rule.name} now`}
                  className="gap-1.5 px-2"
                  onClick={() => void runNow()}
                >
                  <Icon icon={Play} size="sm" />
                  <Text as="span" variant="bodySmall" tone="accent">
                    {busy === 'run' ? 'Running…' : 'Run now'}
                  </Text>
                </Button>
              ) : null}
              <Button
                variant="subtle"
                ref={deleteButton}
                className={chatAction}
                disabled={busy !== null}
                aria-label={`Delete ${rule.name}`}
                title="Delete automation"
                onClick={() => {
                  setConfirming(true);
                }}
              >
                <Icon icon={Trash2} size="sm" />
              </Button>
            </>
          ) : null}
        </div>
      )}
      {note ? (
        <Text role="status" variant="note" tone="muted" className="@lg:ml-14">
          {note}
        </Text>
      ) : null}
      {failure ? (
        <Text role="alert" variant="bodySmall" className="text-danger @lg:ml-14">
          {failure}
        </Text>
      ) : null}
      {open ? (
        <div className="rounded-lg bg-surface-raised px-3 py-2 @lg:ml-14">
          <Runs key={runsVersion} ruleId={rule.id} />
        </div>
      ) : null}
    </li>
  );
}

type StatusFilter = 'All' | 'Active' | 'Off';

export function AutomationsTab({
  workspaceId,
  rules,
  onBack,
}: {
  readonly workspaceId: string;
  readonly rules: {
    readonly state: Load<Rule[]>;
    readonly reload: () => void;
    readonly update: (change: (rules: Rule[]) => Rule[]) => void;
  };
  readonly onBack: () => void;
}): ReactElement {
  const { saved } = usePetSettings();
  const pet = saved?.settings.enabled
    ? saved.settings.profiles.find((entry) => entry.id === saved.settings.activePetId)
    : undefined;
  const [runsVersion, setRunsVersion] = useState(0);
  const [readOnly, setReadOnly] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>('All');
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const state = rules.state;
  const list = state.status === 'ready' ? state.data : [];
  const scopeIds = [
    ...new Set(list.flatMap((rule) => (rule.scopeItemId === null ? [] : [rule.scopeItemId]))),
  ];
  const { containers } = useMutedContainerTitles(scopeIds);
  const titles = new Map(containers.map((entry) => [entry.id, entry.title]));
  const activeCount = list.filter((rule) => rule.enabled).length;
  const needle = query.trim().toLowerCase();
  const visible = list.flatMap((rule) => {
    if (filter !== 'All' && (filter === 'Active') !== rule.enabled) return [];
    const scopeTitle = rule.scopeItemId === null ? null : (titles.get(rule.scopeItemId) ?? null);
    const when = triggerText(rule.trigger, scopeTitle);
    const actions = actionTexts(rule.actions, rule.trigger, scopeTitle, pet?.name ?? 'your pet');
    if (
      needle &&
      ![rule.name, scopeTitle, when, ...actions].some((label) =>
        label?.toLowerCase().includes(needle),
      )
    )
      return [];
    return [{ rule, scopeTitle, when, actions }];
  });

  function refresh(): void {
    setRunsVersion((current) => current + 1);
    rules.reload();
  }

  function findTask(): void {
    void navigate(
      { pathname: location.pathname, search: location.search },
      {
        state: { openSearch: true } satisfies LaunchNavigationState,
        replace: true,
      },
    );
  }

  return (
    <section
      ref={heading}
      tabIndex={-1}
      aria-label="Workspace automations"
      className={`${chatCanvas} @container flex min-h-0 min-w-0 flex-1 flex-col`}
    >
      <header className={chatHeader}>
        <ChatBack onBack={onBack} />
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-series-3/40">
          <Icon icon={Workflow} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <Text as="h2" variant="h4">
            Automations
          </Text>
          <Text as="span" variant="note" tone="muted" className="tabular-nums" truncate>
            {list.length
              ? `${String(activeCount)} of ${String(list.length)} active`
              : 'Your workspace rules'}
          </Text>
        </div>
        {list.length > 0 ? (
          <Button
            variant="subtle"
            title="Refresh automations"
            aria-label="Refresh automations"
            className={chatAction}
            onClick={refresh}
          >
            <Icon icon={RefreshCw} size="sm" />
          </Button>
        ) : null}
      </header>
      <div className={`${chatGutter} min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain`}>
        <div className="mx-auto flex min-h-full w-full min-w-0 max-w-4xl flex-col py-4">
          {state.status === 'loading' ? (
            <LoadingPanel label="automations" />
          ) : state.status === 'error' ? (
            state.forbidden ? (
              <EmptyPanel
                title="Automations are not available to you"
                detail="You cannot see the automations of this workspace."
              />
            ) : (
              <ErrorPanel
                title="Automations could not be loaded"
                detail="Check your connection and try again."
                action={<Button onClick={rules.reload}>Try again</Button>}
              />
            )
          ) : list.length === 0 ? (
            <div className="m-auto flex w-full max-w-sm flex-col items-center gap-3 py-6 text-center">
              <div aria-hidden className="mb-2 flex items-center gap-2 text-muted">
                <span className="grid size-12 place-items-center rounded-full bg-series-1/40 text-foreground">
                  <Icon icon={Clock3} />
                </span>
                <Icon icon={ArrowRight} size="sm" />
                <span className="grid size-20 place-items-center rounded-full bg-series-4/35 text-foreground">
                  {pet?.appearance ? (
                    <PetAvatar
                      appearance={pet.appearance}
                      motion="reduced"
                      size="compact"
                      label=""
                    />
                  ) : (
                    <Icon icon={Workflow} size="lg" />
                  )}
                </span>
                <Icon icon={ArrowRight} size="sm" />
                <span className="grid size-12 place-items-center rounded-full bg-series-2/45 text-foreground">
                  <Icon icon={Bell} />
                </span>
              </div>
              <Text as="h3" variant="h3">
                No automations yet
              </Text>
              {pet ? (
                <>
                  <Text variant="bodySmall" tone="muted">
                    Open a task and use {pet.name}’s job options to schedule a reminder or a daily
                    update.
                  </Text>
                  <Button className="mt-2" onClick={findTask}>
                    <Icon icon={Search} size="sm" />
                    Find a task
                  </Button>
                </>
              ) : (
                <Text variant="bodySmall" tone="muted">
                  Your rules and their run history will appear here.
                </Text>
              )}
            </div>
          ) : (
            <>
              <div className="flex min-w-0 flex-col gap-2 pb-3 @lg:flex-row @lg:items-center @lg:justify-between">
                <div className="relative flex min-w-0 flex-1 items-center @lg:max-w-sm">
                  <span className="pointer-events-none absolute left-3 text-muted">
                    <Icon icon={Search} size="sm" />
                  </span>
                  <Input
                    ref={search}
                    type="search"
                    aria-label="Search automations"
                    placeholder="Search automations"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.currentTarget.value);
                    }}
                    className="border-divider bg-background pl-10"
                  />
                </div>
                <div
                  role="group"
                  aria-label="Filter automations"
                  className="flex shrink-0 items-center gap-1"
                >
                  {(['All', 'Active', 'Off'] as const).map((value) => (
                    <Button
                      key={value}
                      variant={filter === value ? 'ghost' : 'subtle'}
                      aria-pressed={filter === value}
                      className={`h-9 px-3 any-pointer-coarse:min-h-(--control-lg) ${filter === value ? 'bg-accent/15' : ''}`}
                      onClick={() => {
                        setFilter(value);
                      }}
                    >
                      <Text
                        as="span"
                        variant="bodySmall"
                        tone={filter === value ? 'accent' : 'muted'}
                        className="font-semibold"
                      >
                        {value}
                      </Text>
                    </Button>
                  ))}
                </div>
              </div>
              {readOnly ? (
                <Text role="status">You can see these automations but not change them.</Text>
              ) : null}
              {visible.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 py-6">
                  <Text as="h3" variant="h4">
                    No matching automations
                  </Text>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setQuery('');
                      setFilter('All');
                      search.current?.focus();
                    }}
                  >
                    Clear filters
                  </Button>
                </div>
              ) : (
                <ul
                  aria-label="Automations"
                  className="flex min-w-0 flex-col divide-y divide-divider"
                >
                  {visible.map(({ rule, scopeTitle, when, actions }) => (
                    <RuleRow
                      key={rule.id}
                      rule={rule}
                      workspaceId={workspaceId}
                      when={when}
                      actions={actions}
                      scopeTitle={scopeTitle}
                      readOnly={readOnly}
                      onReload={refresh}
                      runsVersion={runsVersion}
                      onSaved={(updated) => {
                        rules.update((current) =>
                          current.map((entry) => (entry.id === updated.id ? updated : entry)),
                        );
                      }}
                      onRemoved={(ruleId) => {
                        rules.update((current) => current.filter((entry) => entry.id !== ruleId));
                        heading.current?.focus();
                      }}
                      onRefused={() => {
                        setReadOnly(true);
                      }}
                    />
                  ))}
                </ul>
              )}
              {pet && !readOnly && visible.length > 0 ? (
                <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 border-t border-divider pt-3">
                  <Text variant="note" tone="muted">
                    Create or change a pet routine in a task’s pet dialog.
                  </Text>
                  <Button variant="ghost" onClick={findTask} className="px-1">
                    <Text as="span" variant="note" tone="accent" className="font-semibold">
                      Find a task
                    </Text>
                    <Icon icon={ArrowUpRight} size="sm" />
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
