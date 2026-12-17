import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { MobileNavigation } from '../../shell/mobile-navigation';

it('announces the unread count as part of the inbox control name', () => {
  render(
    <MemoryRouter>
      <MobileNavigation
        workspaceId="workspace"
        treeOpen={false}
        creating={false}
        unreadNotifications={3}
        pet={null}
        onTree={() => undefined}
        onSearch={() => undefined}
        onCreate={() => undefined}
        onOpenInbox={() => undefined}
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: 'Notifications, 3 unread' })).toBeVisible();
});

it('offers the pet as its own entry, named, with what it is waiting on', () => {
  render(
    <MemoryRouter>
      <MobileNavigation
        workspaceId="workspace"
        treeOpen={false}
        creating={false}
        unreadNotifications={0}
        pet={{ label: 'Cat', attention: 'needs approval' }}
        onTree={vi.fn()}
        onSearch={vi.fn()}
        onCreate={vi.fn()}
        onOpenInbox={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'Cat, needs approval' })).toHaveAttribute(
    'href',
    '/w/workspace/pet',
  );
  expect(screen.getByRole('button', { name: 'Explorer' })).toBeVisible();
});

it('has no pet entry while the pet page is not offered', () => {
  render(
    <MemoryRouter>
      <MobileNavigation
        workspaceId="workspace"
        treeOpen={false}
        creating={false}
        unreadNotifications={0}
        pet={null}
        onTree={vi.fn()}
        onSearch={vi.fn()}
        onCreate={vi.fn()}
        onOpenInbox={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('link', { name: /Cat/ })).not.toBeInTheDocument();
  expect(screen.getAllByRole('link')).toHaveLength(1);
});
