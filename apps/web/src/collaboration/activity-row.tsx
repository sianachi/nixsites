import {
  collaboration,
  comments,
  type AccessAction,
  type ActivityEntry,
  type ActivityPage,
} from '@nix/api-client';
import { Button, Field, Icon, Input, Select, Text, cn, focusRing, useUndo } from '@nix/ui';
import {
  CalendarDays,
  Check,
  Clock3,
  CornerUpLeft,
  ListChecks,
  RotateCcw,
  Send,
  UserPlus,
  X,
} from 'lucide-react';
import { formatCalendarDay, formatRelativeTime } from '@nix/web-foundation/lib/date-format';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PersonAvatar } from '../chats/chat-details';
import { changes, collaborationHref, explain, useCollaborationWrite } from './use-collaboration';

const verbs: Record<string, string> = {
  publish: 'published',
  rollback: 'restored a previous publication of',
  unpublish: 'unpublished',
  edit: 'edited',
  comment: 'commented on',
  reply: 'replied on',
  assign: 'assigned a discussion on',
  task: 'created a task from',
  approve: 'approved',
  changes: 'requested changes to',
  review: 'requested review of',
  withdraw: 'withdrew review of',
  decision: 'recorded a decision on',
  resolve: 'resolved a discussion on',
  reopen: 'reopened a discussion on',
  acknowledge: 'acknowledged a discussion on',
  unacknowledge: 'removed an acknowledgement on',
  invite: 'invited collaborators to',
};

