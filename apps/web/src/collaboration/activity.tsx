import { collaboration, type ActivityFilter, type ActivityPage } from '@nix/api-client';
import { Button, Icon, Select, Text, cn, focusRing } from '@nix/ui';
import { CheckCheck, CircleAlert, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useEffect, useState, type ReactNode } from 'react';
import { AccessRequest, ActivityRow } from './activity-row';
import { ActivityDigest, groupActivity } from './activity-digest';
import { useVisit } from './visit-banner';
import { changes, explain } from './use-collaboration';
import { PeoplePicker, type Person } from './people-picker';

const labels: Record<ActivityFilter, string> = {
  inbox: 'Needs my attention',
  assignments: 'Assigned to me',
  reviews: 'Review requests',
  mentions: 'Mentions',
  replies: 'Replies',
  following: 'Following',
  snoozed: 'Snoozed',
  done: 'Done',
  unseen: 'Since my last visit',
  activity: 'All activity',
  edits: 'Edits',
  decisions: 'Decisions',
};
const historyFilters: ActivityFilter[] = ['activity', 'unseen', 'edits', 'decisions'];

export function Activity({
  itemId,
  onOpen,
  initialFilter,
}: {
  itemId?: string;
  onOpen?: () => void;
  initialFilter?: ActivityFilter;
}): ReactNode {
  const { workspaceId } = useWorkspace();
  const [filter, setFilter] = useState<ActivityFilter>(
    initialFilter ?? (itemId ? 'activity' : 'inbox'),
  );
  const [person, setPerson] = useState<Person[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [days, setDays] = useState<0 | 1 | 7>(0);
  const key = [workspaceId, itemId, filter, person[0]?.id, days].join('/');
  const inbox = !historyFilters.includes(filter);
  const periods = { 0: 'All dates', 1: 'Last 24 hours', 7: 'Last week' } as const;
  const filtered = days > 0 || person.length > 0;
  return (
    <section aria-label="Collaboration" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Select
          className="flex-1"
          aria-label="Show activity"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value as ActivityFilter);
          }}
        >
          {(itemId ? historyFilters : (Object.keys(labels) as ActivityFilter[])).map((value) => (
            <option key={value} value={value}>
              {labels[value]}
            </option>
          ))}
        </Select>
        <Button
          variant={filtersOpen || filtered ? 'ghost' : 'subtle'}
          className={cn('w-(--control-md) shrink-0', filtersOpen && 'bg-accent/10')}
          aria-label="Filter activity by date or person"
          title="Filter by date or person"
          aria-expanded={filtersOpen}
          onClick={() => {
            setFiltersOpen(!filtersOpen);
          }}
        >
          <Icon icon={SlidersHorizontal} />
        </Button>
      </div>
      {filtersOpen ? (
        <div className="flex min-w-0 flex-col gap-2 rounded-md bg-foreground/5 p-3">
          <Select
            aria-label="Activity period"
            value={days}
            onChange={(e) => {
              setDays(Number(e.target.value) as 0 | 1 | 7);
            }}
          >
            {Object.entries(periods).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <PeoplePicker
            people={person}
            single
            onChange={(value) => {
              setPerson(value);
              if (value.length) setFiltersOpen(false);
            }}
          />
          <div className="flex flex-wrap justify-end gap-2">
            {filtered ? (
              <Button
                variant="subtle"
                onClick={() => {
                  setDays(0);
                  setPerson([]);
                }}
              >
                Clear filters
              </Button>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => {
                setFiltersOpen(false);
              }}
            >
              Close filters
            </Button>
          </div>
        </div>
      ) : filtered ? (
        <div className="flex min-w-0 flex-wrap gap-1">
          {days > 0 ? (
            <Button
              variant="subtle"
              aria-label="Clear date filter"
              onClick={() => {
                setDays(0);
              }}
            >
              {periods[days]} <Icon icon={X} size="sm" />
            </Button>
          ) : null}
          {person[0] ? (
            <Button
              variant="subtle"
              className="max-w-full"
              aria-label={`Remove ${person[0].name}`}
              onClick={() => {
                setPerson([]);
              }}
            >
              <span className="truncate">{person[0].name}</span>
              <Icon icon={X} size="sm" className="shrink-0" />
            </Button>
          ) : null}
        </div>
      ) : null}
      <ActivityList
        key={key}
        itemId={itemId}
        filter={filter}
        days={days}
        person={person[0]?.id}
        inbox={inbox}
        onOpen={onOpen}
      />
    </section>
  );
}

