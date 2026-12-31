import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect, vi } from 'vitest';
import { NotificationsSection } from '../../settings/notifications/notifications-section';

const state = vi.hoisted(() => ({
  saved: {
    timeZone: 'Etc/UTC',
    quietStart: null,
    quietEnd: null,
    dueReminderTime: '09:00',
    dueReminders: true,
    habitReminders: true,
    revision: 1,
    mutedContainerIds: ['item'],
  },
  loading: false,
  saving: false,
  error: null,
  save: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => ({}) }));
vi.mock('../../settings/notifications/use-notification-preferences', () => ({
  useNotificationPreferences: () => state,
}));
vi.mock('../../settings/notifications/use-muted-container-titles', () => ({
  useMutedContainerTitles: (ids: string[]) => ({
    containers: ids.map((id) => ({ id, title: 'Project' })),
  }),
}));

it('saves only the unmute and leaves an unrelated draft unsaved and editable', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<NotificationsSection />);
  const reminders = screen.getByRole('checkbox', { name: 'Remind me about due tasks' });
  await user.click(reminders);
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect(state.save).toHaveBeenCalledWith(
    expect.objectContaining({ mutedContainerIds: [], dueReminders: true }),
  );
  state.saved = { ...state.saved, revision: 2, mutedContainerIds: [] };
  rerender(<NotificationsSection />);
  expect(reminders).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(state.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ mutedContainerIds: [], dueReminders: false }),
  );
});
