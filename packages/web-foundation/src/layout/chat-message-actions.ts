import type { ChatAddress } from '@nix/api-client';
import type { MenuAction } from '@nix/ui';
import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';

export interface ChatMessageActionsProps {
  readonly target: ChatAddress;
  readonly position?: number;
  readonly text: string;
  readonly author: string;
  readonly label?: string;
  readonly additional?: readonly MenuAction[];
  readonly restricted?: boolean;
  readonly beforeBubble?: boolean;
}

/** The signed-in chat surface supplies the same message menu to companion and human turns. */
export const ChatMessageActions = createContext<
  ((props: ChatMessageActionsProps) => ReactNode) | null
>(null);
export const LinkedMessage = createContext<string | null>(null);

/** Jump once, after the conversation's normal scroll to the bottom. New messages never steal the scroll. */
export function useLinkedMessage<T extends HTMLElement>(
  messageId: string,
): { readonly ref: React.RefObject<T | null>; readonly highlight: string } {
  const linked = use(LinkedMessage) === messageId;
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (!linked) return;
    const frame = requestAnimationFrame(() => {
      ref.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [linked, messageId]);
  return {
    ref,
    highlight: linked
      ? 'rounded-lg bg-accent/10 ring-2 ring-accent/50 ring-offset-2 ring-offset-background'
      : '',
  };
}

/** Wait for the linked turn's scroll before acknowledging newer replies. A scroll event
 * alone is insufficient when the message and the end both fit in the viewport. */
export function useChatReadingPosition(
  logRef: RefObject<HTMLElement | null>,
  ready: boolean,
): {
  readonly following: RefObject<boolean>;
  readonly atLatest: boolean;
  readonly showJump: boolean;
  readonly onScroll: () => void;
  readonly showLatest: () => void;
} {
  const link = use(LinkedMessage);
  const following = useRef(true);
  const [position, setPosition] = useState<{ link: string | null; latest: boolean }>({
    link: null,
    latest: true,
  });
  const locating = link !== null && (!ready || position.link !== link);

  useLayoutEffect(() => {
    if (!ready) return;
    // Child layout effects schedule the jump first. Read the resulting position in the same frame.
    const frame = requestAnimationFrame(() => {
      const node = logRef.current;
      if (!node) return;
      following.current = isAtEnd(node);
      setPosition({ link, latest: following.current });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [logRef, link, ready]);

  function onScroll(): void {
    if (locating || !logRef.current) return;
    const latest = isAtEnd(logRef.current);
    following.current = latest;
    if (latest !== position.latest) setPosition({ link, latest });
  }

  function showLatest(): void {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
    following.current = true;
    setPosition({ link, latest: true });
  }

  return {
    following,
    atLatest: !locating && position.latest,
    showJump: !locating && !position.latest,
    onScroll,
    showLatest,
  };
}

function isAtEnd(node: HTMLElement): boolean {
  return node.scrollHeight - node.scrollTop - node.clientHeight < 32;
}
