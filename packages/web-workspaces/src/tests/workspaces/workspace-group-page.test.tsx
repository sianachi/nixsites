import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceGroupPage } from '../../workspaces/workspace-group-page';

const ai = vi.hoisted(() => ({ configured: true }));
vi.mock('@nix/web-platform/api/use-ai-configured', () => ({
  useAiConfigured: () => ai.configured,
}));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => ({ query: () => Promise.resolve({ items: [] }) }),
}));
vi.mock('../../workspaces/workspace-context', () => ({
  useAccessibleWorkspaces: () => ({
    status: 'ready',
    workspaces: [{ id: 'w1', name: 'Home', lifecycleState: 'active' }],
  }),
}));
vi.mock('../../workspaces/use-workspace-arrangement', () => ({
  useWorkspaceArrangement: () => ({
    arrangement: { groups: [{ id: 'g1', name: 'Life', workspaceIds: ['w1'] }] },
    loading: false,
    error: null,
  }),
}));
vi.mock('../../workspaces/workspace-groups-section', () => ({
  WorkspaceGroupsSection: () => null,
}));
vi.mock('../../workspaces/workspace-lock-mark', () => ({ WorkspaceLockMark: () => null }));

beforeEach(() => {
  ai.configured = true;
});

function open(): void {
  render(
    <MemoryRouter initialEntries={['/workspaces/groups/g1']}>
      <Routes>
        <Route
          path="/workspaces/groups/:groupId"
          element={<WorkspaceGroupPage NewChatNote={() => null} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

it('offers New chat and the suggested prompts while AI is configured', async () => {
  open();
  expect(await screen.findByRole('button', { name: 'New chat' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Compare priorities' })).toBeVisible();
});

it('leaves out New chat and the suggested prompts while AI is not configured, keeping saved chats', async () => {
  ai.configured = false;
  open();
  expect(await screen.findByRole('heading', { name: 'Saved chats' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Compare priorities' })).not.toBeInTheDocument();
});
