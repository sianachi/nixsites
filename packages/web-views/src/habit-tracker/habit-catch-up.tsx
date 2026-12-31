import { Button, Text, useUndo } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import type { HabitTracker } from '@nix/api-client';
import { checkUndo } from '../core/property-undo';
import { missedYesterdayOf } from './habit-days';

interface CatchUpHabit {
  readonly id: string;
  readonly title: string;
  readonly tracker: HabitTracker;
}

/** Yesterday's unfinished habits on Today, each fixed in one tap with an undo. */
export function HabitCatchUp({
  habits,
  onSave,
  onUndo,
}: {
  readonly habits: readonly CatchUpHabit[];
  readonly onSave: (
    id: string,
    day: string,
    completed: boolean,
    quantity: number | null,
  ) => Promise<string | null>;
  readonly onUndo: (id: string, day: string) => Promise<string | null>;
}): ReactNode {
  const undo = useUndo();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const missed = habits.flatMap((habit) => {
    const day = missedYesterdayOf(habit.tracker);
    return day === null ? [] : [{ ...habit, day }];
  });
  if (missed.length === 0 && message === null) return null;
  const markDone = async (habit: (typeof missed)[number]): Promise<void> => {
    const { id, day, tracker } = habit;
    const occurrence = tracker.occurrences?.find((entry) => entry.date === day);
    const target = occurrence?.target ?? tracker.target;
    const measured = target !== 1 || (occurrence?.unit ?? tracker.unit) !== 'times';
    const before = tracker.checkIns.find((entry) => entry.occurredOn === day);
    setPending((current) => new Set(current).add(id));
    const refusal = await onSave(id, day, true, measured ? target : null);
    setPending((current) => {
      const left = new Set(current);
      left.delete(id);
      return left;
    });
    setMessage(refusal);
    if (refusal === null)
      undo.push(`Marked ${habit.title || 'Untitled habit'} done (yesterday)`, async () => {
        checkUndo(
          await (before === undefined
            ? onUndo(id, day)
            : onSave(id, day, before.completed, before.quantity)),
        );
      });
  };
  return (
    <section aria-label="Catch up on yesterday" className="rounded-md border border-divider p-3">
      <Text variant="bodySmall" className="font-medium">
        Catch up on yesterday
      </Text>
      <ul className="mt-2 flex flex-col gap-2">
        {missed.map((habit) => {
          const name = habit.title || 'Untitled habit';
          const entry = habit.tracker.checkIns.find((item) => item.occurredOn === habit.day);
          return (
            <li key={habit.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0">
                <Text as="span" variant="body">
                  {name}
                </Text>{' '}
                <Text as="span" variant="caption" tone="muted">
                  {entry?.quantity == null
                    ? 'No check-in'
                    : `${String(entry.quantity)} of ${String(habit.tracker.target)} ${habit.tracker.unit}`}
                </Text>
              </span>
              <Button
                variant="secondary"
                disabled={pending.has(habit.id)}
                aria-label={`Mark ${name} done for yesterday`}
                onClick={() => {
                  void markDone(habit);
                }}
              >
                {pending.has(habit.id) ? 'Saving' : 'Mark done'}
              </Button>
            </li>
          );
        })}
      </ul>
      {message === null ? null : (
        <Text variant="note" role="alert">
          {message}
        </Text>
      )}
    </section>
  );
}
