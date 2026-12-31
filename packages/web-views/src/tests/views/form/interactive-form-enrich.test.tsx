import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusLine, UndoProvider } from '@nix/ui';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type {
  FormBlock,
  InteractiveFormDefinition,
  PropertyDefinition,
} from '@nix/web-collections/core/container-model';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { aView } from '@nix/web-collections/testing/view-fixture';
import {
  EMPTY_INTERACTIVE_FORM,
  InteractiveFormEditor,
  InteractiveFormRespondentPreview,
} from '../../../form/interactive-form-editor';
import { ResponsesTab } from '../../../form/responses-tab';

const field = (
  id: string,
  text: string,
  key: string,
  extra: Partial<FormBlock> = {},
): FormBlock => ({
  id,
  kind: 'field',
  propertyKey: key,
  text,
  help: null,
  required: false,
  identityRole: null,
  visibleWhen: [],
  ...extra,
});
const SCHEMA: readonly PropertyDefinition[] = [
  { key: 'priority', label: 'Priority', type: 'select', options: ['High', 'Low'], required: false },
  { key: 'note', label: 'Note', type: 'text', options: [], required: false },
];
const FORM: InteractiveFormDefinition = {
  ...EMPTY_INTERACTIVE_FORM,
  pages: [
    {
      id: 'p1',
      title: 'First',
      description: null,
      visibleWhen: [],
      blocks: [field('a', 'Priority', 'priority'), field('b', 'Note', 'note')],
    },
    {
      id: 'p2',
      title: 'Second',
      description: null,
      visibleWhen: [{ fieldBlockId: 'a', operator: 'equals', value: 'High' }],
      blocks: [
        field('c', 'Why', 'note', {
          visibleWhen: [{ fieldBlockId: 'a', operator: 'equals', value: 'High' }],
        }),
      ],
    },
  ],
};

function Designer({ initial = FORM }: { initial?: InteractiveFormDefinition }): ReactNode {
  const [form, setForm] = useState(initial);
  return (
    <UndoProvider>
      <InteractiveFormEditor
        form={form}
        schema={SCHEMA}
        itemId={null}
        viewId="v"
        onChange={setForm}
        showPublishing={false}
      />
      <StatusLine />
    </UndoProvider>
  );
}

const questions = (): string[] =>
  screen.getAllByRole('textbox', { name: 'Question' }).map((el) => (el as HTMLInputElement).value);

describe('form designer logic', () => {
  it('shows the page flow and "Shown when" chips, and picks a rule value from real options', async () => {
    const user = userEvent.setup();
    render(<Designer />);
    const flow = screen.getByRole('navigation', { name: 'Page flow' });
    expect(within(flow).getByText(/2\. Second · if Priority is High/)).toBeInTheDocument();
    expect(screen.getAllByText('Shown when Priority is High').length).toBe(2);
    await user.click(screen.getAllByRole('button', { name: /Shown when/ }).at(1) ?? document.body);
    const value = screen.getByRole('combobox', { name: 'Page condition value' });
    expect([...(value as HTMLSelectElement).options].map((o) => o.value)).toEqual([
      '',
      'High',
      'Low',
    ]);
  });
});

