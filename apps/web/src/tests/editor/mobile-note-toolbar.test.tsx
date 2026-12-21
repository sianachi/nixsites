import { nixEditingExtensions } from '@nix/editor-schema';
import { Editor } from '@tiptap/core';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MobileNoteToolbar } from '@nix/web-editor/editor/mobile-note-toolbar';
import { useMobileToolbarPreference } from '@nix/web-editor/editor/mobile-toolbar-preference';
import { EditorPreferencesSection } from '@nix/web-settings/settings/editor/editor-preferences-section';

beforeEach(() => {
  useMobileToolbarPreference.setState({ visibility: 'always', saved: true, collapsed: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the dock inside the visual viewport after zooming or opening the keyboard', async () => {
  const viewport = new EventTarget();
  Object.assign(viewport, { width: 180, height: 300, offsetLeft: 50, offsetTop: 20 });
  vi.stubGlobal('visualViewport', viewport);
  const bounds = new DOMRect(10, 0, 320, 600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(bounds);
  render(<MobileNoteToolbar formatting={<button>Bold</button>} />);
  const dock = screen.getByRole('group', { name: 'Formatting actions' }).parentElement
    ?.parentElement;
  await waitFor(() => {
    expect(dock?.style.getPropertyValue('--viewport-inset-left')).toBe('40px');
    expect(dock?.style.getPropertyValue('--viewport-inset-right')).toBe('100px');
    expect(dock?.style.getPropertyValue('--keyboard-inset')).toBe('280px');
  });
  Object.assign(viewport, { width: 320, height: 600, offsetLeft: 10, offsetTop: 0 });
  viewport.dispatchEvent(new Event('resize'));
  await waitFor(() => {
    expect(dock?.style.getPropertyValue('--viewport-inset-left')).toBe('0px');
    expect(dock?.style.getPropertyValue('--viewport-inset-right')).toBe('0px');
    expect(dock?.style.getPropertyValue('--keyboard-inset')).toBe('0px');
  });
});
it('only offers keyboard dismissal while the software keyboard covers the note', async () => {
  const viewport = Object.assign(new EventTarget(), {
    height: 800,
    width: 390,
    scale: 1,
    offsetLeft: 0,
    offsetTop: 0,
  });
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('visualViewport', viewport);
  const editor = new Editor({ extensions: [...nixEditingExtensions] });
  document.body.append(editor.view.dom);
  Object.defineProperty(editor.view.dom, 'isContentEditable', { value: true });
  const view = render(<MobileNoteToolbar editor={editor} formatting={<button>Bold</button>} />);
  act(() => {
    editor.view.focus();
  });
  expect(screen.queryByRole('button', { name: 'Dismiss keyboard' })).toBeNull();
  act(() => {
    viewport.height = 430;
    viewport.dispatchEvent(new Event('resize'));
  });
  const dismiss = await screen.findByRole('button', { name: 'Dismiss keyboard' });
  expect(dismiss).toBeVisible();
  await userEvent.click(dismiss);
  await waitFor(() => {
    expect(editor.isFocused).toBe(false);
  });
  act(() => {
    viewport.height = 800;
    viewport.dispatchEvent(new Event('resize'));
  });
  await waitFor(() => expect(dismiss).not.toBeInTheDocument());
  view.unmount();
  editor.destroy();
});

it('keeps a manual collapse on remount and leaves a blank note without a reading time', async () => {
  const editor = new Editor({ extensions: [...nixEditingExtensions] });
  document.body.append(editor.view.dom);
  const dock = <MobileNoteToolbar editor={editor} formatting={<button>Bold</button>} />;
  const view = render(dock);
  expect(screen.getByRole('button', { name: 'Show writing tools' })).toBeVisible();
  act(() => {
    editor.view.focus();
  });
  await userEvent.click(screen.getByRole('button', { name: 'Outline' }));
  expect(screen.getByText('No headings yet.')).toBeVisible();
  expect(screen.queryByText(/min read/)).toBeNull();
  await userEvent.keyboard('{Escape}');
  await userEvent.click(screen.getByRole('button', { name: 'Hide writing tools' }));
  view.unmount();
  const reopened = render(dock);
  act(() => {
    editor.view.focus();
    editor.commands.insertContent('Welcome');
  });
  expect(screen.queryByRole('button', { name: 'Bold' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show writing tools' }));
  expect(screen.getByRole('button', { name: 'Bold' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Outline' }));
  expect(await screen.findByText('1 word · 1 min read')).toBeVisible();
  reopened.unmount();
  editor.destroy();
});

it('opens item actions in a separate sheet', async () => {
  render(
    <MobileNoteToolbar formatting={<button>Bold</button>} actions={<button>Children</button>} />,
  );
  expect(screen.queryByRole('button', { name: 'Children' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Item actions' }));
  expect(screen.getByRole('dialog', { name: 'Item actions' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Children' })).toBeInTheDocument();
});
it('keeps visibility preferences in settings, outside the writing toolbar', async () => {
  render(
    <>
      <EditorPreferencesSection />
      <MobileNoteToolbar formatting={<button>Bold</button>} />
    </>,
  );
  await userEvent.click(screen.getByRole('checkbox', { name: 'Hide mobile tools while writing' }));
  expect(useMobileToolbarPreference.getState().visibility).toBe('while-writing');
});
it('hides on typing, reveals on demand, and releases its subscription', async () => {
  useMobileToolbarPreference.setState({ visibility: 'while-writing' });
  const listeners = new Map<string, () => void>();
  const blur = vi.fn();
  const editor = {
    isFocused: true,
    isDestroyed: true,
    state: { selection: { empty: true }, doc: { descendants: () => undefined } },
    commands: { blur },
    on: (event: string, listener: () => void) => listeners.set(event, listener),
    off: (event: string) => listeners.delete(event),
  } as unknown as Editor;
  const view = render(<MobileNoteToolbar formatting={<button>Bold</button>} editor={editor} />);
  act(() => {
    listeners.get('update')?.();
  });
  expect(screen.queryByRole('button', { name: 'Bold' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Show writing tools' }));
  expect(screen.getByRole('button', { name: 'Bold' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Dismiss keyboard' })).toBeNull();
  expect(blur).not.toHaveBeenCalled();
  view.unmount();
  expect(listeners.size).toBe(0);
});

it('reveals writing tools for selected text and keeps them open after formatting', async () => {
  useMobileToolbarPreference.setState({ visibility: 'while-writing' });
  const editor = new Editor({
    extensions: [...nixEditingExtensions],
    content: '<p>Some words</p>',
  });
  document.body.append(editor.view.dom);
  const view = render(
    <MobileNoteToolbar
      editor={editor}
      formatting={<button onClick={() => editor.chain().focus().toggleBold().run()}>Bold</button>}
    />,
  );
  act(() => {
    editor.view.focus();
    editor.commands.setTextSelection(2);
    editor.commands.insertContent('x');
  });
  expect(screen.queryByRole('button', { name: 'Bold' })).not.toBeInTheDocument();

  act(() => {
    editor.commands.setTextSelection({ from: 1, to: 5 });
  });
  const bold = screen.getByRole('button', { name: 'Bold' });
  expect(fireEvent.mouseDown(bold)).toBe(false);
  await userEvent.click(bold);
  expect(editor.isActive('bold')).toBe(true);
  expect(editor.state.selection.from).toBe(1);
  expect(editor.state.selection.to).toBe(5);
  expect(bold).toBeInTheDocument();
  view.unmount();
  editor.destroy();
});
it('lets the writer hide and reopen tools even with automatic hiding off', async () => {
  const user = userEvent.setup();
  render(<MobileNoteToolbar formatting={<button>Bold</button>} />);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await user.click(screen.getByRole('button', { name: 'Hide writing tools' }));
    expect(screen.queryByRole('button', { name: 'Bold' })).not.toBeInTheDocument();
    const show = screen.getByRole('button', { name: 'Show writing tools' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    await user.click(show);
    expect(screen.getByRole('button', { name: 'Bold' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide writing tools' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  }
});
