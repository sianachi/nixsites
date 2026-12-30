import { Button, Icon, Menu, Text, useUndo, type MenuEntry } from '@nix/ui';
import {
  ChatMessageActions,
  type ChatMessageActionsProps,
} from '@nix/web-foundation/layout/chat-message-actions';
import {
  Bell,
  Bookmark,
  BookmarkCheck,
  FileText,
  Link2,
  MoreHorizontal,
  SquareCheck,
} from 'lucide-react';
import {
  createContext,
  lazy,
  Suspense,
  use,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { messageHref, messageKey, reminderTime } from './message-target';
import { MessageReminderDialog } from './message-reminder-dialog';
import { useMessageSaves, type MessageSaves } from './use-message-saves';

const MessageWorkDialog = lazy(async () => ({
  default: (await import('./message-work-dialog')).MessageWorkDialog,
}));

const Saves = createContext<MessageSaves | null>(null);

export function ChatProductivity({ children }: { readonly children: ReactNode }): ReactElement {
  const parent = use(Saves);
  return parent ? <>{children}</> : <MessageSaveProvider>{children}</MessageSaveProvider>;
}

function renderMessageActions(props: ChatMessageActionsProps): ReactElement {
  return <MessageActions {...props} />;
}

function MessageSaveProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const saves = useMessageSaves();
  return (
    <Saves value={saves}>
      <ChatMessageActions value={renderMessageActions}>{children}</ChatMessageActions>
    </Saves>
  );
}

export function useChatSaves(): MessageSaves {
  const saves = use(Saves);
  if (!saves) throw new Error('Message actions require a chat surface.');
  return saves;
}

export function MessageActions(props: ChatMessageActionsProps): ReactElement | null {
  const saves = use(Saves);
  const undo = useUndo();
  const [dialog, setDialog] = useState<'task' | 'note' | 'reminder' | null>(null);
  if (!saves) return null;
  const { target, text, author, additional = [], restricted, beforeBubble } = props;
  const key = messageKey(target);
  const saved = saves.byMessage.get(key);
  const kept = !!saved?.bookmarkedAt;
  const reminder = saved?.remindAt;
  const busy = saves.busy.has(key);
  const label = props.label ?? `Message actions for ${author}`;
  const hint = [label, kept && 'Bookmarked', reminder && `Reminder · ${reminderTime(reminder)}`]
    .filter(Boolean)
    .join(' · ');
  const close = () => {
    setDialog(null);
  };
  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(
        new URL(messageHref(target, props.position), window.location.origin).href,
      );
      undo.notify('Link copied. Chat access is unchanged.');
    } catch {
      undo.notify('Could not copy the message link. Check clipboard access.');
    }
  }
  const actions: MenuEntry[] = [...additional];
  if (actions.length) actions.push({ kind: 'separator' });
  if (!restricted)
    actions.push(
      {
        label: 'Create task',
        icon: SquareCheck,
        onSelect: () => {
          setDialog('task');
        },
      },
      {
        label: 'Create note',
        icon: FileText,
        onSelect: () => {
          setDialog('note');
        },
      },
    );
  if (saves.status === 'error') {
    actions.push({ label: 'Retry loading saved messages', icon: Bookmark, onSelect: saves.reload });
  } else {
    actions.push(
      {
        label: reminder ? 'Edit reminder' : 'Remind me',
        icon: Bell,
        disabled: busy || saves.status !== 'ready',
        onSelect: () => {
          setDialog('reminder');
        },
      },
      {
        label: kept ? 'Remove bookmark' : 'Bookmark message',
        icon: kept ? BookmarkCheck : Bookmark,
        disabled: busy || saves.status !== 'ready',
        onSelect: () => {
          void saves.change(target, { action: kept ? 'unbookmark' : 'bookmark' });
        },
      },
    );
  }
  if (!restricted)
    actions.push(
      { kind: 'separator' },
      { label: 'Copy message link', icon: Link2, onSelect: () => void copyLink() },
    );
  return (
    <>
      <Menu label={label} items={actions}>
        {(trigger) => (
          <Button
            {...trigger}
            variant="subtle"
            aria-label={label}
            title={hint}
            className={`w-(--control-md) shrink-0 rounded-full px-0 transition-opacity group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 aria-expanded:opacity-100 any-pointer-coarse:w-(--control-lg) any-pointer-coarse:opacity-100 ${beforeBubble ? 'order-first' : ''} ${kept || reminder ? 'bg-accent/10 text-accent-text' : 'text-muted sm:opacity-0'}`}
          >
            <Icon icon={kept ? BookmarkCheck : reminder ? Bell : MoreHorizontal} size="sm" />
            {kept && reminder ? <span className="size-1.5 rounded-full bg-accent" /> : null}
          </Button>
        )}
      </Menu>
      {dialog === 'reminder' ? (
        <MessageReminderDialog
          target={target}
          preview={restricted ? 'Companion message' : text}
          saves={saves}
          close={close}
        />
      ) : null}
      {!restricted && (dialog === 'task' || dialog === 'note') ? (
        <Suspense
          fallback={
            <Text role="status" className="sr-only">
              Opening editor…
            </Text>
          }
        >
          <MessageWorkDialog kind={dialog} message={props} close={close} />
        </Suspense>
      ) : null}
    </>
  );
}
