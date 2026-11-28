import { nixEditingExtensions } from '@nix/editor-schema';
import { Editor } from '@tiptap/core';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { hasSuggestions, setSuggesting, Suggesting } from '../../editor/suggesting';
import { SuggestingControl } from '../../editor/toolbar';

let editor: Editor | null = null;

function makeEditor(): Editor {
  const element = document.createElement('div');
  document.body.append(element);
  editor = new Editor({
    element,
    extensions: [...nixEditingExtensions, Suggesting],
    content: '<p>Hello world</p>',
  });
  setSuggesting(editor, { enabled: true, authorId: 'me' });
  return editor;
}

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

it('offers the Suggesting switch while suggesting is allowed', () => {
  render(
    <SuggestingControl
      editor={makeEditor()}
      suggesting={false}
      pending={false}
      onToggle={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Suggesting' })).toBeVisible();
});

it('drops the switch when suggesting is off but keeps Accept all and Reject all for suggestions already there', async () => {
  const target = makeEditor();
  target.view.dispatch(target.state.tr.insertText('new ', 1));
  expect(hasSuggestions(target.state.doc)).toBe(true);
  render(
    <SuggestingControl
      editor={target}
      suggesting={false}
      canToggle={false}
      pending
      onToggle={vi.fn()}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Suggesting' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Reject all' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Accept all' }));
  expect(hasSuggestions(target.state.doc)).toBe(false);
});

it('decides the suggestion under the selection from its own buttons', async () => {
  const target = makeEditor();
  target.view.dispatch(target.state.tr.insertText('new ', 1));
  render(<SuggestingControl editor={target} suggesting pending onToggle={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  act(() => {
    target.commands.setTextSelection({ from: 1, to: 5 });
  });
  await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
  expect(target.state.doc.textContent).toBe('Hello world');
  expect(hasSuggestions(target.state.doc)).toBe(false);
});
