import { items, workspaces } from '@nix/api-client';
import { Button, Checkbox, Dialog, Icon, Input, Select, Text, Textarea, useUndo } from '@nix/ui';
import { WorkspaceItemPicker } from '@nix/web-collections/items/item-picker';
import { useChatActions } from '@nix/web-foundation/layout/chat-actions';
import type { ChatMessageActionsProps } from '@nix/web-foundation/layout/chat-message-actions';
import { useDrawerNavigation } from '@nix/web-foundation/layout/viewport';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useAuth } from '@nix/web-platform/auth/auth-provider';
import { writeImportedBody } from '@nix/web-workspaces/import/note-body-writer';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { FileText, Folder, LockKeyhole, SquareCheck, Users } from 'lucide-react';
import { useId, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import {
  createMessageWork,
  messageWorkDocument,
  type MessageWork,
  type WorkKind,
} from './create-message-work';
import { useLoad } from './use-load';
import { useChatFormGuard } from './use-workspace-chat';

function ParentPicker({
  workspace,
  change,
}: {
  readonly workspace: string;
  readonly change: (id: string | null, title: string) => void;
}): ReactElement {
  const { state, reload } = useLoad(`destinations:${workspace}`, async (client, signal) => {
    const roots = [];
    for await (const item of client.paginate(items.listItems(workspace, { pageSize: 50 }), {
      signal,
    })) {
      if (!item.noChildren) roots.push({ id: item.id, title: item.title });
      if (roots.length >= 50) break;
    }
    return roots;
  });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <WorkspaceItemPicker
        workspaceId={workspace}
        label="Find a location"
        choiceLabel="Save under"
        noneLabel="Choose an item"
        loadedItems={state.status === 'ready' ? state.data : []}
        value=""
        onChange={change}
      />
      {state.status === 'loading' ? (
        <Text variant="note" tone="muted" role="status">
          Loading locations…
        </Text>
      ) : null}
      {state.status === 'error' ? (
        <Button variant="ghost" onClick={reload}>
          Retry loading locations
        </Button>
      ) : null}
    </div>
  );
}

function Assignee({
  workspace,
  value,
  change,
}: {
  readonly workspace: string;
  readonly value: string;
  readonly change: (id: string) => void;
}): ReactElement {
  const [search, setSearch] = useState('');
  const { state, reload } = useLoad(`assign:${workspace}:${search}`, async (client, signal) =>
    workspace
      ? client.query(
          workspaces.listAssignablePrincipalsPage(workspace, { query: search, limit: 100 }),
          { signal, forceRefresh: true },
        )
      : null,
  );
  const page = state.status === 'ready' ? state.data : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="flex min-w-0 flex-col gap-1">
        <Text variant="note">Assign to</Text>
        <Select
          value={value}
          disabled={!page}
          onChange={(event) => {
            change(event.target.value);
          }}
        >
          <option value="">Unassigned</option>
          {page?.items
            .filter((person) => person.kind === 'user')
            .map((person) => (
              <option value={person.principalId} key={person.principalId}>
                {person.displayName}
              </option>
            ))}
        </Select>
      </label>
      {search || page?.nextCursor ? (
        <Input
          aria-label="Find an assignee"
          placeholder="Find a person"
          value={search}
          onChange={(event) => {
            change('');
            setSearch(event.target.value);
          }}
        />
      ) : null}
      {state.status === 'error' ? (
        <Button variant="ghost" onClick={reload}>
          Retry loading people
        </Button>
      ) : null}
    </div>
  );
}

