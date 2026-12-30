import type { Editor } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { ySyncPluginKey, yUndoPluginKey } from 'y-prosemirror';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

// A paragraph break moves the suffix by deleting it and inserting a fresh copy. The
// deletion merges, but simultaneous insertions each survive. Cooperating authors can
// retire their own extra copy and keep the breaks (and text typed after each break).
const SPLIT_ORIGIN = Symbol('concurrent paragraph split');

interface Cut {
  edge: Y.ID;
  boundary: string;
  index: number;
  suffix: string;
  source: Y.XmlElement;
  next: Y.XmlElement | Y.XmlText | null;
}

interface Copy extends Cut {
  history: Y.UndoManager['undoStack'][number];
  block: Y.XmlElement;
  clock: number;
}

function textOf(block: unknown): Y.XmlText | null {
  if (!(block instanceof Y.XmlElement) || block.nodeName !== 'paragraph' || block.length !== 1)
    return null;
  const text = block.get(0);
  return text instanceof Y.XmlText ? text : null;
}

function matches(text: Y.XmlText | null, value: string): text is Y.XmlText {
  return text?.toString() === value;
}

function captureCut(tr: Transaction, fragment: Y.XmlFragment): Cut | null {
  const [step] = tr.steps;
  if (
    tr.steps.length !== 1 ||
    !(step instanceof ReplaceStep) ||
    tr.getMeta(ySyncPluginKey) !== undefined ||
    step.from !== step.to ||
    step.slice.openStart !== 1 ||
    step.slice.openEnd !== 1 ||
    step.slice.size !== 2
  )
    return null;
  const pos = tr.before.resolve(step.from);
  const original = pos.parent;
  const offset = pos.parentOffset;
  if (
    pos.depth !== 1 ||
    original.type.name !== 'paragraph' ||
    original.childCount !== 1 ||
    !original.firstChild?.isText ||
    original.firstChild.marks.length ||
    offset === 0 ||
    offset === original.content.size
  )
    return null;
  const index = pos.index(0);
  const source = fragment.get(index);
  const text = textOf(source);
  if (!(source instanceof Y.XmlElement) || !matches(text, original.textContent)) return null;
  const edge = Y.createRelativePositionFromTypeIndex(text, offset).item;
  if (!edge) return null;
  return {
    edge,
    boundary: String(edge.client) + '/' + String(edge.clock),
    index,
    source,
    next: source.nextSibling,
    suffix: original.textContent.slice(offset),
  };
}

// Compare the identities of the inserted characters, not just paragraph text. Prefixes
// typed after Enter stay in place. Formatting, replacement and ambiguous copies opt out.
function unchanged(text: Y.XmlText, suffix: string, client: number, clock: number): boolean {
  const offset = text.length - suffix.length;
  const content: unknown = text.toString();
  if (offset < 0 || typeof content !== 'string' || !content.endsWith(suffix)) return false;
  const first = Y.createRelativePositionFromTypeIndex(text, offset).item;
  if (!text.doc || first?.client !== client || first.clock !== clock) return false;
  // Require one continuous Yjs insertion. A retyped middle can match the same
  // string and both endpoints while belonging to a different author.
  const run = Y.getItem(text.doc.store, first);
  return run.id.clock + run.length >= clock + suffix.length;
}

export function coordinateSplits(
  editor: Editor,
  fragment: Y.XmlFragment,
  presence: Awareness,
): () => void {
  let cut: Cut | null = null;
  let own: Copy | null = null;
  let scheduled = false;
  const capture = ({ transaction }: { transaction: Transaction }) => {
    cut = editor.isEditable ? captureCut(transaction, fragment) : null;
    if (cut) yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
  };
  const announce = () => {
    const split = cut;
    cut = null;
    if (!split || !presence.getLocalState() || fragment.get(split.index) !== split.source) return;
    const block = split.source.nextSibling;
    const text = textOf(block);
    if (!(block instanceof Y.XmlElement) || block === split.next || !matches(text, split.suffix))
      return;
    const start = Y.createRelativePositionFromTypeIndex(text, 0).item;
    if (start?.client !== presence.clientID) return;
    // Isolate Enter from surrounding typing. Only a history entry which moved this
    // exact suffix, with no other deletions, can participate in reconciliation.
    const manager = yUndoPluginKey.getState(editor.state)?.undoManager;
    const history = manager?.undoStack.at(-1);
    if (
      !manager ||
      !history ||
      !Y.isDeleted(history.insertions, start) ||
      !Y.isDeleted(history.deletions, split.edge)
    )
      return;
    manager.stopCapturing();
    let deleted = 0;
    for (const ranges of history.deletions.clients.values()) {
      for (const range of ranges) deleted += range.len;
    }
    if (deleted !== split.suffix.length) return;
    own = { ...split, block, clock: start.clock, history };
    // Only identifiers, never the paragraph text. A peer hint alone cannot name a
    // deletion range. Retraction is limited to our own still-intact insertion.
    presence.setLocalStateField('split', { boundary: split.boundary, clock: start.clock });
  };
  const reconcile = () => {
    scheduled = false;
    const copy = own;
    if (!copy || editor.isDestroyed || !editor.isEditable || !presence.getLocalState()) return;
    if (copy.block.nextSibling === copy.next) return;
    const text = textOf(copy.block);
    if (!text || !unchanged(text, copy.suffix, presence.clientID, copy.clock)) {
      own = null;
      return;
    }
    // Yjs gives every participant the same sibling order. The rightmost copy wins,
    // independently of the order in which presence and edits arrive.
    let block = copy.block.nextSibling;
    let remaining = presence.getStates().size;
    while (block && block !== copy.next && remaining-- > 0) {
      const peer = textOf(block);
      if (!peer || peer.length < copy.suffix.length) {
        block = block.nextSibling;
        continue;
      }
      const id = Y.createRelativePositionFromTypeIndex(peer, peer.length - copy.suffix.length).item;
      const hint: unknown = id && presence.getStates().get(id.client)?.split;
      if (
        id &&
        id.client !== presence.clientID &&
        hint &&
        typeof hint === 'object' &&
        'boundary' in hint &&
        hint.boundary === copy.boundary &&
        'clock' in hint &&
        hint.clock === id.clock &&
        unchanged(peer, copy.suffix, id.client, id.clock)
      ) {
        own = null;
        // Our break remains undoable. The surviving author owns restoration of
        // the original suffix, otherwise every undo inserts it into the first block.
        copy.history.deletions = Y.createDeleteSet();
        fragment.doc?.transact(() => {
          text.delete(text.length - copy.suffix.length, copy.suffix.length);
        }, SPLIT_ORIGIN);
        return;
      }
      block = block.nextSibling;
    }
  };
  const schedule = () => {
    if (!own || scheduled) return;
    scheduled = true;
    queueMicrotask(reconcile);
  };
  editor.on('beforeTransaction', capture);
  editor.on('transaction', announce);
  presence.on('change', schedule);
  fragment.observeDeep(schedule);
  return () => {
    own = null;
    editor.off('beforeTransaction', capture);
    editor.off('transaction', announce);
    presence.off('change', schedule);
    fragment.unobserveDeep(schedule);
  };
}
