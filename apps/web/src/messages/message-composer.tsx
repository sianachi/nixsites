import {
  chatComposerSurface,
  chatInput,
  chatAction,
  revealPastedText,
} from '@nix/web-foundation/layout/chat-surface';
import {
  isNixApiError,
  messages,
  type MessageAddressee,
  type Item,
  type PetProfile,
} from '@nix/api-client';
import { Button, Checkbox, Icon, Text, Textarea, Popover, focusRing } from '@nix/ui';
import { AtSign, ArrowUp, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { DraftLinks, withLinks } from '../chats/shared-item';
import type { DirectDraft, DraftAudience } from '../chats/use-direct-drafts';
import { guardUnsavedWork } from '@nix/web-foundation/lib/pending-work';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { PetModelPicker, useChatModels } from '@nix/web-pets/pets/chat/pet-model-picker';

const REFUSALS: Record<string, string> = {
  'messages.invalid':
    'Someone you addressed cannot read this, or the message is empty or too long.',
  'messages.pets_interactive_only': 'Only the app can address a companion.',
  'messages.thread_agent_limit':
    'Agents and companions have written the last 30 messages here. Write a message yourself first.',
  'messages.token_message_limit': 'This token has posted its 500 messages for today.',
  'messages.invalid_models': 'Choose models for the companions addressed in this message.',
  'messages.discuss_needs_pets': 'Choose 2 to 5 companions for a discussion.',
  'pets.budget_exhausted': "This month's companion budget is used up. Raise it in Settings > AI.",
};

const kindLabel = (entry: MessageAddressee): string =>
  entry.kind === 'person'
    ? entry.name
    : `${entry.name} (${entry.kind === 'pet' ? 'companion' : entry.kind})`;

/** The `@word` the caret is at the end of, when it starts a word: where it starts and what was typed after the @. */
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const query = /(^|\s)@([^\s@]{0,40})$/.exec(text.slice(0, caret))?.[2];
  return query === undefined ? null : { start: caret - query.length - 1, query };
}

/**
 * Writes a message under `parentId`. Typing @ at the caret opens a picker of the item's directory
 * (people who can read it, your own pets and agents), filtered as you type: arrows move, Enter or Tab
 * picks, Escape closes. The @ button types the @ for you, so there is one picker; the picks, not the
 * text, become `to`. Enter sends when no picker is open. The text leaves the box as it is sent and
 * comes back if the message is refused.
 */
