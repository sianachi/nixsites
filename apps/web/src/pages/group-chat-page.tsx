import { isNixApiError, items, messages, type PetProfile } from '@nix/api-client';
import { Button, Checkbox, Field, Input, Text, Textarea, focusRing } from '@nix/ui';
import { TemplateItemPicker } from '@nix/web-collections/items/template-item-picker';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { isAborted } from '@nix/web-foundation/lib/guards';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router';
import type { ShellContext } from '../shell/shell-context';

export function GroupChatPage(): ReactElement {
  const { workspaceId } = useWorkspace();
  const { saved, error, reload } = usePetSettings();
  return (
    <div className={`${paneScroller} p-4`}>
      <div className="mx-auto flex max-w-xl flex-col gap-4">
        <Text as="h1" variant="h3">
          New group chat
        </Text>
        {error ? (
          <>
            <Text role="alert">{error}</Text>
            <Button variant="secondary" onClick={reload}>
              Retry
            </Button>
          </>
        ) : null}
        {!saved ? (
          error ? null : (
            <Text role="status">Loading companions…</Text>
          )
        ) : saved.settings.enabled && saved.settings.profiles.length > 0 ? (
          <GroupChatForm
            key={workspaceId}
            workspaceId={workspaceId}
            profiles={saved.settings.profiles}
          />
        ) : (
          <Text>
            Enable a companion in{' '}
            <Link className={`underline ${focusRing}`} to={`/w/${workspaceId}/settings?tab=pets`}>
              Pet settings
            </Link>{' '}
            to start a group chat.
          </Text>
        )}
      </div>
    </div>
  );
}

function GroupChatForm({
  workspaceId,
  profiles,
}: {
  readonly workspaceId: string;
  readonly profiles: readonly PetProfile[];
}): ReactElement {
  const client = useApiClient();
  const navigate = useNavigate();
  const { tree } = useOutletContext<ShellContext>();
  const [parentId, setParentId] = useState<string | null>(null);
  const [title, setTitle] = useState('Group chat');
  const [petIds, setPetIds] = useState<readonly string[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [postedUnder, setPostedUnder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creation = useRef({ title: '', key: '' });
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const recipients = petIds.filter((id) => profiles.some((pet) => pet.id === id));
  const ready =
    recipients.length > 0 && draft.trim() !== '' && (parentId !== null || title.trim() !== '');
  const checkId = postedUnder ?? (error ? createdId : null);

  async function start(): Promise<void> {
    if (!ready || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const options = { signal: controller.signal };
    setBusy(true);
    setError('');
    setPostedUnder(null);
    let destination = createdId ?? parentId;
    let posting = false;
    try {
      if (!destination) {
        const name = title.trim();
        if (name !== creation.current.title)
          creation.current = { title: name, key: crypto.randomUUID() };
        const note = await client.execute(
          items.createItem(workspaceId, {
            title: name,
            type: 'note',
            idempotencyKey: creation.current.key,
          }),
          options,
        );
        notifyItemChildrenChanged(workspaceId, null);
        if (isAborted(controller.signal)) return;
        destination = note.id;
        setCreatedId(note.id);
      } else if (!createdId) {
        const item = await client.query(items.itemById(destination), {
          ...options,
          forceRefresh: true,
        });
        if (item.workspaceId !== workspaceId || item.type === 'message') {
          setError('Choose a workspace item outside an existing message thread.');
          return;
        }
      }
      if (isAborted(controller.signal)) return;
      posting = true;
      const posted = await client.execute(
        messages.post(workspaceId, destination, {
          text: draft.trim(),
          to: recipients.map((id) => ({ id, kind: 'pet' })),
        }),
        options,
      );
      notifyItemChildrenChanged(workspaceId, destination);
      if (!isAborted(controller.signal))
        void navigate(`/w/${workspaceId}?item=${posted.message.id}`, { replace: true });
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (
        isNixApiError(cause) &&
        cause.status !== undefined &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        setError(cause.detail ?? 'Check your destination and companions, then try again.');
      } else if (posting) {
        setPostedUnder(destination);
        setError(
          'The first message could not be confirmed. Check the destination for your thread before sending again.',
        );
      } else {
        setError('The destination could not be confirmed. Check your connection and try again.');
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (postedUnder === null) void start();
      }}
    >
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <legend>
          <Text as="span" variant="kicker">
            Companions
          </Text>
        </legend>
        {profiles.map((pet) => (
          <Checkbox
            key={pet.id}
            label={pet.name}
            checked={recipients.includes(pet.id)}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setPetIds((current) =>
                checked ? [...current, pet.id] : current.filter((id) => id !== pet.id),
              );
            }}
          />
        ))}
      </fieldset>
      {profiles.length === 1 ? (
        <Link className={`underline ${focusRing}`} to={`/w/${workspaceId}/settings?tab=pets`}>
          Add another companion in Settings
        </Link>
      ) : null}
      <Field label="First message">
        {(control) => (
          <Textarea
            {...control}
            value={draft}
            disabled={busy}
            rows={4}
            maxLength={16000}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
            }}
          />
        )}
      </Field>
      <fieldset
        disabled={busy || Boolean(checkId) || Boolean(createdId)}
        className="flex flex-col gap-3"
      >
        <TemplateItemPicker
          label="Find a destination"
          choiceLabel="Save chat under"
          noneLabel="New top-level note"
          value={parentId ?? ''}
          loadedItems={tree.items.filter((item) => item.type !== 'message')}
          onChange={setParentId}
        />
        {!parentId ? (
          <Field label="New note title">
            {(control) => (
              <Input
                {...control}
                value={title}
                maxLength={240}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                }}
              />
            )}
          </Field>
        ) : null}
      </fieldset>
      <Text variant="note" tone="muted">
        Anyone who can read the destination can read this thread and the companions’ replies.
      </Text>
      {error ? <Text role="alert">{error}</Text> : null}
      {checkId ? (
        <div className="flex flex-wrap items-center gap-2">
          <Link
            className={`underline ${focusRing}`}
            target="_blank"
            rel="noreferrer"
            to={`/w/${workspaceId}?item=${checkId}`}
          >
            Open destination note
          </Link>
          <Button
            variant="secondary"
            onClick={() => {
              setPostedUnder(null);
              setCreatedId(null);
              setParentId(null);
              creation.current = { title: '', key: '' };
              setError('');
            }}
          >
            Change destination
          </Button>
        </div>
      ) : null}
      {postedUnder ? (
        <Button
          type="button"
          disabled={busy || !ready}
          onClick={() => {
            void start();
          }}
        >
          I checked the destination. Send again
        </Button>
      ) : (
        <Button type="submit" disabled={busy || !ready}>
          {busy ? 'Starting…' : 'Start group chat'}
        </Button>
      )}
    </form>
  );
}
