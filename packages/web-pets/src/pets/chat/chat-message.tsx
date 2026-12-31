import { chatBubble } from '@nix/web-foundation/layout/chat-surface';
import { type ConversationMessage, type PetProfile } from '@nix/api-client';
import { Button, Icon, Text } from '@nix/ui';
import { Copy, FilePlus, Pencil } from 'lucide-react';
import { type ReactNode } from 'react';
import { Link } from 'react-router';
import { type ProgramPiece } from '../../openui/fence';
import { PetMessageText } from '../pet-message-text';
import { ChatByline } from '../shared/chat-byline';
import { FollowUpChips } from '../shared/follow-up-chips';
import { publishNotice } from '@nix/web-foundation/lib/notices';

const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

async function copyText(text: string, what: 'reply' | 'message'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    publishNotice({
      key: 'chat-copy',
      message: `${what === 'reply' ? 'Reply' : 'Message'} copied.`,
    });
  } catch {
    publishNotice({ key: 'chat-copy', message: `Could not copy the ${what}.` });
  }
}

const actionButton = 'w-(--control-md) px-0 any-pointer-coarse:w-(--control-lg)';

/** One saved message, laid out like the live chat: your words in a bubble on the right, the pet's
 * reply full width, a quiet icon to keep a reply as a note. */
export function ChatMessage({
  message,
  authorName,
  appearance,
  latest,
  workspaceId,
  sourceWorkspaceIds,
  earlierPieces,
  onAsk,
  onSave,
  sourceNames,
  saved,
  below,
  onEdit,
  onSuggest,
}: {
  readonly message: ConversationMessage;
  /** The companion that answers here. */
  readonly authorName: string;
  readonly appearance?: PetProfile['appearance'] | undefined;
  readonly latest: boolean;
  readonly workspaceId: string;
  readonly sourceWorkspaceIds: readonly string[];
  readonly earlierPieces: readonly ProgramPiece[] | undefined;
  readonly onAsk: (text: string) => void;
  readonly onSave: () => void;
  /** Names of the workspaces this reply was answered from; empty when the server did not record them. */
  readonly sourceNames: readonly string[];
  /** Where this reply was kept as a note, if it was. */
  readonly saved?: undefined | { readonly href: string; readonly workspaceName: string };
  /** The in-place save form, when it is open for this reply. */
  readonly below?: ReactNode | undefined;
  /** Loads this message into the composer; omitted when the person cannot send. */
  readonly onEdit?: (() => void) | undefined;
  /** Offers next steps under the latest reply; a text one fills the composer and never sends. */
  readonly onSuggest?: ((text: string) => void) | undefined;
}): ReactNode {
  if (message.role === 'system')
    return (
      <div data-pet-latest-message={latest ? '' : undefined} className="flex justify-center">
        <Text variant="caption" tone="muted">
          {message.text}
        </Text>
      </div>
    );
  const fromUser = message.role === 'user';
  const sentAt = Date.parse(message.createdAt);
  const time = Number.isFinite(sentAt) ? (
    <time dateTime={message.createdAt}>
      <Text as="span" variant="caption" tone="muted">
        {messageTime.format(sentAt)}
      </Text>
    </time>
  ) : null;
  return (
    <article
      data-pet-latest-message={latest ? '' : undefined}
      data-pet-from-user={fromUser ? '' : undefined}
      className={`flex min-w-0 shrink-0 flex-col gap-1 ${fromUser ? 'items-end' : 'items-start'}`}
    >
      {fromUser ? (
        <div className="flex items-center gap-2">
          <Text as="span" className="sr-only">
            You
          </Text>
          {time}
        </div>
      ) : (
        <ChatByline name={authorName} appearance={appearance}>
          {time}
        </ChatByline>
      )}
      {sourceNames.length ? (
        <Text variant="caption" tone="muted">
          Answered from {sourceNames.join(', ')}
        </Text>
      ) : null}
      <div className={`${chatBubble(fromUser)} ${fromUser ? 'max-w-[85%]' : 'max-w-full'}`}>
        <PetMessageText
          text={message.text}
          workspaceId={workspaceId}
          sourceWorkspaceIds={sourceWorkspaceIds}
          // Only the pet's own replies draw components: a chat note is shared, and a
          // member's message must never run as UI in another member's session.
          format={fromUser ? 'plain' : 'markdown'}
          // A chat note is a read-only analysis conversation: its components only read.
          readOnly
          // Filled in, never sent: the owner reads a component's request first.
          onAsk={onAsk}
          messageId={message.id}
          earlierPieces={earlierPieces}
        />
      </div>
      {fromUser ? (
        <div className="flex items-center gap-2">
          <Button
            variant="subtle"
            className={actionButton}
            aria-label="Copy message"
            title="Copy message"
            onClick={() => {
              void copyText(message.text, 'message');
            }}
          >
            <Icon icon={Copy} size="sm" />
          </Button>
          {onEdit ? (
            <Button
              variant="subtle"
              className={actionButton}
              aria-label="Edit and resend"
              title="Edit and resend"
              onClick={onEdit}
            >
              <Icon icon={Pencil} size="sm" />
            </Button>
          ) : null}
        </div>
      ) : null}
      {message.role === 'assistant' ? (
        <div className="flex items-center gap-2">
          <Button
            variant="subtle"
            className={actionButton}
            aria-label="Copy reply"
            title="Copy reply"
            onClick={() => {
              void copyText(message.text, 'reply');
            }}
          >
            <Icon icon={Copy} size="sm" />
          </Button>
          <Button
            variant="subtle"
            className={actionButton}
            aria-label="Save insight as note"
            title="Save insight as note"
            onClick={onSave}
          >
            <Icon icon={FilePlus} size="sm" />
          </Button>
          {saved ? (
            <Link to={saved.href} data-enter="">
              <Text as="span" variant="note">
                Saved to {saved.workspaceName}
              </Text>
            </Link>
          ) : null}
        </div>
      ) : null}
      {onSuggest && !fromUser ? <FollowUpChips reply={message.text} onPick={onSuggest} /> : null}
      {below}
    </article>
  );
}
