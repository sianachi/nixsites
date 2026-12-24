import { Button, cn, Text } from '@nix/ui';
import type { ReactNode } from 'react';
import type { HabitTracker } from '@nix/api-client';
import {
  habitDone,
  habitScheduled,
  monthWindow,
  spokenDayName,
  weekdayFor,
  WEEKDAYS,
} from './habit-days';

/** Every active habit on one calendar, each day shaded by how much was done. A day opens on Day. */
export function HabitMonth({
  offset,
  today,
  trackers,
  onShift,
  onOpenDay,
}: {
  readonly offset: number;
  readonly today: string;
  readonly trackers: readonly HabitTracker[];
  readonly onShift: (delta: number | 'now') => void;
  readonly onOpenDay: (day: string) => void;
}): ReactNode {
  const month = monthWindow(offset);
  const pad = (weekdayFor(month.from) + 6) % 7;
  const cells = month.days.map((day) => {
    const due = trackers.filter((tracker) => habitScheduled(tracker, day));
    return { day, due: due.length, done: due.filter((tracker) => habitDone(tracker, day)).length };
  });
  const elapsed = cells.filter((cell) => cell.day <= today);
  const total = elapsed.reduce((sum, cell) => sum + cell.due, 0);
  const done = elapsed.reduce((sum, cell) => sum + cell.done, 0);
  return (
    <section aria-label="Month" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          aria-label="Previous month"
          onClick={() => {
            onShift(-1);
          }}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            onShift('now');
          }}
        >
          This month
        </Button>
        <Button
          variant="secondary"
          aria-label="Next month"
          onClick={() => {
            onShift(1);
          }}
        >
          Next
        </Button>
      </div>
      <div>
        <Text as="h3" variant="h4">
          {month.title}
        </Text>
        <Text variant="bodySmall" tone="muted">
          {total === 0
            ? 'No scheduled days yet'
            : `${String(done)} of ${String(total)} scheduled check-ins done`}
        </Text>
      </div>
      <div className="grid grid-cols-7 gap-1 rounded-md bg-view-row p-2">
        {WEEKDAYS.map((name) => (
          <Text key={name} variant="caption" tone="muted" className="text-center">
            {name.slice(0, 3)}
          </Text>
        ))}
        {Array.from({ length: pad }, (_, index) => (
          <div key={`pad-${String(index)}`} />
        ))}
        {cells.map(({ day, due, done: finished }) => {
          const future = day > today;
          return (
            <Button
              key={day}
              variant="ghost"
              aria-label={`${spokenDayName(day)}: ${due === 0 ? 'nothing scheduled' : `${String(finished)} of ${String(due)} done`}`}
              className={cn(
                'h-auto min-h-(--control-lg) flex-col gap-0 px-0 py-1',
                !future && due > 0 && finished === due && 'bg-accent/30',
                !future && finished > 0 && finished < due && 'bg-accent/15',
                !future && due > 0 && finished === 0 && day < today && 'bg-danger/15',
                day === today && 'ring-2 ring-accent',
              )}
              onClick={() => {
                onOpenDay(day);
              }}
            >
              <span>{Number(day.slice(8))}</span>
              <Text as="span" variant="caption" tone="muted">
                {due === 0 ? '' : `${String(finished)}/${String(due)}`}
              </Text>
            </Button>
          );
        })}
      </div>
      <Text variant="caption" tone="muted">
        Tap a day to open it and fix a check-in.
      </Text>
    </section>
  );
}
