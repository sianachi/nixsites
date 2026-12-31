import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { AfterCall } from '../../../pets/calls/call-history';

const fixture = vi.hoisted(() => ({
  workspaceId: 'aaaaaaaa-1111-4111-8111-111111111111',
  callId: 'bbbbbbbb-1111-4111-8111-111111111111',
  noteId: 'cccccccc-1111-4111-8111-111111111111',
  execute: vi.fn(),
  query: vi.fn(),
  append: vi.fn(),
}));

vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => fixture }));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useAccessibleWorkspaces: () => ({
    workspaces: [
      { id: fixture.workspaceId, name: 'Personal', kind: 'personal', lifecycleState: 'active' },
    ],
  }),
}));
vi.mock('../../../pets/chat/chat-destination', () => ({ ChatDestination: () => null }));
vi.mock('@nix/companion', () => ({ createCompanionBodies: () => ({ append: fixture.append }) }));

const created = {
  id: fixture.noteId,
  workspaceId: fixture.workspaceId,
  type: 'note',
  parentId: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  fixture.execute.mockResolvedValue(created);
  fixture.query.mockResolvedValue({ headSeq: '0', updates: [] });
  fixture.append.mockResolvedValue({ appended: true });
});

async function openForm(mode: 'off' | 'ask' | 'always', clear = false) {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <AfterCall
        call={{
          id: fixture.callId,
          captions: [{ speaker: 'You', text: 'My project status' }],
          reason: '',
          confirmed: true,
        }}
        workspaceId={fixture.workspaceId}
        mode={mode}
        initial={clear ? 'summary' : 'note'}
        facts={[]}
        onClose={onClose}
      />
    </MemoryRouter>,
  );
  if (clear) {
    await user.clear(screen.getByRole('textbox', { name: 'Call summary' }));
    await user.selectOptions(screen.getByRole('combobox'), 'note');
  }
  await user.click(screen.getByRole('button', { name: 'Create note' }));
  const save = screen.getByRole('button', { name: 'Save to Personal' });
  expect(save).toBeDisabled();
  await user.click(
    screen.getByRole('checkbox', { name: 'I confirm this destination and its sharing' }),
  );
  return { user, save, onClose };
}

it('keeps a cleared summary empty through separate audience confirmation', async () => {
  const { user, save } = await openForm('off', true);
  const content = screen.getByRole('textbox', { name: 'Insight content' });
  expect(content).toHaveValue('');
  expect(save).toBeDisabled();
  await user.type(content, 'Share only this');
  await user.click(save);
  await waitFor(() => {
    expect(fixture.append).toHaveBeenCalledExactlyOnceWith(
      fixture.noteId,
      'Share only this',
      expect.any(AbortSignal),
    );
  });
});

it.each(['off', 'ask', 'always'] as const)(
  'uses one confirmed destination with memory set to %s and saves no private transcript',
  async (mode) => {
    const { user, save, onClose } = await openForm(mode);
    expect(fixture.execute).not.toHaveBeenCalled();
    await user.click(save);
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce();
    });
    expect(fixture.execute).toHaveBeenCalledOnce();
    expect(fixture.execute.mock.calls[0]?.[0]).toMatchObject({
      operation: 'items.create',
      body: { idempotencyKey: fixture.callId },
    });
    expect(fixture.append).toHaveBeenCalledExactlyOnceWith(
      fixture.noteId,
      expect.stringContaining('My project status'),
      expect.any(AbortSignal),
    );
  },
);

it('does not repeat the append after a successful write with a lost response', async () => {
  fixture.append.mockRejectedValueOnce(new Error('Response lost'));
  const { user, save, onClose } = await openForm('always');
  await user.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  fixture.query.mockResolvedValue({ headSeq: '1', updates: [{}] });
  await user.click(screen.getByRole('button', { name: 'Create note' }));
  await user.click(
    screen.getByRole('checkbox', { name: 'I confirm this destination and its sharing' }),
  );
  await user.click(screen.getByRole('button', { name: 'Save to Personal' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
  expect(fixture.append).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

it('withholds the body if an earlier attempt was moved elsewhere', async () => {
  fixture.execute.mockResolvedValue({ ...created, parentId: fixture.workspaceId });
  const { user, save, onClose } = await openForm('ask');
  await user.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
  expect(fixture.append).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