export function MessageWorkDialog({
  kind,
  message,
  close,
}: {
  readonly kind: WorkKind;
  readonly message: ChatMessageActionsProps;
  readonly close: () => void;
}): ReactElement {
  const chat = useChatActions();
  const narrow = useDrawerNavigation();
  const { workspaces: choices } = useWorkspace();
  const [openedAt] = useState(Date.now);
  const destinations = choices.filter(
    (item) =>
      item.lifecycleState === 'active' &&
      !item.pendingInvitationId &&
      (!item.passwordProtected ||
        (item.unlockedUntil && Date.parse(item.unlockedUntil) > openedAt)),
  );
  const [workspaceId, setWorkspace] = useState('');
  const [nested, setNested] = useState(false);
  const [parent, setParent] = useState<{ id: string; title: string } | null>(null);
  const parentId = parent?.id ?? null;
  const destination = destinations.find((item) => item.id === workspaceId);
  const task = kind === 'task';
  const action = task ? 'Create task' : 'Create note';
  const titleRef = useRef<HTMLInputElement>(null);
  const [original] = useState(() => ({
    title: task ? (message.text.trim().split(/\r?\n/)[0] ?? '').slice(0, 120) : '',
    text: task ? '' : message.text,
  }));
  const [title, setTitle] = useState(original.title);
  const [text, setText] = useState(original.text);
  const [link, setLink] = useState(false);
  const [assignee, setAssignee] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [partial, setPartial] = useState<{ itemId: string; work: MessageWork } | null>(null);
  useChatFormGuard(
    busy ||
      title !== original.title ||
      text !== original.text ||
      !!workspaceId ||
      !!assignee ||
      !!due ||
      link,
  );
  const submitted = useRef<{ fingerprint: string; key: string } | null>(null);
  const client = useApiClient();
  const { getAccessToken } = useAuth();
  const undo = useUndo();
  const navigate = useNavigate();
  const formId = useId();
  const ready = !!title.trim() && !!destination && (!nested || !!parentId);

  function open(itemId: string): void {
    close();
    if (narrow) chat?.dismiss();
    void navigate(`/w/${workspaceId}?item=${itemId}`);
  }

  async function retryDetails(): Promise<void> {
    if (busy || !partial) return;
    setBusy(true);
    setProblem('');
    try {
      const token = await getAccessToken();
      if (!token) {
        setProblem('Sign in to save the details.');
        return;
      }
      const written = await writeImportedBody({
        token,
        itemId: partial.itemId,
        doc: messageWorkDocument(partial.work),
        onlyIfEmpty: true,
      });
      if (!written.ok) {
        setProblem(written.error);
        return;
      }
      close();
      undo.notify('Details saved', {
        label: `Open ${kind}`,
        onAction: () => {
          open(partial.itemId);
        },
      });
    } catch {
      setProblem('The details could not be saved. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submit(): Promise<void> {
    if (busy || partial || !destination || !ready) return;
    setProblem('');
    const reviewed: MessageWork = {
      kind,
      workspaceId,
      parentId,
      title,
      text,
      due,
      assignee,
      source: link ? { target: message.target, position: message.position } : null,
    };
    const fingerprint = JSON.stringify(reviewed);
    if (submitted.current?.fingerprint !== fingerprint)
      submitted.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    const result = await createMessageWork(client, getAccessToken, reviewed, submitted.current.key);
    setBusy(false);
    if (!result.ok) {
      setProblem(
        `Could not create the ${kind}. Check your connection and write access to ${destination.name}.`,
      );
      return;
    }
    const { itemId, bodyError } = result;
    const label = `${task ? 'Task' : 'Note'} created in ${destination.name}`;
    undo.push(label, async () => {
      await client.execute(items.deleteItem(workspaceId, itemId));
      notifyItemChildrenChanged(workspaceId, parentId);
    });
    if (bodyError !== null) {
      setPartial({ itemId, work: reviewed });
      setProblem(
        `The ${kind} was created, but the body could not be saved. Retry the details or open it to compare.`,
      );
      return;
    }
    close();
    undo.notify(label, {
      label: `Open ${kind}`,
      onAction: () => {
        open(itemId);
      },
    });
  }

  return (
    <Dialog
      open
      title={action}
      titleIcon={task ? SquareCheck : FileText}
      className="sm:max-w-lg"
      initialFocus={titleRef}
      onClose={close}
      closeDisabled={busy}
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {partial ? 'Close' : 'Cancel'}
          </Button>
          {partial ? (
            <>
              <Button
                disabled={busy}
                variant="secondary"
                onClick={() => {
                  open(partial.itemId);
                }}
              >
                Open {kind}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  void retryDetails();
                }}
              >
                {busy ? 'Saving…' : 'Retry details'}
              </Button>
            </>
          ) : (
            <Button type="submit" form={formId} disabled={busy || !ready}>
              {busy ? 'Creating…' : action}
            </Button>
          )}
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset className="flex min-w-0 flex-col gap-3 px-1" disabled={busy || !!partial}>
          <label className="flex flex-col gap-1">
            <Text variant="note">{task ? 'Task name' : 'Note title'}</Text>
            <Input
              ref={titleRef}
              value={title}
              required
              maxLength={500}
              placeholder={task ? 'What needs to happen?' : 'Name your note'}
              onChange={(event) => {
                setTitle(event.target.value);
              }}
            />
          </label>
          {parent && destination ? (
            <div className="flex min-w-0 flex-col gap-1">
              <Text variant="note">Save in</Text>
              <Button
                variant="secondary"
                className="h-auto min-h-(--control-lg) w-full min-w-0 justify-start gap-2 px-3 py-1.5 text-left"
                aria-label={`Change destination, ${parent.title}, ${destination.name}`}
                onClick={() => {
                  setParent(null);
                  setProblem('');
                }}
              >
                <Icon icon={Folder} size="sm" className="shrink-0 text-accent-text" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <Text as="span" variant="bodySmall" truncate>
                    {parent.title || 'Untitled'}
                  </Text>
                  <Text as="span" variant="caption" tone="muted" truncate>
                    {destination.name}
                  </Text>
                </span>
                <Text as="span" variant="note" className="text-accent-text">
                  Change
                </Text>
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1">
                <label htmlFor={`${formId}-destination`}>
                  <Text as="span" variant="note">
                    Save in
                  </Text>
                </label>
                {destination ? (
                  <Button
                    variant="ghost"
                    className="h-auto px-1"
                    aria-expanded={nested}
                    onClick={() => {
                      setNested(!nested);
                      setParent(null);
                      setProblem('');
                    }}
                  >
                    {nested ? 'Use top level' : 'Choose an item'}
                  </Button>
                ) : null}
              </div>
              <Select
                id={`${formId}-destination`}
                required
                value={workspaceId}
                onChange={(event) => {
                  setWorkspace(event.target.value);
                  setParent(null);
                  setNested(false);
                  setAssignee('');
                  setProblem('');
                }}
              >
                <option value="">Choose a workspace</option>
                {destinations.map((entry) => (
                  <option value={entry.id} key={entry.id}>
                    {entry.name}
                    {nested ? '' : ' · Top level'}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {nested && destination && !parent ? (
            <ParentPicker
              key={workspaceId}
              workspace={workspaceId}
              change={(id, name) => {
                setParent(id ? { id, title: name } : null);
              }}
            />
          ) : null}
          <div className="flex items-start gap-2 rounded-md bg-accent/10 p-3">
            <Icon
              icon={destination ? Users : LockKeyhole}
              size="sm"
              className="mt-0.5 shrink-0 text-accent-text"
            />
            <Text variant="note" role="status" className="wrap-anywhere">
              {destination
                ? nested
                  ? parent
                    ? 'Anyone who can read the selected item can see this copy, even if you leave the chat.'
                    : 'Choose an item to see where this copy will be saved.'
                  : `Anyone who can read the top level of ${destination.name} can see this copy, even if you leave the chat.`
                : 'Review the text and choose where to save the copy.'}
              {link ? ' The link still requires chat access.' : ' Attachments stay in the chat.'}
            </Text>
          </div>
          {task ? (
            <div className="grid min-w-0 grid-cols-2 gap-3">
              <label htmlFor={`${formId}-due`} className="flex min-w-0 flex-col gap-1">
                <Text variant="note">Due date</Text>
                <Input
                  id={`${formId}-due`}
                  type="date"
                  value={due}
                  onChange={(event) => {
                    setDue(event.target.value);
                  }}
                />
              </label>
              <Assignee
                key={workspaceId}
                workspace={workspaceId}
                value={assignee}
                change={setAssignee}
              />
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-1">
              <label htmlFor={`${formId}-body`}>
                <Text as="span" variant="note">
                  {task ? 'Details' : 'Note text'}
                </Text>
              </label>
              {message.text && !text ? (
                <Button
                  variant="ghost"
                  className="h-auto px-1"
                  onClick={() => {
                    setText(message.text);
                  }}
                >
                  Use message text
                </Button>
              ) : null}
            </div>
            <Textarea
              id={`${formId}-body`}
              rows={task ? 2 : 4}
              value={text}
              placeholder={task ? 'Add details (optional)' : 'Write a note'}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
          <Checkbox
            label="Include a link to the original message"
            checked={link}
            onChange={(event) => {
              setLink(event.target.checked);
            }}
          />
        </fieldset>
        {problem ? (
          <Text role="alert" className="mt-2 text-danger" variant="note">
            {problem}
          </Text>
        ) : null}
      </form>
    </Dialog>
  );
}
