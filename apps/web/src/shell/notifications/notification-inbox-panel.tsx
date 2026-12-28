import { type NotificationDto } from '@nix/api-client';
import { Button, Dialog, Segmented, Text } from '@nix/ui';
import { useState, type ReactElement } from 'react';

import { directNotificationHref } from './direct-notification-href';
import { groupByDay } from './group-notifications';
import { NotificationRow } from './notification-row';
import { petDecisionNotificationHref } from './pet-decision-notification-href';
import type { NotificationsInboxState } from './use-notifications-inbox';

export interface NotificationInboxPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly inbox: NotificationsInboxState;
  /** Opens the item a notification points at, in the caller's own way of opening one. */
  readonly onOpenItem: (itemId: string, notification: NotificationDto) => void;
  readonly onOpenDirectConversation?: (href: string) => void;
  readonly onOpenPetDecision?: (href: string) => void;
  /** Opens a workspace; an invitation's workspace shows only its Accept and Decline. */
  readonly onOpenWorkspace?: (workspaceId: string) => void;
}

/** The notification inbox: what the bell (header) and the Inbox destination (mobile nav) both
 * open. A `<Dialog>` rather than a positioned popover - see the shell header's own note on why -
 * so it gets a full-screen sheet on a phone for free and the same modal keyboard and focus
 * handling every other dialog in the app already has. */
export function NotificationInboxPanel({
  open,
  onClose,
  inbox,
  onOpenItem,
  onOpenPetDecision,
  onOpenDirectConversation,
  onOpenWorkspace,
}: NotificationInboxPanelProps): ReactElement {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const shown =
    filter === 'unread' ? inbox.items.filter((entry) => entry.readAt === null) : inbox.items;

  // Core's typed identifiers supply destinations. Untrusted titles and bodies are plain text.
  function openNotification(notification: NotificationDto): void {
    if (notification.readAt === null) inbox.markRead(notification.id);
    const decisionHref = petDecisionNotificationHref(notification);
    const directHref = directNotificationHref(notification);
    if (directHref !== null && onOpenDirectConversation !== undefined) {
      onClose();
      onOpenDirectConversation(directHref);
    } else if (decisionHref !== null && onOpenPetDecision !== undefined) {
      onClose();
      onOpenPetDecision(decisionHref);
    } else if (notification.itemId !== null) {
      onOpenItem(notification.itemId, notification);
      onClose();
    } else if (
      notification.kind === 'invitation' &&
      notification.workspaceId !== null &&
      onOpenWorkspace !== undefined
    ) {
      onOpenWorkspace(notification.workspaceId);
      onClose();
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Notifications"
      actions={
        inbox.unread > 0 ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              inbox.markAllRead();
            }}
          >
            Mark all read
          </Button>
        ) : undefined
      }
    >
      {inbox.loading && inbox.items.length === 0 ? (
        <Text role="status">Loading notifications…</Text>
      ) : null}
      {inbox.error !== null ? (
        <div className="flex flex-col gap-2">
          <Text role="alert">{inbox.error}</Text>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              inbox.reload();
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {!inbox.loading && inbox.error === null && inbox.items.length === 0 ? (
        <Text variant="note" tone="muted">
          No notifications yet. Reminders, replies and pet requests will show up here.
        </Text>
      ) : null}
      {inbox.items.length > 0 ? (
        <Segmented
          label="Show notifications"
          options={[
            { value: 'all', label: 'All' },
            { value: 'unread', label: 'Unread' },
          ]}
          value={filter}
          onChange={setFilter}
        />
      ) : null}
      {inbox.items.length > 0 && shown.length === 0 ? (
        <Text variant="note" tone="muted">
          You are all caught up. Nothing unread.
        </Text>
      ) : null}
      {groupByDay(shown).map((day) => (
        <section key={day.key} aria-label={day.label} className="flex flex-col gap-1">
          <Text as="h3" variant="caption" tone="muted" className="px-3 pt-2">
            {day.label}
          </Text>
          <ul className="flex flex-col gap-1">
            {day.items.map((notification) => (
              <NotificationRow
                key={notification.id}
                notification={notification}
                inbox={inbox}
                onOpen={openNotification}
              />
            ))}
          </ul>
        </section>
      ))}
      {inbox.hasMore ? (
        <div>
          <Button
            type="button"
            variant="secondary"
            disabled={inbox.loadingMore}
            onClick={() => {
              inbox.loadMore();
            }}
          >
            {inbox.loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      ) : null}
    </Dialog>
  );
}
