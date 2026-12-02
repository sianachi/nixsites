import { isNixApiError, items, skills, type PetProfile } from '@nix/api-client';
import { Button, Checkbox, Field, Input, Text, focusRing } from '@nix/ui';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { SkillChecklist } from '@nix/web-pets/pets/chat/chat-skills';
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
  const [skillIds, setSkillIds] = useState<readonly string[]>([]);
  const [error, setError] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const recipients = profiles.filter((pet) => petIds.includes(pet.id));
  const ready = recipients.length > 0 && title.trim() !== '';

  function toggle(id: string, on: boolean): void {
    setPetIds((current) => (on ? [...current, id] : current.filter((entry) => entry !== id)));
  }

  async function start(): Promise<void> {
    if (!ready || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const options = { signal: controller.signal };
    setBusy(true);
    setError('');
    try {
      // The chat is one item at the chosen place. A retry after a failed skills step reuses it.
      let chatId = createdId;
      if (!chatId) {
        const chat = await client.execute(
          items.createGroupChat(workspaceId, { petIds, parentId, title: title.trim() }),
          options,
        );
        notifyItemChildrenChanged(workspaceId, parentId);
        if (isAborted(controller.signal)) return;
        chatId = chat.id;
        setCreatedId(chat.id);
      }
      if (skillIds.length > 0) {
        await client.execute(skills.setEnabled(chatId, [...skillIds]), options);
      }
      if (!isAborted(controller.signal)) void navigate(`/w/${workspaceId}?item=${chatId}`);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(
        isNixApiError(cause) &&
          cause.status !== undefined &&
          cause.status >= 400 &&
          cause.status < 500
          ? (cause.detail ?? 'Check your location and companions, then try again.')
          : 'The chat could not be started. Check your connection and try again.',
      );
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
        void start();
      }}
    >
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <legend>
          <Text as="span" variant="kicker">
            Companions
          </Text>
        </legend>
        <Participants
          pets={recipients}
          onRemove={(id) => {
            toggle(id, false);
          }}
        />
        <ul className="m-0 grid list-none gap-1 p-0 sm:grid-cols-2">
          {profiles.map((pet) => (
            <li key={pet.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border px-2 py-1 has-[:checked]:border-foreground has-[:focus-visible]:ring-2">
                <Checkbox
                  aria-label={pet.name}
                  checked={petIds.includes(pet.id)}
                  onChange={(event) => {
                    toggle(pet.id, event.currentTarget.checked);
                  }}
                />
                <PetAvatar appearance={pet.appearance} motion="reduced" size="header" label="" />
                <Text as="span">{pet.name}</Text>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      {profiles.length === 1 ? (
        <Link className={`underline ${focusRing}`} to={`/w/${workspaceId}/settings?tab=pets`}>
          Add another companion in Settings
        </Link>
      ) : null}
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <legend>
          <Text as="span" variant="kicker">
            Skills for this chat
          </Text>
        </legend>
        <SkillChecklist
          workspaceId={workspaceId}
          chosen={skillIds}
          onToggle={(skill, on) => {
            setSkillIds((current) =>
              on ? [...current, skill.id] : current.filter((id) => id !== skill.id),
            );
          }}
        />
      </fieldset>
      <fieldset disabled={busy} className="flex flex-col gap-3">
        <TemplateItemPicker
          label="Find a location"
          choiceLabel="Save chat under"
          noneLabel="Workspace top level"
          value={parentId ?? ''}
          loadedItems={tree.items.filter((item) => item.type !== 'message' && item.type !== 'chat')}
          onChange={setParentId}
        />
        <Field label="Chat name">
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
      </fieldset>
      <Text variant="note" tone="muted">
        Anyone who can read this chat can read its messages and the companions’ replies.
      </Text>
      {error ? <Text role="alert">{error}</Text> : null}
      <Button type="submit" disabled={busy || !ready}>
        {busy ? 'Starting…' : 'Start group chat'}
      </Button>
    </form>
  );
}

/** The chosen companions as avatar chips; with `onRemove` each has a button to drop it. */
function Participants({
  pets,
  onRemove,
}: {
  readonly pets: readonly PetProfile[];
  readonly onRemove?: (id: string) => void;
}): ReactElement | null {
  if (pets.length === 0) return null;
  return (
    <ul aria-label="In this chat" className="m-0 flex list-none flex-wrap gap-2 p-0">
      {pets.map((pet) => (
        <li
          key={pet.id}
          className="flex items-center gap-1 rounded-md border border-border py-0.5 pl-1 pr-2"
        >
          <PetAvatar appearance={pet.appearance} motion="reduced" size="header" label="" />
          <Text as="span">{pet.name}</Text>
          {onRemove ? (
            <button
              type="button"
              className={`ml-1 rounded-sm px-1 ${focusRing}`}
              aria-label={`Remove ${pet.name}`}
              onClick={() => {
                onRemove(pet.id);
              }}
            >
              ×
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
