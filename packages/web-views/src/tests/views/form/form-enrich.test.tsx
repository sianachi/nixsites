import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusLine, UndoProvider } from '@nix/ui';
import { describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { aView, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { FormView } from '../../../form/form-view';

const SCHEMA = schemaOf(
  { key: 'mood', label: 'Mood', type: 'select', options: ['Good', 'Flat'], required: false },
  { key: 'notes', label: 'Notes', type: 'text', options: [], required: false },
);

function setup(viewId: string): { created: { title: string; properties: unknown }[] } {
  const created: { title: string; properties: unknown }[] = [];
  let next = 0;
  renderAt(
    <UndoProvider>
      <FormView
        container={aContainer({
          schema: SCHEMA,
          create: (title, properties, onCreated) => {
            created.push({ title, properties });
            onCreated?.(`id-${String((next += 1))}`);
            return Promise.resolve(null);
          },
        })}
        view={aView({ id: viewId, kind: 'form' })}
        onOpen={vi.fn()}
      />
      <StatusLine />
    </UndoProvider>,
  );
  return { created };
}

describe('keep for the next entry', () => {
  it('holds a kept field after submit and clears the rest', async () => {
    const user = userEvent.setup();
    setup('keep-1');
    await user.click(screen.getByRole('button', { name: 'Keep Mood for the next entry' }));
    await user.type(screen.getByLabelText(/Title/), 'One');
    await user.selectOptions(screen.getByLabelText('Mood'), 'Flat');
    await user.click(screen.getByRole('button', { name: /Add entry/ }));
    expect(await screen.findByText(/Entry added/)).toBeInTheDocument();
    expect(screen.getByLabelText('Mood')).toHaveValue('Flat');
    expect(screen.getByLabelText(/Title/)).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Keep Mood for the next entry' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

describe('submit shortcut', () => {
  it('submits with Ctrl+Enter from the note field', async () => {
    const user = userEvent.setup();
    const { created } = setup('shortcut-1');
    await user.type(screen.getByLabelText(/Title/), 'Quick');
    const notes = screen.getByLabelText('Notes');
    await user.type(notes, 'line');
    fireEvent.keyDown(notes, { key: 'Enter', ctrlKey: true });
    expect(await screen.findByText(/Entry added/)).toBeInTheDocument();
    expect(created.map((entry) => entry.title)).toEqual(['Quick']);
  });
});

describe('add another like this and clear form', () => {
  it('prefills from an added entry and Undo restores the earlier draft', async () => {
    const user = userEvent.setup();
    setup('again-1');
    await user.type(screen.getByLabelText(/Title/), 'First');
    await user.selectOptions(screen.getByLabelText('Mood'), 'Good');
    await user.click(screen.getByRole('button', { name: /Add entry/ }));
    await screen.findByText(/Entry added/);
    await user.type(screen.getByLabelText(/Title/), 'Draft');
    await user.click(screen.getByRole('button', { name: 'Add another like First' }));
    expect(screen.getByLabelText(/Title/)).toHaveValue('First');
    expect(screen.getByLabelText('Mood')).toHaveValue('Good');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText(/Title/)).toHaveValue('Draft');
  });

  it('shows Clear form only with a draft, and Undo brings the draft back', async () => {
    const user = userEvent.setup();
    setup('clear-1');
    expect(screen.queryByRole('button', { name: 'Clear form' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Title/), 'Half');
    await user.click(screen.getByRole('button', { name: 'Clear form' }));
    expect(screen.getByLabelText(/Title/)).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText(/Title/)).toHaveValue('Half');
  });
});