describe('form designer reorder', () => {
  it('drops A at the marked boundary above and below B, and undoes the one move', async () => {
    const user = userEvent.setup();
    const initial = {
      ...FORM,
      pages: ['A', 'B', 'C'].map((title) => ({
        id: title,
        title,
        description: null,
        visibleWhen: [],
        blocks: [],
      })),
    };
    render(<Designer initial={initial} />);
    const order = () =>
      screen
        .getAllByRole('textbox', { name: /Page \d title/ })
        .map((input) => (input as HTMLInputElement).value);
    function drop(y: number) {
      const grip = screen.getByRole('img', { name: 'Drag A to reorder' });
      const target = screen.getByRole('textbox', { name: 'Page 2 title' }).closest('[data-page]');
      if (!target) throw new Error('Expected a page to drop on.');
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
      fireEvent.dragStart(grip, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
      for (const name of ['dragover', 'drop'])
        fireEvent(target, new MouseEvent(name, { bubbles: true, cancelable: true, clientY: y }));
    }
    drop(10);
    expect(order()).toEqual(['A', 'B', 'C']);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    drop(90);
    expect(order()).toEqual(['B', 'A', 'C']);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(order()).toEqual(['A', 'B', 'C']);
  });

  it('moves a block with the arrow and undoes it, and duplicates with undo', async () => {
    const user = userEvent.setup();
    render(<Designer />);
    expect(questions()).toEqual(['Priority', 'Note', 'Why']);
    await user.click(screen.getByRole('button', { name: 'Move Priority down' }));
    expect(questions()).toEqual(['Note', 'Priority', 'Why']);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(questions()).toEqual(['Priority', 'Note', 'Why']);
    await user.click(screen.getByRole('button', { name: 'Duplicate Note' }));
    expect(questions()).toEqual(['Priority', 'Note', 'Note (copy)', 'Why']);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(questions()).toEqual(['Priority', 'Note', 'Why']);
  });

  it('drags a block onto another page', () => {
    render(<Designer />);
    const grip = screen.getByRole('img', { name: 'Drag Priority to reorder' });
    fireEvent.dragStart(grip, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    const target = screen.getByRole('textbox', { name: 'Page 2 title' }).closest('[data-page]');
    fireEvent.drop(target ?? document.body);
    expect(screen.getAllByRole('textbox', { name: 'Question' }).length).toBe(3);
    expect(questions()).toEqual(['Note', 'Why', 'Priority']);
  });
});

describe('respondent preview', () => {
  it('shows progress, help below the input, and a review with Edit', async () => {
    const user = userEvent.setup();
    const form = {
      ...FORM,
      pages: [
        {
          ...FORM.pages[0],
          visibleWhen: [],
          blocks: [field('n', 'Note', 'note', { help: 'Be brief' })],
        },
        {
          ...FORM.pages[0],
          id: 'q',
          title: 'Next',
          visibleWhen: [],
          blocks: [field('m', 'More', 'note')],
        },
      ],
    } as InteractiveFormDefinition;
    render(<InteractiveFormRespondentPreview form={form} schema={SCHEMA} />);
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'Note' });
    expect(input.compareDocumentPosition(screen.getByText('Be brief'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await user.type(input, 'Hello');
    fireEvent.blur(input);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Review answers' }));
    expect(screen.getByRole('heading', { name: 'Review your answers' })).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit First' }));
    expect(screen.getByRole('button', { name: 'Back to review' })).toBeInTheDocument();
  });
});

describe('responses tab', () => {
  it('keeps explicit Yes and No separate from missing cells in CSV', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const [first] = FORM.pages;
    if (!first) throw new Error('Expected a sample form page.');
    const view = aView({
      id: 'v',
      kind: 'interactive_form',
      interactiveForm: {
        ...FORM,
        pages: [{ ...first, blocks: [field('a', 'Answer', 'check')] }],
      },
    });
    const children = [true, false, undefined].map((check, index) => ({
      id: String(index),
      title: 'Row' + String(index),
      properties: { nix_submission_form: 'v', check },
    }));
    render(
      <ResponsesTab container={aContainer({ children } as never)} view={view} onOpen={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: 'Copy as CSV' }));
    expect(write).toHaveBeenCalledWith('Response,Answer\nRow0,Yes\nRow1,No\nRow2,');
  });
  it('lists responses with answers, copies CSV and offers delete', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const view = aView({
      id: 'v',
      kind: 'interactive_form',
      interactiveForm: { ...FORM, pages: FORM.pages.slice(0, 1) },
    });
    const children = [
      {
        id: 'r1',
        title: 'One',
        properties: { nix_submission_form: 'v', priority: 'High', note: 'a,b' },
      },
      { id: 'r2', title: 'Other form', properties: { nix_submission_form: 'x' } },
    ];
    render(
      <ResponsesTab container={aContainer({ children } as never)} view={view} onOpen={vi.fn()} />,
    );
    expect(screen.getByText('1 response. Each is an entry inside this note.')).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy as CSV' }));
    expect(write).toHaveBeenCalledWith('Response,Priority,Note\nOne,High,"a,b"');
  });
});
