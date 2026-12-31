import type { NixClient } from '@nix/api-client';
import { nixSchema } from '@nix/editor-schema';
import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { prosemirrorJSONToYXmlFragment } from 'y-prosemirror';
import * as Y from 'yjs';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { snapshotMarkdown } from './markdown-mode';
import { MarkdownModePanel } from './markdown-mode-panel';

export default { title: 'Nix/Editor/Markdown mode', parameters: { layout: 'padded' } };

const noop = (): void => undefined;

const hit = (id: string, title: string) => ({
  id,
  workspaceId: 'w1',
  type: 'note',
  title,
  parentId: null,
  updatedAt: '2026-01-01T00:00:00Z',
});

/** A client whose item search answers from a fixed list, so the picker has something to show. */
const client = {
  query: () =>
    Promise.resolve({
      query: 'plan',
      results: [hit('a1', 'Alpha plan'), hit('b2', 'Budget plan')],
      limit: 25,
      truncated: false,
    }),
} as unknown as NixClient;

function Panel(): ReactElement {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment('default');
  prosemirrorJSONToYXmlFragment(
    nixSchema,
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] },
    fragment,
  );
  return (
    <ApiClientOverrideProvider client={client}>
      <div className="flex h-96 flex-col">
        <MarkdownModePanel
          doc={doc}
          fragment={fragment}
          snapshot={snapshotMarkdown(fragment)}
          onClose={noop}
        />
      </div>
    </ApiClientOverrideProvider>
  );
}

export const Editing = { render: (): ReactElement => <Panel /> };

export const IndentSelection = {
  ...Editing,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const box = within(canvasElement).getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Note as Markdown',
    });
    const layer = canvasElement.querySelector('pre');
    if (!layer) throw new Error('Missing the displayed Markdown.');
    const input = getComputedStyle(box);
    const output = getComputedStyle(layer);
    if (input.fontSize !== output.fontSize || input.lineHeight !== output.lineHeight) {
      throw new Error('The caret and selection must align with the displayed Markdown.');
    }
    await userEvent.clear(box);
    await userEvent.type(box, 'First line{Enter}Second line');
    box.select();
    await userEvent.keyboard('{Tab}');
    if (box.value !== '  First line\n  Second line') {
      throw new Error('Indent must preserve both lines.');
    }
  },
};

/** `[[plan` typed: the note-link list opens under the textarea, ready for the arrow keys. */
export const LinkPicker = {
  render: (): ReactElement => <Panel />,
  play: async ({ canvasElement }: { readonly canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    const box = canvas.getByRole('textbox', { name: 'Note as Markdown' });
    await userEvent.clear(box);
    // user-event reads `[` as a key descriptor, so a literal `[` is typed as `[[`.
    await userEvent.type(box, '[[[[plan');
    await canvas.findByRole('option', { name: 'Alpha plan' });
  },
};

export const DarkLinkPicker = { ...LinkPicker, globals: { ground: 'dark' } };
