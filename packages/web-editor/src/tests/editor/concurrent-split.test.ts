import { nixEditingExtensions } from '@nix/editor-schema';
import { Editor } from '@tiptap/core';
import type { Plugin } from '@tiptap/pm/state';
import * as awareness from 'y-protocols/awareness';
import { ySyncPlugin, yUndoPlugin, yUndoPluginKey } from 'y-prosemirror';
import * as Y from 'yjs';
import { afterEach, expect, it } from 'vitest';

import { coordinateSplits } from '../../editor/concurrent-split';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
});

const first = 'The ferry reaches Port East';
const tail = ' just before noon.';

function author() {
  const doc = new Y.Doc();
  const presence = new awareness.Awareness(doc);
  const fragment = doc.getXmlFragment('default');
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [...nixEditingExtensions],
  });
  editor.registerPlugin(ySyncPlugin(fragment) as Plugin);
  editor.registerPlugin(yUndoPlugin() as Plugin);
  const stop = coordinateSplits(editor, fragment, presence);
  cleanups.push(() => {
    stop();
    editor.destroy();
    presence.destroy();
    doc.destroy();
  });
  return { editor, doc, presence };
}

type Author = ReturnType<typeof author>;

async function exchange(authors: Author[], sendPresence = true) {
  const packets = authors.map(({ doc, presence }) => ({
    body: Y.encodeStateAsUpdate(doc),
    status: awareness.encodeAwarenessUpdate(presence, [presence.clientID]),
  }));
  for (const [i, { doc, presence }] of authors.entries()) {
    for (const [j, peer] of packets.entries()) {
      if (i === j) continue;
      // On the wire either the cursor or the corresponding document update can arrive first.
      if (i % 2 === 0 && sendPresence) awareness.applyAwarenessUpdate(presence, peer.status, null);
      Y.applyUpdate(doc, peer.body);
      if (i % 2 === 1 && sendPresence) awareness.applyAwarenessUpdate(presence, peer.status, null);
    }
  }
  await Promise.resolve();
}

async function draft(size: number) {
  const team = Array.from({ length: size }, author);
  team[0]?.editor.commands.setContent('<p>' + first + tail + '</p>');
  await exchange(team);
  for (const { editor } of team) yUndoPluginKey.getState(editor.state)?.undoManager.clear();
  return team;
}

function split({ editor }: Author) {
  editor.commands.setTextSelection(first.length + 1);
  expect(editor.commands.splitBlock()).toBe(true);
}

it('preserves four simultaneous paragraph breaks and only one copy of the original ending', async () => {
  const team = await draft(4);
  team.forEach(split);
  await exchange(team);
  await exchange(team);
  for (const { editor } of team) {
    expect(editor.state.doc.childCount).toBe(5);
    expect(editor.state.doc.textContent).toBe(first + tail);
    expect(editor.state.doc.lastChild?.textContent).toBe(tail);
  }
});

it('undo and redo of an individual split never resurrect the extra ending', async () => {
  const team = await draft(4);
  team.forEach(split);
  await exchange(team);
  await exchange(team);
  for (const { editor } of team) {
    const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
    expect(undo?.undo()).not.toBeNull();
    await exchange(team);
    for (const author of team) {
      expect(author.editor.state.doc.childCount).toBe(4);
      expect(author.editor.state.doc.textContent).toBe(first + tail);
    }
    expect(undo?.redo()).not.toBeNull();
    await exchange(team);
    for (const author of team) {
      expect(author.editor.state.doc.childCount).toBe(5);
      expect(author.editor.state.doc.textContent).toBe(first + tail);
    }
  }
});

it('keeps every typed addition when reconnecting after concurrent splits', async () => {
  const team = await draft(3);
  for (const [i, writer] of team.entries()) {
    split(writer);
    writer.editor.commands.insertContent('Entry ' + String(i));
  }
  await exchange(team, false);
  await exchange(team);
  await exchange(team);
  for (const { editor } of team) {
    expect(editor.state.doc.childCount).toBe(4);
    const text = editor.state.doc.textContent;
    for (let i = 0; i < 3; i++) expect(text.split('Entry ' + String(i))).toHaveLength(2);
    expect(text.split(tail)).toHaveLength(2);
  }
});

it('keeps an intentionally repeated sentence and a manually changed ending', async () => {
  const [left, right] = await draft(2);
  if (!left || !right) throw new Error('Expected two authors');
  split(left);
  split(right);
  right.editor.commands.insertContentAt(first.length + 6, ' changed');
  left.editor.commands.insertContent(tail);
  await exchange([left, right]);
  await exchange([left, right]);
  for (const { editor } of [left, right]) {
    expect(editor.state.doc.textContent).toContain('changed');
    expect(editor.state.doc.textContent.split(tail)).toHaveLength(3);
  }
});

it('does not retract an identical ending retyped in the middle', async () => {
  const team = await draft(2);
  for (const writer of team) {
    split(writer);
    const at = first.length + 6;
    const character = writer.editor.state.doc.textBetween(at, at + 1);
    writer.editor.commands.deleteRange({ from: at, to: at + 1 });
    writer.editor.commands.insertContentAt(at, character);
  }
  await exchange(team);
  await exchange(team);
  for (const { editor } of team) {
    expect(editor.state.doc.textContent).toBe(first + tail + tail);
  }
});

it.each(Array.from({ length: 12 }, (_, i) => i))(
  'converges when presence and edits arrive in separate waves, ordering %i',
  async (seed) => {
    const team = await draft(4);
    team.forEach((writer, i) => {
      split(writer);
      writer.editor.commands.insertContent('(' + String(i) + ')');
    });
    // Stagger the partitions, then replay stale packets after peers have
    // already reconciled with others. Each version of the note must agree.
    let state = seed + 1;
    function shuffle<T>(values: T[]) {
      return values
        .map((value) => {
          state = (state * 16807) % 2147483647;
          return { order: state, value };
        })
        .sort((a, b) => a.order - b.order)
        .map(({ value }) => value);
    }
    const messages = team.flatMap(({ doc, presence }) => {
      const update = Y.encodeStateAsUpdate(doc);
      const status = awareness.encodeAwarenessUpdate(presence, [presence.clientID]);
      return team
        .filter((peer) => peer.doc !== doc)
        .flatMap((peer) => [
          () => {
            Y.applyUpdate(peer.doc, update);
          },
          () => {
            awareness.applyAwarenessUpdate(peer.presence, status, null);
          },
        ]);
    });
    for (const deliver of shuffle(messages)) {
      deliver();
      await Promise.resolve();
    }
    for (const deliver of shuffle(messages)) deliver();
    await exchange(team);
    await exchange(team);
    expect(new Set(team.map(({ editor }) => editor.getHTML())).size).toBe(1);
    for (const { editor } of team) {
      expect(editor.state.doc.childCount).toBe(5);
      const text = editor.state.doc.textContent;
      for (let i = 0; i < team.length; i++)
        expect(text.split('(' + String(i) + ')')).toHaveLength(2);
      expect(text.split(tail)).toHaveLength(2);
    }
  },
);
