import { useDayReads } from './day-reads';
import { defineQuery, items, workspaceCalendar } from '@nix/api-client';
import { Text } from '@nix/ui';
import type { ReactNode } from 'react';
import { z } from 'zod';
import { useHiddenItems } from '@nix/web-collections/items/use-hidden-items';
import { readTimestampValue } from '@nix/web-collections/core/timestamps';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { dateText } from '@nix/web-views/habit-tracker/habit-days';
import { meetingAddress } from '../items/event-brief';
import { dueThisWeek } from './day-task-lists';
import {
  DayData,
  DayRows,
  clockOf,
  dayOf,
  queryRows,
  weekOf,
  type DayRow,
} from './day-widget-parts';

export function DayNextMeeting(): ReactNode {
  const shared = useDayReads();
  const { hiddenSet } = useHiddenItems();
  return (
    <DayData
      key={[...hiddenSet].join(',')}
      label="Next meeting"
      load={async (client, signal): Promise<DayRow[]> => {
        const calendar = await shared.calendar(signal);
        const now = Date.now();
        const next = calendar.entries
          .filter((entry) => !hiddenSet.has(entry.itemId))
          .flatMap((entry) => {
            const moment = entry.kind === 'timestamp' ? readTimestampValue(entry, 'value') : null;
            return moment !== null && moment.at.toMillis() >= now
              ? [{ entry, at: moment.at.toMillis() }]
              : [];
          })
          .sort((a, b) => a.at - b.at)[0]?.entry;
        if (next === undefined) return [];
        // The calendar read carries no meeting link, so the one event shown is read for it.
        const event = await client.query(items.itemById(next.itemId), { signal }).catch(() => null);
        const properties = event?.properties ?? {};
        return [
          {
            id: next.itemId,
            itemId: next.itemId,
            title: next.title ?? 'Untitled',
            note: clockOf(next.value),
            join:
              meetingAddress(properties.join_url) ??
              meetingAddress(properties.meeting_url) ??
              meetingAddress(properties.location),
          },
        ];
      }}
    >
      {(rows) => <DayRows rows={rows} empty="No more meetings today." />}
    </DayData>
  );
}

const freeSlots = (workspaceId: string, day: string) =>
  defineQuery({
    operation: 'workspaceCalendar.freeSlots',
    path: `/api/v1/workspaces/${workspaceId}/calendar/free-slots?from=${day}&to=${day}&durationMinutes=30`,
    schema: z.object({
      slots: z.array(z.object({ start: z.string(), end: z.string() })),
      entriesTruncated: z.boolean(),
    }),
    cacheKey: ['workspaces', workspaceId, 'calendar', 'free-slots', day],
  });

export function DayFreeTime(): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      label="Free time today"
      load={(client, signal) =>
        client.query(freeSlots(workspaceId, dateText(new Date())), { signal })
      }
    >
      {(result) => (
        <div className="flex flex-col gap-2">
          <DayRows
            rows={result.slots.map((slot) => ({
              id: slot.start,
              title: `${clockOf(slot.start)} to ${clockOf(slot.end)}`,
            }))}
            empty="No free time left in your working day."
          />
          {result.entriesTruncated ? (
            <Text variant="note" tone="muted">
              Some events were not counted.
            </Text>
          ) : null}
        </div>
      )}
    </DayData>
  );
}

/** Events and due tasks for each day of this week, each day linking to the calendar. */
export function DayWeek(): ReactNode {
  const { workspaceId } = useWorkspace();
  return (
    <DayData
      followsTasks
      label="Week at a glance"
      load={async (client, signal): Promise<DayRow[]> => {
        const today = dateText(new Date());
        const week = weekOf(today);
        const [calendar, tasks] = await Promise.all([
          client.query(
            workspaceCalendar.workspaceCalendar(workspaceId, week[0] ?? today, week[6] ?? today),
            { signal },
          ),
          queryRows(client, workspaceId, dueThisWeek(week[0] ?? today), signal),
        ]);
        const titles = new Map<string, Map<string, string>>(week.map((day) => [day, new Map()]));
        for (const entry of calendar.entries) {
          titles.get(dayOf(entry.value) ?? '')?.set(entry.itemId, entry.title ?? 'Untitled');
        }
        const dueDays = new Map(
          calendar.entries.map((entry) => [entry.itemId, dayOf(entry.value)] as const),
        );
        for (const task of tasks) {
          // A task already placed by a calendar view keeps its place there.
          const day = dueDays.get(task.id) ?? task.note?.split(' · ')[1];
          titles.get(day ?? '')?.set(task.id, task.title);
        }
        if ([...titles.values()].every((names) => names.size === 0)) return [];
        return week.map((day) => {
          const names = [...(titles.get(day)?.values() ?? [])];
          return {
            id: day,
            title: new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' }).format(
              new Date(`${day}T12:00:00`),
            ),
            note:
              names.length === 0
                ? 'Nothing planned'
                : names.slice(0, 3).join(', ') +
                  (names.length > 3 ? ` and ${String(names.length - 3)} more` : ''),
            href: `/w/${workspaceId}/calendar?grain=day&on=${day}`,
          };
        });
      }}
    >
      {(rows) => <DayRows rows={rows} empty="Nothing planned this week." cap={7} />}
    </DayData>
  );
}
