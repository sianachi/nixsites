import type { ChatFollowUp } from '@nix/api-client';
import { Button, Icon, Menu, Text, focusRing } from '@nix/ui';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { Bell, Bookmark, MessageCircle, MoreHorizontal, PawPrint, Users } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { chatLinkPreview } from '../chats/chat-link-preview';
import { MessageReminderDialog } from '../chats/message-reminder-dialog';
import { messageHref, messageKey, reminderTime } from '../chats/message-target';
import type { MessageSaves } from '../chats/use-message-saves';

const kinds = {
  group: 'Group chat',
  direct: 'Direct message',
  thread: 'Thread',
  pet: 'Companion conversation',
} as const;

function title(row: ChatFollowUp): string {
  if (row.kind === 'pet') return 'Companion message';
  return row.preview
    ? chatLinkPreview(row.preview, row.workspaceId)
    : row.kind === 'direct'
      ? 'Attachment'
      : 'Message';
}

export function savedMessages(rows: readonly ChatFollowUp[], needle: string): ChatFollowUp[] {
  return rows
    .filter(
      (row) =>
        !needle ||
        [title(row), kinds[row.kind], row.remindAt ? 'reminder' : ''].some((part) =>
          part.toLowerCase().includes(needle),
        ),
    )
    .sort((a, b) =>
      (b.bookmarkedAt ?? b.remindAt ?? '').localeCompare(a.bookmarkedAt ?? a.remindAt ?? ''),
    );
}

export function MessageBookmarks({
  saves,
  rows,
}: {
  readonly saves: MessageSaves;
  readonly rows: readonly ChatFollowUp[];
}): ReactElement | null {
  const { workspaces } = useWorkspace();
  const [editing, setEditing] = useState('');
  const edited = rows.find((row) => row.id === editing);
  if (saves.status === 'error')
    return (
      <div className="flex flex-wrap items-center gap-1">
        <Text variant="note" tone="muted">
          Saved messages could not be loaded.
        </Text>
        <Button variant="ghost" onClick={saves.reload}>
          Try again
        </Button>
      </div>
    );
  if (!rows.length) return null;
  return (
    <section aria-label="Saved messages" className="flex flex-col gap-1">
      <Text as="h2" variant="h4">
        Messages
      </Text>
      <ul className="flex flex-col gap-px">
        {rows.map((row) => {
          const label = title(row);
          const workspace = workspaces.find((entry) => entry.id === row.workspaceId);
          const busy = saves.busy.has(messageKey(row));
          const actions = [
            {
              label: row.remindAt ? 'Edit reminder' : 'Remind me',
              icon: Bell,
              disabled: busy,
              onSelect: () => {
                setEditing(row.id);
              },
            },
            ...(row.remindAt
              ? [
                  {
                    label: 'Remove reminder',
                    icon: Bell,
                    disabled: busy,
                    onSelect: () => {
                      void saves.change(row, { action: 'cancel' });
                    },
                  },
                ]
              : []),
            {
              label: row.bookmarkedAt ? 'Remove bookmark' : 'Bookmark message',
              icon: Bookmark,
              disabled: busy,
              onSelect: () => {
                void saves.change(row, { action: row.bookmarkedAt ? 'unbookmark' : 'bookmark' });
              },
            },
          ];
          return (
            <li
              key={row.id}
              className="flex min-w-0 items-center gap-1 rounded-md hover:bg-surface"
            >
              <Link
                to={messageHref(row, row.position)}
                className={`${focusRing} flex min-w-0 flex-1 items-center gap-3 rounded-md p-2`}
              >
                <span
                  className={`grid size-10 shrink-0 place-items-center rounded-full ${row.kind === 'group' ? 'bg-series-3/15 text-series-3' : row.kind === 'pet' ? 'bg-series-4/15 text-series-4' : 'bg-accent/15 text-accent-text'}`}
                >
                  <Icon
                    icon={
                      row.kind === 'group' ? Users : row.kind === 'pet' ? PawPrint : MessageCircle
                    }
                  />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Text as="span" variant="bodySmall" truncate>
                    {label}
                  </Text>
                  <Text as="span" variant="caption" tone="muted" truncate>
                    {kinds[row.kind]}
                    {workspace ? ` · ${workspace.name}` : ''}
                  </Text>
                  {row.remindAt ? (
                    <Text
                      as="span"
                      variant="caption"
                      className="flex items-center gap-1 text-accent-text"
                    >
                      <Icon icon={Bell} size="sm" />
                      {reminderTime(row.remindAt)}
                    </Text>
                  ) : null}
                </span>
                {row.bookmarkedAt ? (
                  <Icon
                    icon={Bookmark}
                    size="sm"
                    className="fill-current text-accent-text"
                    label="Bookmarked"
                  />
                ) : null}
              </Link>
              <Menu label="Saved message actions" items={actions}>
                {(trigger) => (
                  <Button {...trigger} variant="icon" aria-label={`Actions for ${label}`}>
                    <Icon icon={MoreHorizontal} />
                  </Button>
                )}
              </Menu>
            </li>
          );
        })}
      </ul>
      {edited ? (
        <MessageReminderDialog
          target={edited}
          preview={title(edited)}
          saves={saves}
          close={() => {
            setEditing('');
          }}
        />
      ) : null}
    </section>
  );
}