export function ActivityRow({
  inItem,
  canComment,
  entry,
  inbox,
  onOpen,
}: {
  entry: ActivityEntry;
  inItem: boolean;
  canComment: boolean;
  inbox: boolean;
  onOpen: (() => void) | undefined;
}): ReactNode {
  const { workspaceId } = useWorkspace();
  const { save, error, busy } = useCollaborationWrite(entry.itemId);
  const [reply, setReply] = useState<string | null>(null);
  const replyInput = useRef<HTMLInputElement>(null);
  const replying = reply !== null;
  useEffect(() => {
    if (replying) replyInput.current?.focus();
  }, [replying]);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const client = useApiClient();
  const undo = useUndo();
  const eventId = entry.id;
  const [observedAt] = useState(Date.now);
  const snoozed = entry.snoozedUntil && Date.parse(entry.snoozedUntil) > observedAt;
  const restore = entry.done || snoozed;
  const action =
    entry.kind === 'assign' && !entry.targets.length
      ? 'cleared an assignment on'
      : (verbs[entry.kind] ?? 'updated');
  async function sendReply() {
    if (!entry.threadId || !reply?.trim() || sending) return;
    setSending(true);
    setProblem(null);
    try {
      await client.execute(comments.reply(entry.itemId, entry.threadId, { body: reply.trim() }));
      setReply(null);
      undo.notify('Reply sent');
      changes.dispatchEvent(new Event('activity'));
    } catch (reason) {
      setProblem(explain(reason));
    } finally {
      setSending(false);
    }
  }
  const revision =
    entry.headSeq !== null &&
    ['publish', 'approve', 'review', 'rollback', 'changes'].includes(entry.kind);
  const title = entry.title || 'Untitled';
  const verb =
    entry.mentioned && (entry.kind === 'comment' || entry.kind === 'reply')
      ? 'mentioned you on'
      : action;
  return (
    <article className="flex min-w-0 items-start gap-3 py-4 wrap-anywhere">
      <PersonAvatar id={entry.actorId} name={entry.actor} small />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
          <Link
            to={collaborationHref(workspaceId, entry.itemId, entry.threadId)}
            onClick={onOpen}
            aria-label={`${entry.actor} ${verb} ${title}`}
            title={`${entry.actor} ${verb} ${title}`}
            className={cn(
              'min-w-0 max-w-full rounded-sm hover:underline active:bg-foreground/7',
              focusRing,
            )}
          >
            <Text
              as="span"
              variant="bodySmall"
              className="inline-block max-w-full align-bottom font-semibold"
              truncate
            >
              {entry.actor}
            </Text>{' '}
            <Text as="span" variant="bodySmall" tone="muted">
              {inItem ? verb.replace(/ (on|of|to|from)$/u, '') : verb}
            </Text>
            {inItem ? null : (
              <>
                {' '}
                <Text
                  as="span"
                  variant="bodySmall"
                  tone="accent"
                  className="inline-block max-w-full align-bottom font-semibold"
                  truncate
                >
                  {title}
                </Text>
              </>
            )}
          </Link>
          <Text
            as="span"
            variant="caption"
            tone="muted"
            className="inline-flex shrink-0 items-center gap-1.5"
          >
            {entry.unseen ? (
              <span className="size-1.5 rounded-full bg-accent-fill">
                <span className="sr-only">New</span>
              </span>
            ) : null}
            <time dateTime={entry.createdAt}>{formatRelativeTime(new Date(entry.createdAt))}</time>
          </Text>
        </div>
        {entry.detail ? <ActivityDetail text={entry.detail} /> : null}
        {entry.targets.length || revision || entry.dueAt || entry.resolved || snoozed ? (
          <Text variant="note" tone="muted" className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {entry.targets.length ? <span>For {entry.targets.join(', ')}</span> : null}
            {revision ? <span>Revision {entry.headSeq}</span> : null}
            {entry.dueAt ? (
              <span className="inline-flex items-center gap-1">
                <Icon icon={CalendarDays} size="sm" />
                Due {formatCalendarDay(entry.dueAt.slice(0, 10))}
              </span>
            ) : null}
            {entry.resolved ? <span>Resolved</span> : null}
            {snoozed && entry.snoozedUntil ? (
              <span>Returns {formatRelativeTime(new Date(entry.snoozedUntil))}</span>
            ) : null}
          </Text>
        ) : null}
        {entry.taskId ? (
          <Link
            className={cn(
              'inline-flex items-center gap-1 self-start rounded-sm text-sm text-accent-text hover:underline',
              focusRing,
            )}
            to={`/w/${workspaceId}?item=${entry.taskId}`}
            onClick={onOpen}
          >
            <Icon icon={ListChecks} size="sm" /> Open linked task
          </Link>
        ) : null}
        {inbox ? (
          <div className="@container/inbox-actions -ml-1 flex flex-wrap items-center gap-x-2">
            {canComment && entry.threadId && !entry.resolved ? (
              <Button
                variant="subtle"
                aria-expanded={replying}
                disabled={sending}
                onClick={() => {
                  setReply(reply === null ? '' : null);
                }}
              >
                <Icon
                  icon={replying ? X : CornerUpLeft}
                  size="sm"
                  className="hidden @3xs/inbox-actions:inline"
                />
                {reply === null ? 'Reply' : 'Cancel'}
              </Button>
            ) : null}
            {restore ? (
              <Button
                variant="subtle"
                disabled={busy || sending}
                onClick={() =>
                  void save({ action: 'restore', eventId }, 'Restored to inbox', () =>
                    entry.done
                      ? { action: 'done', eventId }
                      : { action: 'snooze', eventId, dueAt: entry.snoozedUntil },
                  )
                }
              >
                <Icon icon={RotateCcw} size="sm" /> Restore
              </Button>
            ) : (
              <>
                <Button
                  variant="subtle"
                  aria-label="Snooze 1 hour"
                  title="Snooze 1 hour"
                  disabled={busy || sending}
                  onClick={() =>
                    void save(
                      {
                        action: 'snooze',
                        eventId,
                        dueAt: new Date(Date.now() + 3600000).toISOString(),
                      },
                      'Snoozed for one hour',
                      () => ({ action: 'restore', eventId }),
                    )
                  }
                >
                  <Icon icon={Clock3} size="sm" className="hidden @3xs/inbox-actions:inline" />{' '}
                  Snooze 1h
                </Button>
                <Button
                  variant="subtle"
                  disabled={busy || sending}
                  onClick={() =>
                    void save({ action: 'done', eventId }, 'Moved to Done', () => ({
                      action: 'restore',
                      eventId,
                    }))
                  }
                >
                  <Icon icon={Check} size="sm" className="hidden @3xs/inbox-actions:inline" /> Done
                </Button>
              </>
            )}
          </div>
        ) : null}
        {canComment && !entry.resolved && reply !== null ? (
          <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void sendReply();
            }}
          >
            <Input
              ref={replyInput}
              className="min-w-0 flex-1"
              aria-label="Reply to discussion"
              placeholder="Reply to discussion…"
              readOnly={sending}
              value={reply}
              onChange={(event) => {
                setReply(event.target.value);
              }}
              maxLength={10000}
            />
            <Button
              type="submit"
              aria-label={sending ? 'Sending…' : 'Send reply'}
              disabled={sending || !reply.trim()}
            >
              <Icon icon={Send} size="sm" />
            </Button>
          </form>
        ) : null}
        {error || problem ? (
          <Text variant="note" role="alert">
            {error ?? problem}
          </Text>
        ) : null}
      </div>
    </article>
  );
}

