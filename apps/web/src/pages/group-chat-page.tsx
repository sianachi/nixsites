import { isNixApiError, items, skills } from '@nix/api-client';
import { Button, Dialog, Icon, Text, focusRing } from '@nix/ui';
import { SkillChecklist } from '@nix/web-pets/pets/chat/chat-skills';
import { WorkspaceItemPicker } from '@nix/web-collections/items/item-picker';
import { isAborted } from '@nix/web-foundation/lib/guards';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { ChevronDown, Folder, LockKeyhole, Users, WandSparkles } from 'lucide-react';
import { useChatFormGuard } from '../chats/use-workspace-chat';
import type { ChatMember } from '../chats/use-chat-members';
import { GroupChatName, GroupChatPets } from '../messages/group-chat-editor';
import { GroupChatPeople, MAX_GUESTS } from '../messages/group-chat-people';
import type { StudioContext } from '../shell/shell-context';

export function GroupChatPage(): ReactElement {
  const { tree, close } = useOutletContext<StudioContext>();
  return <NewGroupChat tree={tree} close={close} />;
}

export function NewGroupChat({
  tree,
  close,
  onCreated,
}: StudioContext & {
  readonly onCreated?: (chatId: string) => void;
}): ReactElement {
  const { workspaceId } = useWorkspace();
  const { saved, error: settingsError, reload } = usePetSettings();
  const [search] = useSearchParams();
  const fromChats = search.get('from') === 'chats';
  const client = useApiClient();
  const navigate = useNavigate();
  const formId = useId();
  const [expanded, setExpanded] = useState<'location' | 'skills' | null>(null);
  const profiles = saved?.settings.enabled ? saved.settings.profiles : [];
  const [parentId, setParentId] = useState<string | null>(null);
  const [title, setTitle] = useState('Group chat');
  const [petIds, setPetIds] = useState<readonly string[]>([]);
  const [people, setPeople] = useState<readonly ChatMember[]>([]);
  const [skillIds, setSkillIds] = useState<readonly string[]>([]);
  const [error, setError] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const recipients = petIds.filter((id) => profiles.some((pet) => pet.id === id));
  const guestCount = recipients.length + people.length;
  useChatFormGuard(
    busy ||
      !!createdId ||
      title !== 'Group chat' ||
      !!parentId ||
      guestCount > 0 ||
      skillIds.length > 0,
  );
  const ready = guestCount > 0 && guestCount <= MAX_GUESTS && title.trim() !== '';
  const destination =
    parentId === null
      ? 'Workspace top level'
      : (tree.items.find((item) => item.id === parentId)?.title ?? 'Selected item');

  function openChat(chatId: string): void {
    if (onCreated) {
      onCreated(chatId);
      return;
    }
    const target = fromChats
      ? `/w/${workspaceId}/chats?group=${chatId}`
      : `/w/${workspaceId}?item=${chatId}`;
    void navigate(target, { replace: true });
  }

  async function start(): Promise<void> {
    if (!ready || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const options = { signal: controller.signal };
    setBusy(true);
    setError('');
    let chatId = createdId;
    try {
      // If skills fail, a retry must attach them to the chat already created.
      if (!chatId) {
        const chat = await client.execute(
          items.createGroupChat(workspaceId, {
            petIds: recipients,
            personIds: people.map((person) => person.id),
            parentId,
            title: title.trim(),
          }),
          options,
        );
        notifyItemChildrenChanged(workspaceId, parentId);
        if (isAborted(controller.signal)) return;
        chatId = chat.id;
        setCreatedId(chat.id);
      }
      if (recipients.length > 0 && skillIds.length > 0) {
        await client.execute(skills.setEnabled(chatId, [...skillIds]), options);
      }
      if (!isAborted(controller.signal)) openChat(chatId);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (chatId !== null) {
        setExpanded('skills');
        setError(
          'The chat was created, but its skills could not be saved. Retry or open the chat without them.',
        );
      } else {
        setError(
          isNixApiError(cause) &&
            cause.status !== undefined &&
            cause.status >= 400 &&
            cause.status < 500
            ? (cause.detail ?? 'Check the location and participants, then try again.')
            : 'The chat could not be started. Check your connection and try again.',
        );
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title="New group chat"
      titleIcon={Users}
      onClose={close}
      closeDisabled={busy}
      className="sm:max-w-lg"
      actions={
        <>
          {error ? (
            <Text role="alert" variant="bodySmall" className="w-full text-danger">
              {error}
            </Text>
          ) : null}
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (createdId) openChat(createdId);
              else close();
            }}
          >
            {createdId ? 'Open chat' : 'Cancel'}
          </Button>
          {createdId === null || skillIds.length > 0 ? (
            <Button type="submit" form={formId} disabled={busy || !ready}>
              {busy
                ? createdId
                  ? 'Saving…'
                  : 'Starting…'
                : createdId
                  ? 'Retry skills'
                  : 'Start group chat'}
            </Button>
          ) : null}
        </>
      }
    >
      {settingsError ? (
        <div className="flex items-center justify-between gap-2">
          <Text role="alert">{settingsError}</Text>
          <Button variant="secondary" onClick={reload}>
            Retry
          </Button>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col gap-4">
        <form
          id={formId}
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <GroupChatName value={title} onChange={setTitle} disabled={busy || createdId !== null} />
        </form>
        <GroupChatPeople
          workspace={workspaceId}
          selected={people}
          onChange={setPeople}
          petCount={recipients.length}
          disabled={busy || createdId !== null}
        />
        {profiles.length > 0 ? (
          <GroupChatPets
            pets={profiles}
            selected={recipients}
            peopleCount={people.length}
            onChange={(ids) => {
              setPetIds(ids);
              if (ids.length === 0) {
                setSkillIds([]);
                if (expanded === 'skills') setExpanded(null);
              }
            }}
            disabled={busy || createdId !== null}
          />
        ) : null}
        {profiles.length === 1 ? (
          <Link
            className={`self-start underline ${focusRing}`}
            to={`/w/${workspaceId}/settings?tab=pets`}
          >
            Add another companion in Settings
          </Link>
        ) : null}
        <div className="flex min-w-0 flex-col divide-y divide-divider border-y border-divider">
          <div>
            <Button
              type="button"
              variant="subtle"
              className="min-h-(--control-lg) w-full justify-start gap-2 px-1"
              aria-expanded={expanded === 'location'}
              disabled={busy || createdId !== null}
              onClick={() => {
                setExpanded(expanded === 'location' ? null : 'location');
              }}
            >
              <Icon icon={Folder} size="sm" />
              <Text variant="bodySmall" as="span" className="shrink-0 font-semibold">
                Save in
              </Text>
              <Text
                as="span"
                variant="bodySmall"
                tone="muted"
                className="min-w-0 flex-1 text-right"
                truncate
                title={destination}
              >
                {destination}
              </Text>
              <Icon
                icon={ChevronDown}
                size="sm"
                className={expanded === 'location' ? 'rotate-180' : ''}
              />
            </Button>
            <fieldset
              hidden={expanded !== 'location'}
              disabled={busy || createdId !== null}
              className="min-w-0 pb-3"
            >
              <WorkspaceItemPicker
                label="Find a location"
                choiceLabel="Save chat under"
                noneLabel="Workspace top level"
                value={parentId ?? ''}
                loadedItems={tree.items.filter(
                  (item) => item.type !== 'message' && item.type !== 'chat',
                )}
                onChange={setParentId}
              />
            </fieldset>
          </div>
          {recipients.length > 0 ? (
            <div>
              <Button
                type="button"
                variant="subtle"
                className="min-h-(--control-lg) w-full justify-start gap-2 px-1"
                aria-expanded={expanded === 'skills'}
                disabled={busy}
                onClick={() => {
                  setExpanded(expanded === 'skills' ? null : 'skills');
                }}
              >
                <Icon icon={WandSparkles} size="sm" />
                <Text as="span" variant="bodySmall" className="flex-1 text-left font-semibold">
                  Skills
                </Text>
                <Text as="span" variant="bodySmall" tone="muted">
                  {skillIds.length === 0 ? 'None' : `${String(skillIds.length)} selected`}
                </Text>
                <Icon
                  icon={ChevronDown}
                  size="sm"
                  className={expanded === 'skills' ? 'rotate-180' : ''}
                />
              </Button>
              {expanded === 'skills' ? (
                <fieldset
                  aria-label="Skills for this chat"
                  className="flex min-w-0 flex-col gap-2 pb-3"
                  disabled={busy}
                >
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
              ) : null}
            </div>
          ) : null}
        </div>
        <Text as="p" variant="note" tone="muted" className="flex items-start gap-2">
          <Icon icon={LockKeyhole} size="sm" className="mt-0.5 shrink-0" />
          Only you and the people you add can read this chat.
        </Text>
      </div>
    </Dialog>
  );
}
