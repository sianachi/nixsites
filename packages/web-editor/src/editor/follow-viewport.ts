import type { Editor } from '@tiptap/core';
import { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import { decode, encodeRange } from './comment-anchors';

export interface Follow {
  readonly peer: number | null;
  readonly select: (id: number | null) => void;
}

export function useFollow(awareness: Awareness): Follow {
  const [peer, select] = useState<number | null>(null);
  useEffect(() => {
    if (peer === null) return;
    const check = () => {
      if (!awareness.getStates().has(peer)) select(null);
    };
    const stop = (event: KeyboardEvent) => {
      if (event.key === 'Escape') select(null);
    };
    check();
    awareness.on('change', check);
    document.addEventListener('keydown', stop);
    return () => {
      awareness.off('change', check);
      document.removeEventListener('keydown', stop);
    };
  }, [awareness, peer]);
  return { peer, select };
}

interface Viewport {
  kind: 'note' | 'sheet' | 'canvas';
  x: number;
  y: number;
  anchor?: string;
  cell?: string;
}

export function peerViewport(awareness: Awareness, id: number): Viewport | null {
  const data: unknown = awareness.getStates().get(id)?.viewport;
  if (!data || typeof data !== 'object') return null;
  const { kind, x, y, anchor, cell } = data as Partial<Viewport>;
  if (kind !== 'note' && kind !== 'sheet' && kind !== 'canvas') return null;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > 100000000 ||
    Math.abs(y) > 100000000
  )
    return null;
  return {
    kind,
    x,
    y,
    ...(typeof anchor === 'string' && anchor.length <= 512 ? { anchor } : {}),
    ...(typeof cell === 'string' && /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cell) ? { cell } : {}),
  };
}

// A follower doesn't rebroadcast the position. Otherwise two people following one another
// can keep scrolling each other indefinitely. Coalesce incoming changes to one per frame.
export function watchPeer(
  awareness: Awareness,
  peer: number,
  move: (view: Viewport) => void,
): () => void {
  let frame: number | undefined;
  let previous = '';
  const schedule = () => {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const view = peerViewport(awareness, peer);
      if (!view || document.hidden) return;
      const key = JSON.stringify(view);
      if (previous === key) return;
      previous = key;
      move(view);
    });
  };
  schedule();
  awareness.on('change', schedule);
  document.addEventListener('visibilitychange', schedule);
  return () => {
    document.removeEventListener('visibilitychange', schedule);
    awareness.off('change', schedule);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

// Never carry the contents of a cell or a note in presence. A relative position follows
// concurrent edits across devices with different line wrapping. Ratios cover empty space.
export function shareScroller(
  awareness: Awareness,
  follow: Follow,
  pane: HTMLElement,
  editor?: Editor,
  cell?: () => string,
): () => void {
  if (follow.peer !== null) {
    if (awareness.getLocalState()?.viewport) awareness.setLocalStateField('viewport', null);
    const stop = () => {
      follow.select(null);
    };
    const cancel = watchPeer(awareness, follow.peer, (view) => {
      if (view.kind !== (editor ? 'note' : 'sheet')) return;
      if (editor && !editor.isDestroyed && view.anchor) {
        const position = decode(editor.state, view.anchor);
        if (position !== null) {
          const point = editor.view.coordsAtPos(position);
          pane.scrollTop += point.top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
          return;
        }
      }
      pane.scrollTop = Math.max(0, Math.min(1, view.y)) * (pane.scrollHeight - pane.clientHeight);
      pane.scrollLeft = Math.max(0, Math.min(1, view.x)) * (pane.scrollWidth - pane.clientWidth);
    });
    pane.addEventListener('wheel', stop, { passive: true });
    pane.addEventListener('pointerdown', stop);
    pane.addEventListener('keydown', stop);
    return () => {
      cancel();
      pane.removeEventListener('wheel', stop);
      pane.removeEventListener('pointerdown', stop);
      pane.removeEventListener('keydown', stop);
    };
  }
  let timer: number | undefined;
  const publish = () => {
    timer = undefined;
    if (
      document.hidden ||
      awareness.getStates().size < 2 ||
      !awareness.getLocalState() ||
      editor?.isDestroyed
    )
      return;
    const rect = pane.getBoundingClientRect();
    const point = editor?.view.posAtCoords({
      left: rect.left + pane.clientWidth / 2,
      top: rect.top + pane.clientHeight / 3,
    });
    const anchor =
      point && editor ? encodeRange(editor.state, point.pos, point.pos)?.start : undefined;
    const view = {
      kind: editor ? 'note' : 'sheet',
      x: pane.scrollLeft / Math.max(1, pane.scrollWidth - pane.clientWidth),
      y: pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight),
      anchor,
      cell: cell?.(),
    };
    awareness.setLocalStateField('viewport', view);
  };
  const schedule = () => {
    timer ??= window.setTimeout(publish, 100);
  };
  const joined = ({ added }: { added: number[] }) => {
    if (added.length) schedule();
  };
  pane.addEventListener('scroll', schedule, { passive: true });
  awareness.on('change', joined);
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return () => {
    window.clearTimeout(timer);
    pane.removeEventListener('scroll', schedule);
    awareness.off('change', joined);
    document.removeEventListener('visibilitychange', schedule);
  };
}

export function useNoteFollow(awareness: Awareness, editor: Editor): Follow {
  const { peer, select } = useFollow(awareness);
  useEffect(() => {
    let detach: (() => void) | undefined;
    const attach = () => {
      detach?.();
      if (editor.isDestroyed) return;
      const pane = editor.view.dom.closest<HTMLElement>('[data-pane-viewport]');
      detach = pane ? shareScroller(awareness, { peer, select }, pane, editor) : undefined;
    };
    // Tiptap can finish mounting the view after the component's first effect.
    editor.on('mount', attach);
    editor.on('create', attach);
    if (editor.isInitialized) attach();
    return () => {
      editor.off('mount', attach);
      editor.off('create', attach);
      detach?.();
    };
  }, [awareness, editor, peer, select]);
  return { peer, select };
}
