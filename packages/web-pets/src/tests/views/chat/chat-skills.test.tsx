import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatSkills } from '../../../pets/chat/chat-skills';

const query = vi.fn();
const execute = vi.fn();
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => ({ query, execute }),
}));

const skill = (id: string, name: string, scope: 'workspace' | 'personal') => ({
  id,
  name,
  description: `About ${name}`,
  scope,
  fileCount: 0,
  createdAt: '2026-11-30T10:00:00Z',
});

describe('chat skills', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockImplementation((endpoint: { operation: string }) =>
      Promise.resolve(
        endpoint.operation === 'skills.list'
          ? [skill('w1', 'house-style', 'workspace')]
          : endpoint.operation === 'skills.listMine'
            ? [skill('p1', 'my-notes', 'personal')]
            : [skill('w1', 'house-style', 'workspace')],
      ),
    );
  });

  it('lists the workspace skills and my own, with the enabled ones ticked', async () => {
    render(<ChatSkills itemId="chat-1" workspaceId="workspace-1" />);
    expect(await screen.findByRole('button', { name: 'Skills: 1 on' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /Skills/ }));
    expect(await screen.findByRole('checkbox', { name: 'house-style' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'my-notes (yours)' })).not.toBeChecked();
  });

  it('saves the whole list when a skill is ticked and says so', async () => {
    execute.mockResolvedValueOnce([]);
    render(<ChatSkills itemId="chat-1" workspaceId="workspace-1" />);
    await userEvent.click(await screen.findByRole('button', { name: /Skills/ }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'my-notes (yours)' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('my-notes is on for this chat.');
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      method: 'PUT',
      path: '/api/v1/items/chat-1/skills',
      body: { skillIds: ['w1', 'p1'] },
    });
  });

  it('puts the tick back and says why when the choice is refused', async () => {
    execute.mockRejectedValueOnce(new Error('no'));
    render(<ChatSkills itemId="chat-1" workspaceId="workspace-1" />);
    await userEvent.click(await screen.findByRole('button', { name: /Skills/ }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'my-notes (yours)' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'my-notes (yours)' })).not.toBeChecked();
    });
    expect(screen.getByRole('status')).toHaveTextContent('Not saved.');
  });
});