function ActivityDetail({ text }: { text: string }): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 220 || text.split('\n', 5).length > 4;
  if (!long)
    return (
      <Text variant="bodySmall" className="whitespace-pre-wrap">
        {text}
      </Text>
    );
  return (
    <div className="min-w-0">
      <Text
        variant="bodySmall"
        className="whitespace-pre-wrap"
        {...(expanded ? {} : { lines: 3 as const })}
      >
        {text}
      </Text>
      <Button
        variant="ghost"
        className="-ml-1"
        aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
        }}
      >
        {expanded ? 'Show less' : 'Show full message'}
      </Button>
    </div>
  );
}

export function AccessRequest({
  request,
}: {
  request: ActivityPage['requests'][number];
}): ReactNode {
  const { workspaceId, workspace } = useWorkspace();
  const client = useApiClient();
  const undo = useUndo();
  const [role, setRole] = useState<'viewer' | 'commenter' | 'editor'>('viewer');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function respond(action: AccessAction) {
    setBusy(true);
    try {
      await client.execute(collaboration.access(workspaceId, action));
      undo.notify(
        action.action === 'invite' ? 'Workspace invitation sent' : 'Access request declined',
      );
      changes.dispatchEvent(new Event('activity'));
    } catch (reason) {
      setError(explain(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="flex min-w-0 flex-col gap-2 rounded-md bg-surface p-3 wrap-anywhere">
      <div className="flex items-center gap-3">
        <PersonAvatar id={request.principalId} name={request.name} small />
        <Text variant="bodySmall">
          {request.name} requested access to the entire workspace “{workspace.name}”.
        </Text>
      </div>
      {workspace.membershipLocked ? (
        <Text variant="bodySmall" tone="muted">
          This workspace is closed to new members.
        </Text>
      ) : (
        <Field label="Workspace role">
          {(control) => (
            <Select
              {...control}
              value={role}
              onChange={(e) => {
                setRole(e.target.value as typeof role);
              }}
            >
              <option value="viewer">Can view</option>
              <option value="commenter">Can comment</option>
              <option value="editor">Can edit</option>
            </Select>
          )}
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        {workspace.membershipLocked ? null : (
          <Button
            disabled={busy}
            onClick={() => void respond({ action: 'invite', requestId: request.id, role })}
          >
            <Icon icon={UserPlus} size="sm" /> Send invitation
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void respond({ action: 'decline', requestId: request.id })}
        >
          Decline
        </Button>
      </div>
      {error ? <Text role="alert">{error}</Text> : null}
    </article>
  );
}
