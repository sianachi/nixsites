import { Button, Dialog, Icon, Text, focusRing } from '@nix/ui';
import { shortcutFor } from '@nix/web-foundation/keyboard/shortcut-registry';
import { formatShortcut } from '@nix/web-foundation/lib/shortcuts';
import { Maximize2, MessagesSquare, X } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { StudioContext } from '../shell/shell-context';
import { HoldPanelLayout, useWorkspaceChat, type PanelController } from './use-workspace-chat';

const PanelChats = lazy(async () => ({ default: (await import('../pages/chats-page')).Chats }));
const shortcut = shortcutFor('chat-panel')
  .keys.map((key) => formatShortcut(key))
  .join(' ');

export function ChatPanelButton(): ReactNode {
  const panel = useWorkspaceChat();
  if (!panel) return null;
  const label = panel.open ? 'Close chat panel' : 'Open chat panel';
  return (
    <button
      type="button"
      title={`${label} (${shortcut})`}
      aria-label={label}
      aria-expanded={panel.open}
      aria-controls={panel.open ? 'workspace-chats' : undefined}
      className={`flex size-(--control-lg) shrink-0 items-center justify-center rounded-md transition-colors hover:bg-foreground/7 active:bg-accent/20 sm:size-(--control-md) any-pointer-coarse:size-(--control-lg) ${panel.open ? 'bg-view-selected text-accent-text' : 'text-muted'} ${focusRing}`}
      onClick={panel.toggle}
    >
      <Icon icon={MessagesSquare} />
    </button>
  );
}

export function WorkspaceChatPanel({
  workspaceId,
  tree,
  narrow: viewportNarrow,
  statusHost,
  panel,
}: {
  readonly workspaceId: string;
  readonly tree: StudioContext['tree'];
  readonly narrow: boolean;
  readonly statusHost: (host: HTMLDivElement | null) => void;
  readonly panel: PanelController;
}): ReactElement {
  const [heldLayout, setHeldLayout] = useState<boolean | null>(null);
  const narrow = heldLayout ?? viewportNarrow;
  const holdLayout = useCallback(() => {
    setHeldLayout(narrow);
    return () => {
      setHeldLayout(null);
    };
  }, [narrow]);
  const aside = useRef<HTMLElement>(null);
  const close = panel.close;
  useEffect(() => {
    if (narrow) return;
    const previous = document.activeElement;
    const surface = aside.current;
    surface?.focus({ preventScroll: true });
    function escape(event: KeyboardEvent): void {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector('dialog[open], [aria-modal="true"], [role="menu"]')
      )
        return;
      if (event.target instanceof Node && surface?.contains(event.target)) {
        event.preventDefault();
        close();
      }
    }
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('keydown', escape);
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (document.activeElement === document.body || surface?.contains(document.activeElement))
      ) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [narrow, close]);

  const expand = panel.sharing ? null : (
    <Button
      variant="icon"
      title="Open full Chats"
      aria-label="Open full Chats"
      onClick={panel.expand}
    >
      <Icon icon={Maximize2} size="sm" />
    </Button>
  );
  const title = panel.sharing ? 'Send to chat' : 'Chats';
  const content = (
    <div id="workspace-chats" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <Suspense
        fallback={
          <Text role="status" className="p-4" tone="muted">
            Loading chats…
          </Text>
        }
      >
        <HoldPanelLayout value={holdLayout}>
          <PanelChats workspaceId={workspaceId} panel={panel} tree={tree} />
        </HoldPanelLayout>
      </Suspense>
    </div>
  );
  if (narrow) {
    return (
      <Dialog
        open
        title={title}
        titleIcon={MessagesSquare}
        titleActions={expand}
        presentation="studio"
        closeLabel="Close chats"
        onClose={close}
        // design-token-exempt: the native dialog's measured visual viewport keeps the composer above the keyboard.
        className="m-0 h-[var(--sheet-viewport-height,100dvh)] max-h-dvh w-screen max-w-full rounded-none sm:h-[var(--sheet-viewport-height,100dvh)] sm:w-screen"
      >
        {/* The shell is inert behind this modal. Keep Open and Undo reachable above the thread. */}
        <div ref={statusHost} className="flex shrink-0 justify-center px-2" />
        {content}
      </Dialog>
    );
  }
  return (
    <aside
      aria-label="Chat panel"
      ref={aside}
      tabIndex={-1}
      className="relative flex w-[clamp(22rem,32vw,28rem)] min-h-0 shrink-0 flex-col border-l border-divider bg-surface outline-none"
    >
      <header className="flex min-h-14 items-center gap-2 border-b border-divider py-2 pl-4 pr-2">
        <Icon icon={MessagesSquare} className="text-accent-text" />
        <Text as="h2" variant="h4" className="flex-1">
          {title}
        </Text>
        {expand}
        <Button variant="icon" title="Close chats" aria-label="Close chats" onClick={close}>
          <Icon icon={X} size="sm" />
        </Button>
      </header>
      {content}
    </aside>
  );
}
