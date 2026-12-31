import { chatLinkPreview } from '../../chats/chat-link-preview';
import {
  comments,
  items,
  messages,
  petRuns,
  structure,
  type NotificationDto,
  type PetRunResponse,
} from '@nix/api-client';
import { Button, Input, Menu, Text, useUndo } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { useEffect, useState, type ReactElement } from 'react';

import { PetRunCard } from '../../panel/pet-run-card';
import { snoozeChoices } from './group-notifications';
import type { NotificationsInboxState } from './use-notifications-inbox';

type Panel = 'reply' | 'review' | null;

export interface NotificationRowProps {
  readonly notification: NotificationDto;
  readonly inbox: NotificationsInboxState;
  /** The row's main click: mark read and open what it points at. */
  readonly onOpen: (notification: NotificationDto) => void;
}

/**
 * One inbox row and what can be done to it in place: Review (a pet's proposed change), Reply (a
 * comment or message), Mark done (a due task), Mark read and Snooze. Every action is reversible,
 * so none asks first; each shows an Undo notice instead.
 */
export function NotificationRow({
  notification,
  inbox,
  onOpen,
}: NotificationRowProps): ReactElement {
  const client = useApiClient();
  const undo = useUndo();
  const [panel, setPanel] = useState<Panel>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unread = notification.readAt === null;
  const { itemId, workspaceId, petDecision } = notification;
  const canReview = petDecision?.kind === 'proposal' && itemId !== null && workspaceId !== null;
  const canReplyToComment = notification.commentId != null && itemId !== null;
  const canReplyToMessage =
    notification.kind === 'message' && itemId !== null && workspaceId !== null;
  const canReply = canReplyToComment || canReplyToMessage;
  const canMarkDone = notification.taskDue && itemId !== null;

  function toggle(next: Exclude<Panel, null>): void {
    setError(null);
    setPanel((current) => (current === next ? null : next));
  }

  async function sendReply(): Promise<void> {
    const body = text.trim();
    if (body.length === 0 || busy || itemId === null) return;
    setBusy(true);
    setError(null);
    try {
      if (notification.commentId != null) {
        const list = await client.query(comments.list(itemId), { forceRefresh: true });
        const thread = list.threads.find((candidate) =>
          candidate.comments.some((comment) => comment.id === notification.commentId),
        );
        if (thread === undefined) throw new Error('That comment thread is no longer available.');
        await client.execute(comments.reply(itemId, thread.id, { body }));
      } else if (workspaceId !== null) {
        await client.execute(messages.post(workspaceId, itemId, { text: body }));
      }
      setText('');
      setPanel(null);
      undo.notify('Reply sent');
      if (unread) void inbox.markRead(notification.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The reply could not be sent.');
    } finally {
      setBusy(false);
    }
  }

  async function markDone(): Promise<void> {
    if (itemId === null || busy) return;
    setBusy(true);
    setError(null);
    let before: unknown = null;
    try {
      const current = await client.query(items.itemById(itemId), { forceRefresh: true });
      before = current.properties.completion ?? null;
      if (before === true) throw new Error('This task is already complete.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This task could not be completed.');
      setBusy(false);
      return;
    }
    setDone(true);
    try {
      await client.execute(structure.setItemProperties(itemId, { completion: true }));
      const marked = unread && (await inbox.markRead(notification.id));
      if (unread && !marked) setError('Task completed. Could not mark this notification as read.');
      let restored = false;
      undo.push(`Marked ${notification.title} done`, async () => {
        // Once the task is restored, a retry must not overwrite any newer task edit.
        if (!restored) {
          await client.execute(structure.setItemProperties(itemId, { completion: before }));
          restored = true;
          setDone(false);
        }
        if (marked) await inbox.bringBack(notification.id);
      });
    } catch (cause) {
      setDone(false);
      setError(cause instanceof Error ? cause.message : 'This task could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  async function markRead(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    const saved = await inbox.markRead(notification.id);
    setBusy(false);
    if (!saved) {
      setError('Could not mark this notification as read.');
      return;
    }
    undo.push(`Marked ${notification.title} read`, () => inbox.bringBack(notification.id));
  }

  async function snooze(label: string, until: Date): Promise<void> {
    setError(null);
    if (await inbox.snooze(notification.id, until)) {
      undo.push(`Snoozed ${notification.title} until ${label.toLowerCase()}`, () =>
        inbox.bringBack(notification.id),
      );
    } else {
      undo.notify('Could not snooze that notification.');
    }
  }

  return (
    <li className={`rounded-md ${unread ? 'bg-surface' : ''}`}>
      <button
        type="button"
        onClick={() => {
          onOpen(notification);
        }}
        className="flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-foreground/7 pointer-coarse:min-h-11"
      >
        <div className="flex items-start justify-between gap-2">
          <Text variant="bodySmall" className="min-w-0 flex-1">
            {notification.title}
          </Text>
          {unread ? (
            <span
              aria-hidden="true"
              className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent-fill"
            />
          ) : null}
        </div>
        {notification.body.length > 0 ? (
          <Text variant="note" tone="muted" className="line-clamp-2">
            {canReplyToMessage
              ? chatLinkPreview(notification.body, workspaceId)
              : notification.body}
          </Text>
        ) : null}
        <Text variant="caption" tone="muted">
          {formatRelativeTime(new Date(notification.createdAt))}
        </Text>
      </button>
      <div className="flex flex-wrap items-center gap-1 px-2 pb-1.5">
        {canReview ? (
          <Button
            type="button"
            variant="secondary"
            aria-expanded={panel === 'review'}
            onClick={() => {
              toggle('review');
            }}
          >
            Review change
          </Button>
        ) : null}
        {canReply ? (
          <Button
            type="button"
            variant="subtle"
            aria-expanded={panel === 'reply'}
            onClick={() => {
              toggle('reply');
            }}
          >
            Reply
          </Button>
        ) : null}
        {canMarkDone ? (
          done ? (
            <Text variant="note" tone="muted" role="status" className="px-2">
              Done
            </Text>
          ) : (
            <Button
              type="button"
              variant="subtle"
              disabled={busy}
              onClick={() => {
                void markDone();
              }}
            >
              Mark done
            </Button>
          )
        ) : null}
        {unread ? (
          <Button type="button" variant="subtle" disabled={busy} onClick={() => void markRead()}>
            Mark read
          </Button>
        ) : null}
        <Menu
          label={`Snooze ${notification.title}`}
          items={snoozeChoices().map(({ label, until }) => ({
            label,
            onSelect: () => {
              void snooze(label, until);
            },
          }))}
        >
          {(trigger) => (
            <Button {...trigger} variant="subtle">
              Snooze
            </Button>
          )}
        </Menu>
      </div>
      {error !== null ? (
        <Text variant="note" role="alert" className="px-3 pb-2">
          {error}
        </Text>
      ) : null}
      {panel === 'reply' ? (
        <form
          className="px-3 pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            void sendReply();
          }}
        >
          <Input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the person just chose Reply
            autoFocus
            aria-label={`Reply to ${notification.title}`}
            placeholder="Reply, then press Enter"
            value={text}
            disabled={busy}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </form>
      ) : null}
      {panel === 'review' && canReview ? (
        <div className="px-3 pb-2">
          <PetDecisionReview
            itemId={itemId}
            runId={petDecision.runId}
            decisionId={petDecision.decisionId}
            onSettled={() => {
              if (unread) void inbox.markRead(notification.id);
            }}
          />
        </div>
      ) : null}
    </li>
  );
}

/**
 * The pet's own approval card, loaded from the run as it stands now: the same preview, the same
 * Approve / Decline buttons and the same `petRuns.decide` call as the item's pet dialog. Nothing
 * here approves from the notification itself, and Approve only exists once the summary is shown.
 */
function PetDecisionReview({
  itemId,
  runId,
  decisionId,
  onSettled,
}: {
  readonly itemId: string;
  readonly runId: string;
  readonly decisionId: string;
  readonly onSettled: () => void;
}): ReactElement {
  const client = useApiClient();
  const [run, setRun] = useState<PetRunResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    client
      .query(petRuns.getRun(itemId, runId), { signal: controller.signal, forceRefresh: true })
      .then(setRun)
      .catch(() => {
        if (!controller.signal.aborted) setError('The proposed change could not be loaded.');
      });
    return () => {
      controller.abort();
    };
  }, [client, itemId, runId]);

  if (error !== null) return <Text role="alert">{error}</Text>;
  if (run === null) return <Text role="status">Loading the proposed change…</Text>;
  return (
    <PetRunCard
      client={client}
      run={run}
      activeDecisionId={decisionId}
      onUpdate={(next) => {
        setRun(next);
        if (!next.proposals.some((proposal) => proposal.status === 'pending')) onSettled();
      }}
    />
  );
}
