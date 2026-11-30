import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarFeedPanel } from '../../../settings/calendars/calendar-feed-panel';

const query = vi.fn();
const execute = vi.fn();
const client = { query, execute };
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: 'workspace' }),
}));

const URL = 'https://nix.example.test/public/v1/calendar/secret.ics';

describe('calendar feed panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockResolvedValue({ active: false, createdAt: null, url: null });
  });

  it('shows the new address once and then offers to revoke it', async () => {
    execute.mockResolvedValueOnce({ active: true, createdAt: '2026-11-30T10:00:00Z', url: URL });
    render(<CalendarFeedPanel />);
    const make = await screen.findByRole('button', { name: 'Make a feed link' });
    await waitFor(() => {
      expect(make).toBeEnabled();
    });

    await userEvent.click(make);

    expect(await screen.findByText(URL)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke link' })).toBeInTheDocument();

    execute.mockResolvedValueOnce(undefined);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke link' }));

    await waitFor(() => {
      expect(screen.queryByText(URL)).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Make a feed link' })).toBeInTheDocument();
  });

  it('says so when the link cannot be made', async () => {
    execute.mockRejectedValueOnce(new Error('offline'));
    render(<CalendarFeedPanel />);
    const make = await screen.findByRole('button', { name: 'Make a feed link' });
    await waitFor(() => {
      expect(make).toBeEnabled();
    });

    await userEvent.click(make);

    expect(await screen.findByRole('alert')).toHaveTextContent('could not be made');
  });
});
