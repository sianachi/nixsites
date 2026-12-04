import { useUndo } from '@nix/ui';
import { useEffect, useLayoutEffect, useRef, type FocusEvent } from 'react';

import type { NoteBody } from '@nix/web-editor/editor/note-editor';
import { useInlineAiAvailable } from '@nix/web-editor/editor/inline-ai/use-inline-ai-available';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import type { ShellContext } from '../../shell/shell-context';
import type { TitleAiSource } from './title-ai';
import {
  askTitleOnLeave,
  isUntitled,
  titleMaterial,
  trackOpen,
  worthNaming,
  type TitleChild,
} from './title-suggestions';

/**
 * Asks for a title when somebody leaves an item that is still untitled and has something in it:
 * focus leaving the body, or the page moving to another item. The answer waits under the title, or
 * arrives as a notice when they have gone. See `askTitleOnLeave` for what it never does.
 *
 * `source` is absent for an item that cannot be renamed, which is also when nothing is asked.
 */
export function useTitleOnLeave(args: {
  readonly itemId: string;
  readonly title: string;
  readonly source: TitleAiSource | undefined;
  readonly body: NoteBody | null;
  readonly children: readonly TitleChild[];
  readonly properties: Readonly<Record<string, unknown>> | undefined;
  readonly rename: ShellContext['tree']['rename'];
}): { readonly onBlur: (event: FocusEvent<HTMLElement>) => void } {
  const client = useApiClient();
  const undo = useUndo();
  const available = useInlineAiAvailable();
  const { itemId } = args;

  // Read at the moment of leaving, from the last committed render.
  const latest = useRef({ ...args, client, undo, available });
  useEffect(() => {
    latest.current = { ...args, client, undo, available };
  });

  useEffect(() => trackOpen(itemId), [itemId]);

  function leave(): void {
    const now = latest.current;
    if (!now.available || now.source === undefined || !isUntitled(now.title)) return;
    let text: string | null = null;
    try {
      text = now.body?.text() ?? null;
    } catch {
      // An editor already torn down has nothing to read.
    }
    if (!worthNaming(text, now.children.length)) return;
    askTitleOnLeave({
      client: now.client,
      workspaceId: now.source.workspaceId,
      itemId: now.itemId,
      title: now.title,
      material: titleMaterial(text, now.children, now.properties),
      rename: now.rename,
      undo: now.undo,
    });
  }
  const leaveRef = useRef(leave);
  useEffect(() => {
    leaveRef.current = leave;
  });

  // A layout cleanup runs before the editor beneath is torn down, so the text can still be read.
  useLayoutEffect(
    () => () => {
      leaveRef.current();
    },
    [],
  );

  return {
    onBlur: (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      // Into the title field: they are about to name it themselves. Out of the window: still here.
      if (next instanceof HTMLInputElement || event.target === document.activeElement) return;
      leave();
    },
  };
}