function ActivityList({
  itemId,
  filter,
  person,
  days,
  inbox,
  onOpen,
}: {
  itemId: string | undefined;
  filter: ActivityFilter;
  person: string | undefined;
  days: number;
  inbox: boolean;
  onOpen: (() => void) | undefined;
}) {
  const client = useApiClient();
  const { workspaceId, workspace } = useWorkspace();
  const visit = useVisit(itemId ?? null);
  const after = filter === 'unseen' ? visit?.after : undefined;
  const [page, setPage] = useState<ActivityPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [before, setBefore] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [since] = useState(() =>
    days ? new Date(Date.now() - days * 86400000).toISOString() : null,
  );
  useEffect(() => {
    const reload = () => {
      setBusy(true);
      setError(null);
      setBefore(undefined);
      setRefresh((n) => n + 1);
    };
    const visible = () => {
      if (
        !document.hidden &&
        !before &&
        !(
          document.activeElement instanceof HTMLTextAreaElement ||
          document.activeElement instanceof HTMLInputElement
        )
      ) {
        setRefresh((n) => n + 1);
      }
    };
    const timer = window.setInterval(visible, 30000);
    changes.addEventListener('activity', reload);
    changes.addEventListener('arrivals', visible);
    if (!itemId && filter === 'unseen') changes.addEventListener('visits', visible);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearInterval(timer);
      changes.removeEventListener('activity', reload);
      changes.removeEventListener('arrivals', visible);
      changes.removeEventListener('visits', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [before, filter, itemId]);
  useEffect(() => {
    const request = new AbortController();
    void client
      .query(
        collaboration.list(workspaceId, {
          filter,
          ...(itemId ? { itemId } : {}),
          ...(person ? { person } : {}),
          ...(since ? { since } : {}),
          ...(before ? { before } : {}),
          ...(after !== undefined ? { after } : {}),
        }),
        { signal: request.signal, forceRefresh: true },
      )
      .then((next) => {
        if (request.signal.aborted) return;
        setError(null);
        setPage((old) =>
          before && old
            ? { ...next, entries: [...old.entries, ...next.entries], requests: old.requests }
            : next,
        );
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        setError(explain(reason));
        setPage(null);
      })
      .finally(() => {
        if (!request.signal.aborted) setBusy(false);
      });
    return () => {
      request.abort();
    };
  }, [after, before, client, filter, itemId, person, refresh, since, workspaceId]);
  const entries = page?.entries ?? [];
  const requests = page?.canManage && workspace.canManageMembers ? page.requests : [];
  return (
    <>
      {error ? (
        <div className="flex flex-col items-center gap-2 pt-5 text-muted">
          <Icon icon={CircleAlert} size="lg" />
          <Text role="alert" variant="bodySmall" className="text-center">
            {error}
          </Text>
        </div>
      ) : null}
      {busy && !page ? (
        <Text role="status" variant="note">
          Loading activity…
        </Text>
      ) : null}
      {requests.map((request) => (
        <AccessRequest key={request.id} request={request} />
      ))}
      {page && !entries.length && !requests.length ? (
        <div className="flex flex-col items-center gap-2 pt-6 text-accent-text">
          <Icon icon={CheckCheck} size="lg" />
          <Text as="div" role="status" variant="h5">
            {filter === 'inbox' ? 'No outstanding requests.' : 'No matching activity.'}
          </Text>
          <Text variant="bodySmall" tone="muted" className="text-center">
            {filter === 'inbox' && !days && !person
              ? 'New requests and mentions will appear here.'
              : 'Try a different view, date or person.'}
          </Text>
        </div>
      ) : null}
      {entries.length && !inbox ? (
        <ActivityDigest entries={entries} more={Boolean(page?.before)} onOpen={onOpen} />
      ) : null}
      <div className="min-w-0 divide-y divide-divider">
        {groupActivity(entries).map(({ first, earlier }) => (
          <div key={first.id} className="min-w-0">
            <ActivityRow
              canComment={page?.canComment === true}
              entry={first}
              inItem={Boolean(itemId)}
              inbox={inbox}
              onOpen={onOpen}
            />
            {earlier.length ? (
              <details className="min-w-0 pb-2 pl-3 wrap-anywhere">
                <summary
                  className={cn(
                    'cursor-pointer rounded-sm py-2 text-sm text-accent-text hover:underline any-pointer-coarse:min-h-(--control-lg)',
                    focusRing,
                  )}
                >
                  {first.kind === 'reply'
                    ? earlier.length === 1
                      ? '1 earlier reply'
                      : String(earlier.length) + ' earlier replies'
                    : 'Editing history · ' +
                      Array.from(new Set([first, ...earlier].map((e) => e.actor))).join(', ')}
                </summary>
                {earlier.map((entry) => (
                  <ActivityRow
                    canComment={page?.canComment === true}
                    key={entry.id}
                    entry={entry}
                    inItem={Boolean(itemId)}
                    inbox={inbox}
                    onOpen={onOpen}
                  />
                ))}
              </details>
            ) : null}
          </div>
        ))}
      </div>
      {page?.before ? (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            setBefore(page.before ?? undefined);
          }}
        >
          Load more activity
        </Button>
      ) : null}
      <Button
        variant={error ? 'secondary' : 'subtle'}
        className="self-center"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          setBefore(undefined);
          setRefresh((n) => n + 1);
        }}
      >
        <Icon icon={RefreshCw} size="sm" />
        {error ? 'Try again' : 'Refresh activity'}
      </Button>
    </>
  );
}
