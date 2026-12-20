const dated = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const datedWithYear = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** The device-local calendar day of a timestamp, or null when it does not parse. */
export function dayKey(iso: string): string | null {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? null
    : `${String(at.getFullYear())}-${String(at.getMonth())}-${String(at.getDate())}`;
}

/** "Today", "Yesterday", or the date, for the divider above a message. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return 'Today';
  if (key === dayKey(yesterday.toISOString())) return 'Yesterday';
  return (at.getFullYear() === now.getFullYear() ? dated : datedWithYear).format(at);
}
