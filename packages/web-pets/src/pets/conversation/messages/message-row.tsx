import {
  ChatMessageActions,
  useLinkedMessage,
} from '@nix/web-foundation/layout/chat-message-actions';
import { chatBubble } from '@nix/web-foundation/layout/chat-surface';
import { Button, Icon, Menu, Text } from '@nix/ui';
import { ChatByline } from '../../shared/chat-byline';
import { FollowUpChips } from '../../shared/follow-up-chips';
import { type PetProfile, type PetConnection } from '@nix/api-client';
import { FilePlus, MoreHorizontal, Paperclip, Pencil, RefreshCw } from 'lucide-react';
import { memo, use, type ReactElement } from 'react';
import { type ProgramPiece } from '../../../openui/fence';
import { PetMessageText } from '../../pet-message-text';

function PetMessageRowView({
  message,
  petName,
  petId,
  appearance,
  inChats = false,
  workspaceId,
  latest,
  editor,
  onEdit,
  onRegenerate,
  onSave,
  onAttachToJob,
  onAsk,
  applyWithoutAsking,
  earlierPieces,
  followsLockedRead,
  noteScope,
  followUp = false,
}: {
  readonly message: NonNullable<PetConnection['messages']>[number];
  readonly petName: string;
  readonly petId?: string;
  readonly inChats?: boolean;
  readonly appearance?: PetProfile['appearance'] | undefined;
  readonly workspaceId: string;
  readonly latest: boolean;
  /** Replaces the message text while the message is being edited. */
  readonly editor?: ReactElement | undefined;
  /** Quiet icon actions, offered only when the chat is idle: Edit on the last user message,
   * Save as note on a finished reply, Regenerate on the last reply. */
  readonly onEdit?: ((message: { readonly id: string; readonly text: string }) => void) | undefined;
  readonly onRegenerate?: (() => void) | undefined;
  readonly onSave?: ((text: string) => void) | undefined;
  readonly onAttachToJob?: ((text: string) => void) | undefined;
  /** A generated-UI button's request to the pet, which goes to the composer rather than out. */
  readonly onAsk?: ((message: string) => void) | undefined;
  readonly applyWithoutAsking: boolean;
  readonly earlierPieces?: readonly ProgramPiece[] | undefined;
  readonly followsLockedRead: boolean;
  /** Offer next steps under this reply: the latest one, once the chat is idle. */
  readonly followUp?: boolean;
  readonly noteScope?: { readonly rootItemId: string; readonly readOnly: boolean } | undefined;
}): ReactElement {
  const renderActions = use(ChatMessageActions);
  const { ref, highlight } = useLinkedMessage<HTMLDivElement>(message.id);
  if (message.role === 'system')
    return (
      <div data-pet-latest-message={latest ? '' : undefined} className="flex justify-center">
        <Text variant="caption" tone="muted">
          {message.text}
        </Text>
      </div>
    );
  const fromUser = message.role === 'user';
  // A streaming draft (id contains `:draft:`) is never durable text yet, so it is kept out of
  // the viewport's `aria-live="polite"` announcement (a screen reader would otherwise read it
  // out token by token) and shown with a caret instead.
  const isDraft = message.id.includes(':draft:');
  const actions: { label: string; icon: typeof FilePlus; onSelect: () => void }[] = [];
  const shared = inChats && renderActions && petId && !isDraft && message.id !== 'sending-user';
  if (onSave && !shared)
    actions.push({
      label: 'Save as note',
      icon: FilePlus,
      onSelect: () => {
        onSave(message.text);
      },
    });
  if (onAttachToJob)
    actions.push({
      label: 'Attach message to a job',
      icon: Paperclip,
      onSelect: () => {
        onAttachToJob(message.text);
      },
    });
  if (onRegenerate) actions.push({ label: 'Regenerate', icon: RefreshCw, onSelect: onRegenerate });
  if (onEdit)
    actions.push({
      label: 'Edit message',
      icon: Pencil,
      onSelect: () => {
        onEdit(message);
      },
    });
  const menuLabel = fromUser ? 'Your message actions' : `${petName} reply actions`;
  return (
    <div
      ref={ref}
      data-pet-latest-message={latest ? '' : undefined}
      data-pet-from-user={fromUser ? '' : undefined}
      // Nit 16: the whole draft row - its sr-only speaker label included - opts out of the
      // viewport's live region while streaming, not only the text itself; otherwise the label
      // alone would still be announced token turn by token as the row keeps re-rendering.
      aria-live={isDraft ? 'off' : undefined}
      className={`${highlight} group/turn flex min-w-0 shrink-0 flex-col gap-1 ${fromUser ? 'items-end' : 'items-start'}`}
    >
      <Text as="span" variant="note" className="sr-only">
        {fromUser ? 'You said' : `${petName} said`}
      </Text>
      {!fromUser ? <ChatByline name={petName} appearance={appearance} /> : null}
      <div
        className={
          inChats
            ? `flex w-full min-w-0 items-start gap-1 ${fromUser ? 'flex-row-reverse' : ''}`
            : 'contents'
        }
      >
        <div
          className={`${chatBubble(fromUser)} ${fromUser ? 'max-w-[85%]' : inChats ? 'max-w-[90%]' : 'max-w-full'}`}
        >
          {editor ?? (
            <PetMessageText
              text={message.text}
              workspaceId={workspaceId}
              format={fromUser ? 'plain' : 'markdown'}
              streaming={isDraft}
              onAsk={onAsk}
              applyWithoutAsking={applyWithoutAsking}
              earlierPieces={earlierPieces}
              followsLockedRead={followsLockedRead}
              noteScope={noteScope}
              {...(isDraft ? {} : { messageId: message.id })}
            />
          )}
          {isDraft ? (
            <span
              aria-hidden="true"
              className="ml-0.5 inline-block h-4 w-0.5 align-middle bg-foreground motion-safe:animate-pulse"
            />
          ) : null}
        </div>
        {shared && !editor ? (
          renderActions({
            target: { workspaceId, kind: 'pet', conversationId: petId, messageId: message.id },
            text: message.text,
            author: fromUser ? 'You' : petName,
            label: menuLabel,
            additional: actions,
            restricted: followsLockedRead,
          })
        ) : inChats && actions.length > 0 ? (
          <Menu label={menuLabel} items={actions}>
            {(trigger) => (
              <Button
                {...trigger}
                variant="subtle"
                className="w-(--control-md) shrink-0 rounded-full px-0 opacity-0 transition-opacity group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 aria-expanded:opacity-100 any-pointer-coarse:w-(--control-lg) any-pointer-coarse:opacity-100"
                aria-label={menuLabel}
                title={menuLabel}
              >
                <Icon icon={MoreHorizontal} size="sm" />
              </Button>
            )}
          </Menu>
        ) : null}
      </div>
      {!inChats && actions.length > 0 ? (
        <div className="flex items-center">
          {actions.map((action) => (
            <Button
              key={action.label}
              variant="subtle"
              className="w-(--control-md) px-0 any-pointer-coarse:w-(--control-lg)"
              aria-label={action.label}
              title={action.label}
              onClick={action.onSelect}
            >
              <Icon icon={action.icon} size="sm" />
            </Button>
          ))}
        </div>
      ) : null}
      {followUp && onAsk ? <FollowUpChips reply={message.text} onPick={onAsk} /> : null}
    </div>
  );
}

type RowProps = Parameters<typeof PetMessageRowView>[0];

/** The watch delivers new message objects on every update, so rows compare a message by what it
 * says, not by identity; the callbacks and the rest are expected to be stable. */
export const PetMessageRow = memo(PetMessageRowView, (a: RowProps, b: RowProps) => {
  if (a.message.id !== b.message.id || a.message.text !== b.message.text) return false;
  if (a.message.role !== b.message.role) return false;
  return (Object.keys(a) as (keyof RowProps)[]).every(
    (key) => key === 'message' || Object.is(a[key], b[key]),
  );
});
