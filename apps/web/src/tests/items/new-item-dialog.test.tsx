import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { STRUCTURED_RECIPES } from '@nix/structure-spec';
import type { TemplateSummary } from '@nix/web-templates/templates/template-api';

import { NewItemDialog, pastedItemId } from '../../items/new-item-dialog';

it('offers Group chat beside Chat and closes after choosing it', async () => {
  const onGroupChat = vi.fn();
  const onClose = vi.fn();
  render(
    <NewItemDialog
      childDestination={null}
      initialTitle=""
      insideByDefault={false}
      templates={[]}
      templateStatus="ready"
      onClose={onClose}
      onCreate={vi.fn()}
      onCreateLink={vi.fn()}
      onSearchItems={vi.fn()}
      onChat={vi.fn()}
      onGroupChat={onGroupChat}
      onRequest={vi.fn()}
      onUpload={vi.fn()}
      onStartStructured={vi.fn()}
      onStartTemplate={vi.fn()}
      onBrowseTemplates={vi.fn()}
    />,
  );
  expect(screen.getByRole('option', { name: /^Chat/ })).toBeVisible();
  await userEvent.setup().click(screen.getByRole('option', { name: /^Group chat/ }));
  expect(onGroupChat).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('creates a link from a pasted item link of another workspace', async () => {
  const onCreateLink = vi.fn();
  render(
    <NewItemDialog
      childDestination={null}
      initialTitle=""
      insideByDefault={false}
      templates={[]}
      templateStatus="ready"
      onClose={vi.fn()}
      onCreate={vi.fn()}
      onCreateLink={onCreateLink}
      onSearchItems={vi.fn()}
      onChat={vi.fn()}
      onGroupChat={vi.fn()}
      onRequest={vi.fn()}
      onUpload={vi.fn()}
      onStartStructured={vi.fn()}
      onStartTemplate={vi.fn()}
      onBrowseTemplates={vi.fn()}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('option', { name: /^Link/ }));
  expect(screen.getByRole('button', { name: 'Create link' })).toBeDisabled();
  await user.type(
    screen.getByLabelText('Link to'),
    'https://nix.example/w/11111111-1111-4111-8111-111111111111?item=22222222-2222-4222-8222-222222222222',
  );
  await user.click(screen.getByRole('button', { name: 'Create link' }));
  expect(onCreateLink).toHaveBeenCalledWith(null, '22222222-2222-4222-8222-222222222222', '');
});

it('finds the target by name and names the link after it', async () => {
  const onCreateLink = vi.fn();
  const hit = { id: '22222222-2222-4222-8222-222222222222', title: 'Budget', detail: 'Home' };
  render(
    <NewItemDialog
      childDestination={null}
      initialTitle=""
      insideByDefault={false}
      templates={[]}
      templateStatus="ready"
      onClose={vi.fn()}
      onCreate={vi.fn()}
      onCreateLink={onCreateLink}
      onSearchItems={vi.fn().mockResolvedValue([hit])}
      onChat={vi.fn()}
      onGroupChat={vi.fn()}
      onRequest={vi.fn()}
      onUpload={vi.fn()}
      onStartStructured={vi.fn()}
      onStartTemplate={vi.fn()}
      onBrowseTemplates={vi.fn()}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('option', { name: /^Link/ }));
  await user.type(screen.getByLabelText('Link to'), 'budg');
  await user.click(await screen.findByRole('button', { name: /Budget/ }));
  await user.click(screen.getByRole('button', { name: 'Create link' }));
  expect(onCreateLink).toHaveBeenCalledWith(null, hit.id, 'Budget');
});

it('reads an item id from a pasted link or a bare id and nothing else', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  expect(pastedItemId(id)).toBe(id);
  expect(pastedItemId(`https://x.test/w/${id}?item=${id.replace('2222-4222', '3333-4333')}`)).toBe(
    id.replace('2222-4222', '3333-4333'),
  );
  expect(pastedItemId(`https://x.test/w/${id}`)).toBeNull();
  expect(pastedItemId('not a link')).toBeNull();
});

function setup(templates: readonly TemplateSummary[] = []) {
  const handlers = {
    onStartStructured: vi.fn(),
    onStartTemplate: vi.fn(),
    onRequest: vi.fn(),
    onBrowseTemplates: vi.fn(),
  };
  render(
    <NewItemDialog
      childDestination={{ id: 'parent-1', name: 'Projects' }}
      initialTitle=""
      insideByDefault
      templates={templates}
      templateStatus="ready"
      onClose={vi.fn()}
      onCreate={vi.fn()}
      onCreateLink={vi.fn()}
      onSearchItems={vi.fn()}
      onChat={vi.fn()}
      onGroupChat={vi.fn()}
      onUpload={vi.fn()}
      {...handlers}
    />,
  );
  return { ...handlers, user: userEvent.setup() };
}

const template = {
  id: 'tpl-1',
  title: 'Weekly review',
  description: 'Look back at the week',
} as TemplateSummary;

it('opens on a focused search and lists everything that can be created, with no companion form', () => {
  setup([template]);
  expect(screen.getByRole('combobox', { name: 'Search what to create' })).toHaveFocus();
  const names = screen.getAllByRole('option').map((option) => option.textContent);
  for (const recipe of STRUCTURED_RECIPES)
    expect(names.some((n) => n.startsWith(recipe.label))).toBe(true);
  for (const label of [
    'Canvas',
    'Sheet',
    'Link',
    'Chat',
    'Group chat',
    'Upload',
    'Weekly review',
  ]) {
    expect(names.some((n) => n.startsWith(label))).toBe(true);
  }
  expect(screen.getByRole('group', { name: 'Common layouts' })).toBeVisible();
  expect(screen.queryByLabelText('Create with your companion')).not.toBeInTheDocument();
});

it('finds Board by kanban and starts it in the chosen place with Enter', async () => {
  const { user, onStartStructured } = setup();
  await user.keyboard('kanban{Enter}');
  expect(onStartStructured).toHaveBeenCalledWith('parent-1', 'board');
});

it('finds a template by name and a Sheet by spreadsheet', async () => {
  const { user, onStartTemplate } = setup([template]);
  await user.keyboard('weekly rev{Enter}');
  expect(onStartTemplate).toHaveBeenCalledWith('parent-1', 'tpl-1');
});

it('finds Sheet by a word people type, and says plainly when nothing matches', async () => {
  const { user } = setup();
  await user.keyboard('spreadsheet');
  expect(screen.getByRole('option', { name: /^Sheet/ })).toBeVisible();
  await user.clear(screen.getByRole('combobox'));
  await user.keyboard('zzzz');
  expect(screen.getByText('Nothing matches "zzzz"')).toBeVisible();
  expect(screen.queryAllByRole('option')).toHaveLength(0);
});

it('asks the companion as its own step, carrying the search, and can go back', async () => {
  const { user, onRequest } = setup();
  await user.keyboard('a bmi calculator');
  await user.click(screen.getByRole('button', { name: 'Ask companion' }));
  const box = screen.getByLabelText('Create with your companion');
  expect(box).toHaveValue('a bmi calculator');
  expect(screen.getByRole('button', { name: /Inside Projects/ })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('combobox')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Ask companion' }));
  await user.click(screen.getByRole('button', { name: 'Ask companion' }));
  expect(onRequest).toHaveBeenCalledWith('parent-1', 'a bmi calculator');
});
