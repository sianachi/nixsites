import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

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
  expect(screen.getByRole('button', { name: /^Chat/ })).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name: /^Group chat/ }));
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
  await user.click(screen.getByRole('button', { name: /^Link/ }));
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
  await user.click(screen.getByRole('button', { name: /^Link/ }));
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