export function MessageComposer({
  workspaceId,
  parentId,
  label = 'Message',
  groupName,
  draft,
  focusOnMount = false,
  replyTo = [],
  discussByDefault = false,
  petProfiles = [],
  modelScopeId = parentId,
  onPending,
  onPosted,
}: {
  readonly workspaceId: string;
  readonly parentId: string;
  readonly label?: string;
  /** People in the group are notified by Core. Only the optional pet replies have toggles. */
  readonly groupName?: string | undefined;
  readonly draft?: DirectDraft | undefined;
  readonly focusOnMount?: boolean;
  /** Who a reply goes to unless removed: the chat's other participants. */
  readonly replyTo?: readonly MessageAddressee[];
  /** A group chat: the Discuss option is always shown and on unless unticked for one message. */
  readonly discussByDefault?: boolean;
  readonly petProfiles?: readonly PetProfile[];
  readonly modelScopeId?: string;
  /** The text on its way, to show at once; null when it has arrived or was refused. */
  readonly onPending?: (text: string | null) => void;
  readonly onPosted: (message: Item, addressedPet: boolean) => void;
}): ReactNode {
  const client = useApiClient();
  const [localText, setLocalText] = useState('');
  const text = draft?.value.text ?? localText;
  const links = draft?.value.links ?? [];
  function setText(next: string | ((current: string) => string)): void {
    if (!draft) setLocalText(next);
    else
      draft.update((current) => ({
        ...current,
        text: typeof next === 'string' ? next : next(current.text),
      }));
  }
  // An excluded Pet must stay excluded when switching between the panel and full Chats.
  const [localAudience, setLocalAudience] = useState<DraftAudience>(() => ({
    to: [],
    dropped: new Set(),
    discuss: null,
  }));
  const { to, dropped, discuss: discussChoice } = draft?.value.audience ?? localAudience;
  function changeAudience(update: (current: DraftAudience) => DraftAudience): void {
    if (!draft) setLocalAudience(update);
    else
      draft.update((current) => {
        const next = update(current.audience ?? localAudience);
        return {
          ...current,
          audience: next.to.length || next.dropped.size || next.discuss !== null ? next : null,
        };
      });
  }
  const replying = replyTo.filter((entry) => !dropped.has(entry.id));
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [directory, setDirectory] = useState<readonly MessageAddressee[]>([]);
  const { modelFor, chooseModel } = useChatModels(modelScopeId);
  const [sending, setSending] = useState(false);
  const busy = draft?.value.busy ?? sending;
  const unsent = sending || localText !== '';
  useEffect(() => (unsent ? guardUnsavedWork() : undefined), [unsent]);
  function setBusy(value: boolean): void {
    if (draft) draft.update((current) => ({ ...current, busy: value }));
    else setSending(value);
  }
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // The chat's participants (unless removed), plus anyone picked and still named in the text.
  const named = [
    ...replying,
    ...to.filter(
      (entry) => text.includes(`@${entry.name}`) && !replying.some((item) => item.id === entry.id),
    ),
  ];
  // Pets can discuss only when 2 to 5 are addressed.
  const namedPets = named.filter((entry) => entry.kind === 'pet');
  const petsNamed = namedPets.length;
  const modelPets = petProfiles.filter((pet) => namedPets.some((entry) => entry.id === pet.id));
  const canDiscuss = petsNamed >= 2 && petsNamed <= 5;
  const discuss = discussChoice ?? discussByDefault;

  useEffect(() => {
    if (focusOnMount) input.current?.focus();
  }, [focusOnMount]);

  useEffect(() => {
    if (mention === null) return;
    const search = mention.query.trim();
    const controller = new AbortController();
    void client
      .query(messages.directory(parentId, search || undefined), { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setDirectory(result.addressees);
        setActive(0);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [client, parentId, mention]);

  async function send(): Promise<void> {
    const body = withLinks(text, workspaceId, links);
    if (body === '' || busy) return;
    setBusy(true);
    setError(null);
    setText('');
    onPending?.(body);
    try {
      const petModels = Object.fromEntries(
        modelPets
          .map((pet) => [pet.id, modelFor(pet)] as const)
          .filter(([, model]) => model !== ''),
      );
      const posted = await client.execute(
        messages.post(workspaceId, parentId, {
          text: body,
          to: named.map(({ id, kind }) => ({ id, kind })),
          ...(discuss && canDiscuss ? { discuss: true } : {}),
          ...(Object.keys(petModels).length > 0 ? { petModels } : {}),
        }),
      );
      draft?.update((current) => ({
        ...current,
        links: current.links.filter((entry) => !links.includes(entry)),
      }));
      changeAudience((current) => ({ ...current, to: [], discuss: null }));
      onPending?.(null);
      onPosted(
        posted.message,
        named.some((entry) => entry.kind === 'pet'),
      );
      input.current?.focus();
    } catch (failure) {
      onPending?.(null);
      // Refused: the text goes back in the box, ahead of anything typed meanwhile.
      setText((current) => (current === '' ? text : [text, current].filter(Boolean).join('\n')));
      setError(
        isNixApiError(failure)
          ? (REFUSALS[failure.code] ?? 'The message was not sent.')
          : 'The message was not sent.',
      );
    } finally {
      setBusy(false);
    }
  }

  function pick(entry: MessageAddressee): void {
    changeAudience((current) =>
      current.to.some((item) => item.id === entry.id)
        ? current
        : { ...current, to: [...current.to, entry] },
    );
    if (mention === null) return;
    // Replace the typed @word with the name, keeping the text after the caret.
    const caret = input.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${entry.name} ${text.slice(caret)}`;
    const place = mention.start + entry.name.length + 2;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(place, place);
    });
  }

  /** The @ button: types an @ at the caret (or reopens the one already there), which opens the picker. */
  function startMention(): void {
    const node = input.current;
    const caret = node?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const open = mentionAt(text, caret);
    const insert = open ? '' : before === '' || /\s$/.test(before) ? '@' : ' @';
    const place = caret + insert.length;
    setText(`${before}${insert}${text.slice(caret)}`);
    setMention(open ?? { start: place - 1, query: '' });
    requestAnimationFrame(() => {
      node?.focus();
      node?.setSelectionRange(place, place);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (mention !== null && !event.nativeEvent.isComposing) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMention(null);
        return;
      }
      if (directory.length > 0 && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(event.key)) {
        event.preventDefault();
        if (event.key === 'ArrowDown') setActive((active + 1) % directory.length);
        else if (event.key === 'ArrowUp')
          setActive((active + directory.length - 1) % directory.length);
        else {
          const chosen = directory[active] ?? directory[0];
          if (chosen) pick(chosen);
        }
        return;
      }
    }
    const touch = typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches;
    if (
      event.key === 'Enter' &&
      !event.nativeEvent.isComposing &&
      (event.ctrlKey || event.metaKey || (!touch && !event.shiftKey))
    ) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className={`${chatComposerSurface} flex min-w-0 flex-col gap-1 p-2`}>
      {replyTo.length > 0 || canDiscuss || discussByDefault || modelPets.length > 0 ? (
        <div className="flex min-w-0 items-center gap-2 px-1">
          {replyTo.length > 0 ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
              aria-label={groupName ? 'Ask companions to reply' : 'Replying to'}
            >
              <Text as="span" variant="note" tone="muted">
                {groupName ? 'Ask' : 'To'}
              </Text>
              {replyTo.map((entry) => {
                const removed = dropped.has(entry.id);
                const action = removed ? `Send to ${entry.name}` : `Don't send to ${entry.name}`;
                return (
                  <button
                    type="button"
                    key={entry.id}
                    aria-label={action}
                    title={action}
                    className={`inline-flex min-h-(--control-sm) max-w-40 shrink-0 items-center gap-1 rounded-md px-2 transition-colors hover:bg-accent/20 active:bg-accent/30 any-pointer-coarse:min-h-(--control-lg) ${removed ? 'text-muted line-through' : 'bg-accent/10'} ${focusRing}`}
                    onClick={() => {
                      changeAudience((current) => {
                        const next = new Set(current.dropped);
                        if (next.has(entry.id)) next.delete(entry.id);
                        else next.add(entry.id);
                        return { ...current, dropped: next };
                      });
                    }}
                  >
                    <Text
                      as="span"
                      variant="note"
                      tone={removed ? 'muted' : 'accent'}
                      className="min-w-0 font-semibold"
                      truncate
                    >
                      {entry.name}
                    </Text>
                    {removed ? null : <Icon icon={X} size="sm" />}
                  </button>
                );
              })}
            </div>
          ) : null}
          {canDiscuss || discussByDefault ? (
            <div
              className="shrink-0"
              title="Companions answer, respond to each other and summarise"
            >
              <Checkbox
                label="Discuss"
                checked={canDiscuss && discuss}
                disabled={!canDiscuss}
                aria-describedby="message-discuss-hint"
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  changeAudience((current) => ({ ...current, discuss: checked }));
                }}
              />
            </div>
          ) : null}
          {modelPets.length > 0 ? (
            <Popover
              label="Chat models"
              className="w-96"
              trigger={(trigger) => (
                <Button
                  {...trigger}
                  title="Chat models"
                  aria-label="Chat models"
                  className={chatAction}
                  variant="subtle"
                >
                  <Icon icon={SlidersHorizontal} size="sm" />
                </Button>
              )}
            >
              <div className="grid gap-2">
                <Text as="h3" variant="h5">
                  Chat models
                </Text>
                {modelPets.map((pet) => (
                  <PetModelPicker
                    key={[pet.id, pet.provider].join(':')}
                    pet={pet}
                    label={pet.name + ' model'}
                    value={modelFor(pet)}
                    onChange={(model) => {
                      chooseModel(pet, model);
                    }}
                    disabled={busy}
                  />
                ))}
              </div>
            </Popover>
          ) : null}
        </div>
      ) : null}
      {canDiscuss || discussByDefault ? (
        <Text
          as="span"
          id="message-discuss-hint"
          variant="note"
          tone="muted"
          className={canDiscuss ? 'sr-only' : 'px-2'}
        >
          {canDiscuss
            ? 'Companions answer, then respond to each other and summarise'
            : petsNamed > 5
              ? `A discussion needs 2 to 5 companions. You selected ${String(petsNamed)}.`
              : 'Choose 2 to 5 companions for a discussion.'}
        </Text>
      ) : null}
      {mention !== null ? (
        <ul
          id="message-mentions"
          role="listbox"
          aria-label="Address someone"
          className="m-0 flex max-h-40 list-none flex-col overflow-y-auto rounded-md border border-border p-0"
        >
          {directory.map((entry, index) => (
            <li
              key={`${entry.kind}:${entry.id}`}
              id={`message-mention-${String(index)}`}
              role="option"
              aria-selected={index === active}
              className={`cursor-pointer px-2 py-2 text-sm transition-colors hover:bg-foreground/7 active:bg-foreground/10 ${index === active ? 'bg-foreground/7' : ''}`}
              // Before the textarea blurs, so the pick lands.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(entry);
              }}
            >
              {kindLabel(entry)}
            </li>
          ))}
          {directory.length === 0 ? (
            <li role="presentation">
              <Text variant="note" tone="muted">
                No one found.
              </Text>
            </li>
          ) : null}
        </ul>
      ) : null}
      {draft ? <DraftLinks draft={draft} /> : null}
      <div className="flex min-w-0 items-end gap-2">
        <Button
          variant="subtle"
          className={chatAction}
          aria-label="Address someone"
          title="Address someone"
          aria-expanded={mention !== null}
          onClick={startMention}
        >
          <Icon icon={AtSign} />
        </Button>
        <Textarea
          ref={input}
          aria-label={label}
          placeholder={groupName ? `Message ${groupName}…` : `${label}…`}
          value={text}
          maxLength={16000}
          rows={1}
          autoGrow
          resize="none"
          tone="plain"
          className={chatInput}
          onPaste={(event) => {
            revealPastedText(event.currentTarget);
          }}
          onKeyDown={onKeyDown}
          aria-controls={mention !== null ? 'message-mentions' : undefined}
          aria-activedescendant={
            mention !== null && directory.length > 0
              ? `message-mention-${String(active)}`
              : undefined
          }
          onChange={(event) => {
            setText(event.target.value);
            setMention(mentionAt(event.target.value, event.target.selectionStart));
          }}
          onClick={(event) => {
            setMention(mentionAt(event.currentTarget.value, event.currentTarget.selectionStart));
          }}
          onBlur={() => {
            setMention(null);
          }}
        />

        <Button
          className={chatAction}
          aria-label="Send"
          title="Send"
          disabled={busy || (text.trim() === '' && !links.length)}
          onClick={() => void send()}
        >
          <Icon icon={ArrowUp} />
        </Button>
      </div>
      {error === null ? null : (
        <Text variant="note" role="alert">
          {error}
        </Text>
      )}
    </div>
  );
}
