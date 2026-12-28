import { useEffectEvent, useLayoutEffect, type RefObject } from 'react';

/** The same visual hierarchy for a person, a group and a pet, on either ground. */
export const chatCanvas = 'bg-view-row';

export const chatHeader =
  'flex min-h-19 shrink-0 items-center gap-3 border-b border-divider bg-surface-raised px-4 py-2';

export const chatComposerSurface =
  'rounded-lg border border-divider bg-surface-raised transition-colors has-[textarea:focus]:border-accent has-[textarea:focus]:ring-1 has-[textarea:focus]:ring-accent';

export const chatInput =
  'min-h-(--control-md) min-w-0 flex-1 max-h-36 px-1 py-1.5 focus:border-transparent focus:outline-none focus-visible:border-transparent focus-visible:outline-none any-pointer-coarse:min-h-(--control-lg)';

export const chatAction =
  'w-(--control-md) shrink-0 rounded-full px-0 any-pointer-coarse:w-(--control-lg)';

export const chatGutter = 'px-3 @sm:px-5 @2xl:px-8';

export function chatBubble(outgoing: boolean): string {
  const surface = outgoing ? 'rounded-br-sm bg-accent/60' : 'rounded-bl-sm bg-surface-raised';
  return `min-w-0 wrap-anywhere rounded-lg px-4 py-2.5 ${surface}`;
}

/** Let the browser insert pasted text and grow the field before revealing the caret.
 * Leave the viewport alone when editing in the middle of a draft. */
export function revealPastedText(field: HTMLTextAreaElement): void {
  requestAnimationFrame(() => {
    if (field.isConnected && field.selectionStart === field.value.length) {
      field.scrollTop = field.scrollHeight;
    }
  });
}

/** Keep the latest reply above a growing draft or keyboard. Leave scrollback alone. */
export function useFollowChatResize(
  log: RefObject<HTMLElement | null>,
  following: RefObject<boolean>,
  enabled = true,
  showLatest?: () => void,
): void {
  const resize = useEffectEvent((node: HTMLElement) => {
    if (!following.current) return;
    if (showLatest) showLatest();
    else node.scrollTop = node.scrollHeight;
  });
  useLayoutEffect(() => {
    const node = log.current;
    if (!enabled || !node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      resize(node);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [log, enabled]);
}
