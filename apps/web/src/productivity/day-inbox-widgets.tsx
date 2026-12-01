import { notifications, type NotificationDto } from '@nix/api-client';
import type { ReactNode } from 'react';
import { DayData, DayRows } from './day-widget-parts';

function NotificationList({
  label,
  empty,
  unreadOnly,
  kind,
}: {
  readonly label: string;
  readonly empty: string;
  readonly unreadOnly: boolean;
  readonly kind?: NotificationDto['kind'];
}): ReactNode {
  return (
    <DayData
      label={label}
      load={async (client, signal) => {
        const page = await client.query(notifications.list({ unreadOnly }), { signal });
        return page.items
          .filter((entry) => kind === undefined || entry.kind === kind)
          .sort((a, b) => Number(a.readAt !== null) - Number(b.readAt !== null))
          .map((entry) => ({
            id: entry.id,
            itemId: entry.itemId,
            title: entry.title,
            note: entry.readAt === null ? entry.body : `Read · ${entry.body}`,
          }));
      }}
    >
      {(rows) => <DayRows rows={rows} empty={empty} />}
    </DayData>
  );
}

export function DayNotifications(): ReactNode {
  return (
    <NotificationList label="Notifications" empty="You are all caught up." unreadOnly={false} />
  );
}

export function DayMessages(): ReactNode {
  return (
    <NotificationList
      label="Unread messages"
      empty="No unread messages."
      unreadOnly
      kind="message"
    />
  );
}

// shortcut: an unread comment notice stands for "waiting for my reply"; Core has no per-person reply state, so upgrade when it does.
export function DayComments(): ReactNode {
  return (
    <NotificationList
      label="Comments waiting for my reply"
      empty="No comments are waiting for you."
      unreadOnly
      kind="comment"
    />
  );
}

export function DayReminders(): ReactNode {
  return (
    <NotificationList
      label="Reminders"
      empty="No reminders are waiting."
      unreadOnly
      kind="reminder"
    />
  );
}
