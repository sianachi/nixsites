import { useDayReads } from './day-reads';
import { workspaceQuery } from '@nix/api-client';
import { Button, Text, focusRing } from '@nix/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { readTimestampValue, readerZone } from '@nix/web-collections/core/timestamps';
import { ErrorPanel, LoadingPanel } from '@nix/web-foundation/components/states/status-panels';
import { useOpenItem } from '../tabs/use-open-item';

export type DayClient = ReturnType<typeof useApiClient>;
export type DayQuery = Parameters<typeof workspaceQuery.runWorkspaceQuery>[1];

/** Every list widget shows about this many rows, then points to the full page where one exists. */
const ROW_CAP = 6;

export interface DayRow {
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  /** The item the row opens, when it has one. */
  readonly itemId?: string | null;
  /** A page inside the workspace the row links to when it has no item. */
  readonly href?: string;
  /** An outside link, such as a meeting address. */
  readonly join?: string | null;
}

export const dayLink = `inline-flex min-h-(--control-lg) items-center text-accent-text underline ${focusRing}`;

/** Loads once per mount (a workspace change remounts the page) and shows loading and error states. */
export function DayData<T>({
  label,
  followsTasks = false,
  load,
  children,
}: {
  readonly label: string;
  readonly followsTasks?: boolean;
  readonly load: (client: DayClient, signal: AbortSignal) => Promise<T>;
  readonly children: (data: T) => ReactNode;
}): ReactNode {
  const client = useApiClient();
  const shared = useDayReads();
  const first = useRef({ load, shared });
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ data: T } | { error: string } | null>(null);
  useEffect(
    () =>
      followsTasks
        ? shared.followTasks(() => {
            setAttempt((value) => value + 1);
          })
        : undefined,
    [followsTasks, shared],
  );
  useEffect(() => {
    if (first.current.shared !== shared) first.current = { load, shared };
  }, [load, shared]);
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      setState(null);
      first.current
        .load(client, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setState({ data });
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted)
            setState({
              error: reason instanceof Error ? reason.message : `${label} could not be loaded.`,
            });
        });
    });
    return () => {
      controller.abort();
    };
  }, [client, attempt, label, shared]);
  if (state === null) return <LoadingPanel label={label.toLowerCase()} />;
  if ('error' in state)
    return (
      <ErrorPanel
        title={`${label} could not be loaded`}
        detail={state.error}
        action={
          <Button
            onClick={() => {
              setAttempt((value) => value + 1);
            }}
          >
            Retry
          </Button>
        }
      />
    );
  return children(state.data);
}

/** Rows that open their item, with an empty line and an optional "see all" link. */
export function DayRows({
  rows,
  empty,
  seeAll,
  cap = ROW_CAP,
}: {
  readonly rows: readonly DayRow[];
  readonly empty: string;
  readonly cap?: number;
  readonly seeAll?: { readonly to: string; readonly label: string };
}): ReactNode {
  const { openPreview } = useOpenItem();
  const { hiddenSet } = useHiddenItems();
  const visible = rows.filter((row) => !row.itemId || !hiddenSet.has(row.itemId));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {visible.length === 0 ? (
        <Text variant="body" tone="muted">
          {empty}
        </Text>
      ) : (
        <ul className="divide-y divide-divider">
          {visible.slice(0, cap).map((row) => {
            const itemId = row.itemId;
            return (
              <li key={row.id} className="flex min-w-0 flex-col py-1">
                {itemId ? (
                  <Button
                    variant="ghost"
                    className="max-w-full justify-start whitespace-normal text-left"
                    onClick={() => {
                      openPreview(itemId);
                    }}
                  >
                    {row.title || 'Untitled'}
                  </Button>
                ) : row.href ? (
                  <Link className={dayLink} to={row.href}>
                    {row.title}
                  </Link>
                ) : (
                  <Text variant="body">{row.title}</Text>
                )}
                {row.note ? (
                  <Text variant="caption" tone="muted">
                    {row.note}
                  </Text>
                ) : null}
                {row.join ? (
                  <a
                    href={row.join}
                    target="_blank"
                    rel="noreferrer"
                    className={`${dayLink} self-start`}
                  >
                    Join meeting
                  </a>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {seeAll ? (
        <Link className={dayLink} to={seeAll.to}>
          {seeAll.label}
        </Link>
      ) : null}
    </div>
  );
}

/** Runs a workspace query and turns each row into a row that opens its item. */
export async function queryRows(
  client: DayClient,
  workspaceId: string,
  query: DayQuery,
  signal: AbortSignal,
): Promise<DayRow[]> {
  const result = await client.execute(workspaceQuery.runWorkspaceQuery(workspaceId, query), {
    signal,
  });
  return result.results.map((row) => ({
    id: row.id,
    itemId: row.id,
    title: row.title ?? 'Untitled',
    note: [
      row.containerTitle ?? 'Workspace root',
      typeof row.properties.due_date === 'string' ? row.properties.due_date.slice(0, 10) : null,
    ]
      .filter((part) => part !== null)
      .join(' · '),
  }));
}

/** A stored day or a stored moment, as the reader's local `yyyy-MM-dd`. */
export function dayOf(value: string): string | null {
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return value;
  return readTimestampValue({ value }, 'value')?.at.setZone(readerZone()).toISODate() ?? null;
}

/** A stored moment, as the reader's local `HH:mm`; anything else comes back as written. */
export function clockOf(value: string): string {
  const moment = readTimestampValue({ value }, 'value');
  if (moment) return moment.at.setZone(readerZone()).toFormat('HH:mm');
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** Monday to Sunday of the week holding `day`. */
export function weekOf(day: string): string[] {
  const monday = new Date(`${day}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => {
    const next = new Date(monday);
    next.setUTCDate(monday.getUTCDate() + index);
    return next.toISOString().slice(0, 10);
  });
}
