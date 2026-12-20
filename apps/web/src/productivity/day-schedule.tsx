import { useDayReads } from './day-reads';
import { Button, Text } from '@nix/ui';
import type { ReactNode } from 'react';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import {
  LoadingPanel,
  ErrorPanel,
  PartialNotice,
} from '@nix/web-foundation/components/states/status-panels';
import { useWorkspaceCalendar } from '../calendar/use-workspace-calendar';
import { bucketByDay } from '../calendar/collated-entries';
import { timeOf } from '../calendar/agenda-view';
import { useOpenItem } from '../tabs/use-open-item';

export function DaySchedule({ day }: { readonly day: string }): ReactNode {
  const state = useWorkspaceCalendar(day, day, useDayReads().calendar);
  const { hiddenSet } = useHiddenItems();
  const { openPreview } = useOpenItem();
  if (state.status === 'loading' && state.calendar === null)
    return <LoadingPanel label="today's schedule" />;
  if (state.calendar === null)
    return (
      <ErrorPanel
        title="Schedule could not be loaded"
        detail={state.error ?? 'Try again.'}
        action={
          <Button
            onClick={() => {
              void state.reload();
            }}
          >
            Retry
          </Button>
        }
      />
    );
  const entries = (bucketByDay(state.calendar.entries).get(day) ?? []).filter(
    (entry) => !hiddenSet.has(entry.itemId),
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {state.calendar.entriesTruncated ||
      state.calendar.seriesTruncated ||
      state.calendar.unplaceable.length > 0 ? (
        <PartialNotice pending="Some calendar items could not be shown. Open Calendar for details." />
      ) : null}
      {entries.length === 0 ? (
        <Text variant="body" tone="muted">
          Nothing scheduled today.
        </Text>
      ) : null}
      <ul className="divide-y divide-divider">
        {entries.map((entry) => (
          <li
            key={`${entry.itemId}:${entry.value}`}
            className="flex min-w-0 items-start gap-3 py-2"
          >
            <Text variant="note" tone="muted" className="shrink-0 py-2">
              {timeOf(entry) || 'All day'}
            </Text>
            <div className="min-w-0 flex-1">
              <Button
                variant="ghost"
                className="max-w-full justify-start whitespace-normal text-left"
                onClick={() => {
                  openPreview(entry.itemId);
                }}
              >
                {entry.title ?? 'Untitled event'}
              </Button>
              <Text variant="caption" tone="muted">
                {entry.containerTitle ?? 'Calendar'}
              </Text>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
