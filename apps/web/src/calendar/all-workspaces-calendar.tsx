import {
  isCanceledError,
  workspaceCalendar as coreCalendar,
  type MyCalendar,
} from '@nix/api-client';
import { Button } from '@nix/ui';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { addDays, type CalendarDay } from '@nix/web-collections/core/calendar-dates';
import {
  ErrorPanel,
  LoadingPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { writeSelectedItem } from '@nix/web-platform/routing/selected-item';
import { AgendaView } from './agenda-view';
import { anchorOf, anchorText, windowFor } from './calendar-window';
import { bucketByDay } from './collated-entries';

/**
 * The Calendar page's "All my workspaces" mode: the next seven days of every workspace, read-only,
 * with each entry's workspace named beside its container. Moving, adding and completing, and the
 * note filter, stay in "This workspace", because those belong to one workspace.
 */
export function AllWorkspacesCalendar(): ReactElement {
  const client = useApiClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [today] = useState<CalendarDay>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
  });
  const anchor = anchorOf(params.get('on'), today);
  const { from, to } = windowFor('agenda', anchor);
  const [state, setState] = useState<{ calendar: MyCalendar | null; error: boolean; key: string }>({
    calendar: null,
    error: false,
    key: '',
  });
  const [attempt, setAttempt] = useState(0);
  const key = `${from}|${to}|${String(attempt)}`;

  useEffect(() => {
    const controller = new AbortController();
    client
      .query(coreCalendar.myCalendar(from, to), { signal: controller.signal, forceRefresh: true })
      .then((calendar) => {
        if (!controller.signal.aborted) setState({ calendar, error: false, key });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted && !isCanceledError(reason))
          setState({ calendar: null, error: true, key });
      });
    return () => {
      controller.abort();
    };
  }, [client, from, to, key]);

  // The agenda shows entries only; the workspace joins the container label, and the item is
  // found again by id when one is opened, since two workspaces cannot share an item id.
  const { byDay, workspaceOf } = useMemo(() => {
    const owners = new Map<string, string>();
    const entries = (state.calendar?.entries ?? []).map(({ workspaceId, workspaceName, entry }) => {
      owners.set(entry.itemId, workspaceId);
      return {
        ...entry,
        containerTitle: `${workspaceName} · ${entry.containerTitle ?? 'Untitled'}`,
      };
    });
    return { byDay: bucketByDay(entries), workspaceOf: owners };
  }, [state.calendar]);

  const step = (days: number): void => {
    const next = new URLSearchParams(params);
    next.set('on', anchorText(addDays(anchor, days)));
    setParams(next, { replace: true });
  };

  const open = (itemId: string): void => {
    const workspaceId = workspaceOf.get(itemId);
    if (workspaceId === undefined) return;
    const next = new URLSearchParams();
    writeSelectedItem(next, 0, itemId);
    void navigate(`/w/${workspaceId}?${next.toString()}`);
  };

  const loading = state.key !== key;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            step(-7);
          }}
        >
          Earlier
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            const next = new URLSearchParams(params);
            next.delete('on');
            setParams(next, { replace: true });
          }}
        >
          Today
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            step(7);
          }}
        >
          Later
        </Button>
      </div>
      {loading ? (
        <LoadingPanel label="your calendars" />
      ) : state.calendar === null ? (
        <ErrorPanel
          title="Your calendars could not be loaded"
          detail="Try again."
          action={
            <Button
              onClick={() => {
                setAttempt((count) => count + 1);
              }}
            >
              Retry
            </Button>
          }
        />
      ) : (
        <>
          {state.calendar.entriesTruncated || state.calendar.seriesTruncated ? (
            <PartialNotice pending="Some entries are not shown: a calendar is too full, or you belong to more workspaces than are read here. Open a workspace's Calendar for the rest." />
          ) : null}
          <AgendaView byDay={byDay} anchor={anchor} today={today} onOpen={open} stackContainer />
        </>
      )}
    </>
  );
}
