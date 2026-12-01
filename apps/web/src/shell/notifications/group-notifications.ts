import type { NotificationDto } from '@nix/api-client';

export interface NotificationDay {
  readonly key: string;
  readonly label: string;
  readonly items: readonly NotificationDto[];
}

const dayKey = (date: Date): string => date.toDateString();

/** Groups by local day, newest day first; unread first within a day, then newest first. */
export function groupByDay(
  items: readonly NotificationDto[],
  now: Date = new Date(),
): readonly NotificationDay[] {
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const days = new Map<string, { label: string; items: NotificationDto[] }>();
  for (const notification of [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const date = new Date(notification.createdAt);
    const key = dayKey(date);
    const day = days.get(key) ?? {
      label:
        key === today
          ? 'Today'
          : key === yesterday
            ? 'Yesterday'
            : date.toLocaleDateString(undefined, {
                weekday: 'long',
                month: 'short',
                day: 'numeric',
              }),
      items: [],
    };
    day.items.push(notification);
    days.set(key, day);
  }
  return [...days].map(([key, day]) => ({
    key,
    label: day.label,
    // Array.sort is stable, so newest-first order survives inside each group.
    items: day.items.sort((a, b) => Number(a.readAt !== null) - Number(b.readAt !== null)),
  }));
}

/** The three snooze choices: later today, tomorrow morning, next week (Monday morning). */
export function snoozeChoices(now: Date = new Date()): readonly { label: string; until: Date }[] {
  const morning = (daysAhead: number): Date =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, 9, 0, 0);
  const untilMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: 'Later today', until: new Date(now.getTime() + 3 * 60 * 60_000) },
    { label: 'Tomorrow morning', until: morning(1) },
    { label: 'Next week', until: morning(untilMonday) },
  ];
}
