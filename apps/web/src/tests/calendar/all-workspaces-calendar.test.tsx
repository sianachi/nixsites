import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { AllWorkspacesCalendar } from '../../calendar/all-workspaces-calendar';

const client = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));

function day(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

it('shows each entry with its workspace and offers no Move control', async () => {
  client.query.mockResolvedValue({
    from: day(-1),
    to: day(7),
    entryLimit: 2000,
    entriesTruncated: false,
    seriesTruncated: false,
    entries: [
      {
        workspaceId: '11111111-1111-4111-8111-111111111111',
        workspaceName: 'Home',
        entry: {
          itemId: '22222222-2222-4222-8222-222222222222',
          title: 'Dentist',
          containerId: '33333333-3333-4333-8333-333333333333',
          containerTitle: 'Plans',
          dateProperty: 'due_date',
          value: day(1),
          kind: 'date',
          generated: false,
          completed: null,
          endProperty: null,
          endValue: null,
        },
      },
    ],
  });

  render(
    <MemoryRouter>
      <AllWorkspacesCalendar />
    </MemoryRouter>,
  );

  expect(await screen.findByRole('button', { name: 'Dentist, in Home · Plans' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Reschedule/ })).toBeNull();
  // The workspace label stays on screen below the sm breakpoint, where a phone reads it.
  expect(screen.getByText('Home · Plans').className).not.toContain('hidden');
});
