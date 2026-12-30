import type { ReactNode } from 'react';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import type { CollaborationInfo, CollaborationThread } from '@nix/api-client';
import {
  Button,
  Field,
  Icon,
  Input,
  Menu,
  Text,
  cn,
  focusRing,
  useUndo,
  type MenuAction,
} from '@nix/ui';
import {
  Bell,
  BellOff,
  CalendarDays,
  Link2,
  ListChecks,
  MessageSquarePlus,
  MoreHorizontal,
  Plus,
  UserRound,
  UserRoundPlus,
} from 'lucide-react';
import { formatCalendarDay } from '@nix/web-foundation/lib/date-format';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useState } from 'react';
import { Link } from 'react-router';
import { PeoplePicker, type Person } from './people-picker';
import { collaborationHref, useCollaborationWrite } from './use-collaboration';

// A short panel may open the form below the fold. Reveal the save controls too.
function focusAction(form: HTMLFormElement | null): void {
  form?.querySelector('input')?.focus({ preventScroll: true });
  form?.scrollIntoView({ block: 'nearest' });
}

export function ThreadActions({
  itemId,
  threadId,
  info,
  resolved,
}: {
  itemId: string;
  threadId: string;
  info: CollaborationInfo;
  resolved: boolean;
}): ReactNode {
  const { workspaceId } = useWorkspace();
  const { save, busy, error } = useCollaborationWrite(itemId);
  const undo = useUndo();
  const [form, setForm] = useState<'assign' | 'task' | 'decision' | null>(null);
  const [editingAssignment, setEditingAssignment] = useState<string | null>(null);
  const [text, setText] = useState('');
  const thread = info.threads.find((t) => t.threadId === threadId);
  if (!thread) return null;
  const { assignmentId, assigneeId, dueAt, following, acknowledged, acknowledgements, taskId } =
    thread;
  const outdated =
    (form === 'assign' || form === 'task') &&
    (editingAssignment !== assignmentId || resolved || (form === 'task' && taskId !== null));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        new URL(collaborationHref(workspaceId, itemId, threadId), window.location.origin).href,
      );
      undo.notify('Copied discussion link');
    } catch {
      undo.notify('Could not copy the link. Check clipboard permissions.');
    }
  };
  const actions: MenuAction[] = [
    {
      label: following ? 'Unfollow' : 'Follow',
      icon: following ? BellOff : Bell,
      disabled: busy,
      onSelect: () =>
        void save(
          { action: following ? 'unfollow' : 'follow', threadId },
          following ? 'Stopped following discussion' : 'Following discussion',
          () => ({ action: following ? 'follow' : 'unfollow', threadId }),
        ),
    },
  ];
  if (info.canComment)
    actions.push({
      label:
        (acknowledged ? 'Acknowledged' : 'Acknowledge') +
        (acknowledgements ? ` (${String(acknowledgements)})` : ''),
      role: 'menuitemcheckbox',
      checked: acknowledged,
      disabled: busy,
      onSelect: () =>
        void save(
          { action: acknowledged ? 'unacknowledge' : 'acknowledge', threadId },
          acknowledged ? 'Acknowledgement removed' : 'Acknowledged discussion',
          () => ({ action: acknowledged ? 'acknowledge' : 'unacknowledge', threadId }),
        ),
    });
  actions.push({ label: 'Copy discussion link', icon: Link2, onSelect: () => void copy() });
  if (info.canEdit)
    actions.push({
      label: 'Record decision',
      icon: MessageSquarePlus,
      onSelect: () => {
        setText('');
        setForm('decision');
      },
    });
  return (
    <div className="@container/thread-actions flex min-w-0 flex-col gap-2">
      {assigneeId ? (
        <Text
          variant="note"
          tone="muted"
          className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
        >
          <span className="inline-flex min-w-0 items-center gap-1">
            <Icon icon={UserRound} size="sm" className="shrink-0" />
            <span className="wrap-anywhere">
              <span className="sr-only">Assigned to </span>
              {thread.assignee ?? 'Former member'}
            </span>
          </span>
          {dueAt ? (
            <span className="inline-flex items-center gap-1">
              <Icon icon={CalendarDays} size="sm" /> Due {formatCalendarDay(dueAt.slice(0, 10))}
            </span>
          ) : null}
        </Text>
      ) : null}
      {form === null ? (
        <div className="-mx-1 flex min-w-0 flex-wrap items-center gap-x-1">
          {info.canComment && !resolved ? (
            <Button
              variant="subtle"
              onClick={() => {
                setEditingAssignment(assignmentId);
                setForm('assign');
              }}
            >
              <Icon icon={UserRoundPlus} size="sm" className="hidden @3xs/thread-actions:inline" />
              {assigneeId ? 'Reassign' : 'Assign'}
            </Button>
          ) : null}
          {taskId ? (
            <Link
              className={cn(
                'inline-flex min-h-(--control-md) items-center gap-1 rounded-md px-1 text-sm font-medium text-accent-text hover:underline any-pointer-coarse:min-h-(--control-lg)',
                focusRing,
              )}
              to={`/w/${workspaceId}?item=${taskId}`}
            >
              <Icon icon={ListChecks} size="sm" className="hidden @3xs/thread-actions:inline" />{' '}
              Open task
            </Link>
          ) : info.canEdit && !resolved ? (
            <Button
              variant="subtle"
              onClick={() => {
                setText('');
                setEditingAssignment(assignmentId);
                setForm('task');
              }}
            >
              <Icon icon={Plus} size="sm" className="hidden @3xs/thread-actions:inline" /> Create
              task
            </Button>
          ) : null}
          <Menu label="Discussion actions" items={actions}>
            {(trigger) => (
              <Button
                {...trigger}
                variant="subtle"
                className="ml-auto w-(--control-md)"
                aria-label="Discussion actions"
                title="Discussion actions"
              >
                <Icon icon={MoreHorizontal} />
              </Button>
            )}
          </Menu>
        </div>
      ) : null}
      {outdated ? (
        <Text role="alert" variant="note">
          This discussion changed. Check its current assignment and reopen the action.
        </Text>
      ) : null}
      {form === 'assign' ? (
        <Assignment
          thread={thread}
          busy={busy || outdated}
          cancel={() => {
            setForm(null);
          }}
          submit={async (targets, date) => {
            if (outdated) return;
            const result = await save(
              { action: 'assign', threadId, assignmentId, targets, dueAt: date },
              targets.length ? 'Discussion assigned' : 'Assignment cleared',
              (saved) => ({
                action: 'assign',
                threadId,
                assignmentId: saved.eventId,
                targets: assigneeId ? [assigneeId] : [],
                dueAt,
              }),
            );
            if (result) setForm(null);
          }}
        />
      ) : null}
      {form === 'task' || form === 'decision' ? (
        <form
          key={form}
          ref={focusAction}
          className="-mx-3 flex min-w-0 flex-col gap-2 border-t border-divider p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!text.trim() || outdated) return;
            void save(
              { action: form, detail: text.trim(), threadId, assignmentId },
              form === 'task' ? 'Created task in the workspace' : 'Decision recorded',
            ).then((result) => {
              if (result?.taskId) notifyItemChildrenChanged(workspaceId, null);
              if (result) setForm(null);
            });
          }}
        >
          <Field label={form === 'task' ? 'Task title' : 'Decision and reason'}>
            {(control) => (
              <Input
                {...control}
                required
                maxLength={form === 'task' ? 300 : 2000}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                }}
              />
            )}
          </Field>
          {form === 'task' ? (
            <Text variant="note" tone="muted">
              This title, assignee and due date will be visible at the workspace root. The
              discussion stays here.
            </Text>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || outdated || !text.trim()}>
              {busy ? 'Saving…' : form === 'task' ? 'Save task' : 'Save decision'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setForm(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {error ? (
        <Text variant="note" role="alert">
          {error}
        </Text>
      ) : null}
    </div>
  );
}

function Assignment({
  thread,
  busy,
  submit,
  cancel,
}: {
  thread: CollaborationThread;
  busy: boolean;
  submit: (targets: string[], date: string | null) => Promise<void>;
  cancel: () => void;
}) {
  const [people, setPeople] = useState<Person[]>([]);
  const [due, setDue] = useState(thread.dueAt?.slice(0, 10) ?? '');
  return (
    <form
      ref={focusAction}
      className="-mx-3 flex min-w-0 flex-col gap-2 border-t border-divider p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (people.length)
          void submit(
            people.map((p) => p.id),
            due ? new Date(due + 'T12:00:00Z').toISOString() : null,
          );
      }}
    >
      <Text variant="bodySmall" className="font-semibold">
        {thread.assigneeId ? 'Reassign discussion' : 'Assign discussion'}
      </Text>
      <PeoplePicker single people={people} onChange={setPeople} />
      <Field label="Due date (optional)">
        {(control) => (
          <Input
            {...control}
            type="date"
            value={due}
            onChange={(e) => {
              setDue(e.target.value);
            }}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-1">
        <Button type="submit" fullWidth disabled={busy || !people.length}>
          {busy ? 'Saving…' : 'Save assignment'}
        </Button>
        {thread.assigneeId ? (
          <Button
            variant="subtle"
            type="button"
            disabled={busy}
            onClick={() => void submit([], null)}
          >
            Unassign
          </Button>
        ) : null}
        <Button variant="subtle" className="ml-auto" type="button" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
