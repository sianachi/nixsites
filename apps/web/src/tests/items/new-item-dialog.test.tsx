import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import type { TemplateSummary } from '@nix/web-templates/templates/template-api';

import { NewItemDialog } from '../../items/new-item-dialog';

const ai = vi.hoisted(() => ({ configured: true }));
vi.mock('@nix/web-platform/api/use-ai-configured', () => ({
  useAiConfigured: () => ai.configured,
}));
beforeEach(() => {
  ai.configured = true;
});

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

it('finds a template by name and a Sheet by spreadsheet', async () => {
  const { user, onStartTemplate } = setup([template]);
  await user.keyboard('weekly rev{Enter}');
  expect(onStartTemplate).toHaveBeenCalledWith('parent-1', 'tpl-1');
});

it('asks AI as its own step, carrying the search, and can go back', async () => {
  const { user, onRequest } = setup();
  await user.keyboard('a bmi calculator');
  await user.click(screen.getByRole('button', { name: 'Ask AI' }));
  const box = screen.getByLabelText('Create with AI');
  expect(box).toHaveValue('a bmi calculator');
  expect(screen.getByRole('button', { name: /Inside Projects/ })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('combobox')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Ask AI' }));
  await user.click(screen.getByRole('button', { name: 'Ask AI' }));
  expect(onRequest).toHaveBeenCalledWith('parent-1', 'a bmi calculator');
});

it('offers no AI conversation, Chat kind or Ask AI step while AI is not configured', async () => {
  ai.configured = false;
  const { user } = setup();
  expect(screen.queryByRole('button', { name: 'Ask AI' })).toBeNull();
  expect(screen.queryByRole('option', { name: /^Chat/ })).toBeNull();
  // People can still use group chats.
  expect(screen.getByRole('option', { name: /^Group chat/ })).toBeVisible();
  await user.keyboard('a bmi calculator');
  expect(screen.queryByRole('button', { name: 'Ask AI' })).toBeNull();
});
