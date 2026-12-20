import { cn, Text } from '@nix/ui';
import type { ReactNode } from 'react';
import type { HabitTracker } from '@nix/api-client';
import { habitDone, habitScheduled, todayInTimezone, weekWindow } from './habit-days';

const chip = 'rounded-full bg-surface-raised px-2 py-0.5';

/** The streak, this week's count and a cue when today's check-in is what keeps the streak alive.
 * `withWeek` is false when the loaded range is not this week, so the count would be wrong. */
export function HabitStreak({
  tracker,
  withWeek,
}: {
  readonly tracker: HabitTracker;
  readonly withWeek: boolean;
}): ReactNode {
  if (tracker.status !== 'active') return null;
  const streak = tracker.progress?.currentStreak ?? null;
  const today = todayInTimezone(tracker.timezone);
  const due = withWeek ? weekWindow(0).days.filter((day) => habitScheduled(tracker, day)) : [];
  const done = due.filter((day) => habitDone(tracker, day)).length;
  const atRisk =
    withWeek &&
    streak !== null &&
    streak > 0 &&
    habitScheduled(tracker, today) &&
    !habitDone(tracker, today);
  if (streak === null && due.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1.5">
      {streak === null ? null : (
        <Text
          as="span"
          variant="caption"
          className={chip}
          title={`Best streak: ${String(tracker.progress?.bestStreak ?? 0)} days`}
        >
          {streak === 0 ? 'No streak yet' : `${String(streak)}-day streak`}
        </Text>
      )}
      {due.length === 0 ? null : (
        <Text as="span" variant="caption" tone="muted" className={chip}>
          {`${String(done)} of ${String(due.length)} this week`}
        </Text>
      )}
      {atRisk ? (
        <Text as="span" variant="caption" className={cn(chip, 'bg-danger/10 text-danger')}>
          Streak at risk
        </Text>
      ) : null}
    </div>
  );
}
