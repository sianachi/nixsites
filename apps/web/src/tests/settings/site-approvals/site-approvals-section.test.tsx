import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from '../../../app';
// Load the real lazy route during collection so the first assertion waits only for the UI.
import '../../../pages/settings-page';
import { stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { layerRoutes, reply } from './fake-routes';

const SITE = '5a5a5a5a-1111-4111-8111-5a5a5a5a5a5a';
const entry = {
  siteId: SITE,
  workspaceId: '00000000-0000-4000-8000-000000000001',
  slug: 'garden',
  name: 'Garden notes',
  hostnames: ['garden.nixsites.com'],
  requestedBy: '9b9b9b9b-1111-4111-8111-9b9b9b9b9b9b',
  approval: {
    state: 'pending',
    requestedAt: '2026-10-16T09:00:00.000Z',
    decidedAt: null,
    note: null,
  },
  build: null,
};

beforeEach(() => {
  stubViewport(true);
  signedIn();
});

function serve(options: { approvals?: unknown[]; refuse?: boolean } = {}) {
  let pending = options.approvals ?? [entry];
  return layerRoutes((call) => {
    if (call.path === '/api/v1/sites/approvals') {
      return options.refuse === true
        ? reply({ code: 'sites.operator_required', detail: 'Not an approver.' }, 403)
        : reply({ approvals: pending });
    }
    if (call.method === 'POST' && call.path.startsWith(`/api/v1/sites/${SITE}/approval/`)) {
      pending = [];
      return reply({ ...entry, approval: { ...entry.approval, state: 'approved' } });
    }
    return undefined;
  });
}

describe('Settings > Site approvals', () => {
  it('is hidden from anyone who is not an approver', async () => {
    stubCoreApi({ siteApprover: false });
    renderAt(<App />, '/settings?tab=site-approvals');
    expect(await screen.findByRole('link', { name: 'MCP' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Site approvals' })).not.toBeInTheDocument();
  });

  it('lists waiting sites and approves one after confirmation, then refreshes', async () => {
    stubCoreApi({ siteApprover: true });
    const calls = serve();
    renderAt(<App />, '/settings?tab=site-approvals');
    const user = userEvent.setup();

    const table = await screen.findByRole('table');
    expect(await within(table).findByText('Garden notes (garden)')).toBeVisible();
    expect(within(table).getByText('garden.nixsites.com')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Approve Garden notes' }));
    // Not the Settings screen's own dialog, which this one opens over on desktop.
    const dialog = await screen.findByRole('dialog', { name: (name) => name !== 'Settings' });
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Approve and publish' }));

    await waitFor(() => {
      expect(calls.some((call) => call.path === `/api/v1/sites/${SITE}/approval/approve`)).toBe(
        true,
      );
    });
    expect(await screen.findByText(/No site is waiting for approval/)).toBeVisible();
  });

  it.each([390, 820, 1280])(
    'identifies the requester and target for similar requests at %i px',
    async (width) => {
      stubViewport(width);
      const other = {
        ...entry,
        siteId: '5a5a5a5a-1111-4111-8111-5a5a5a5a5a5b',
        requestedBy: '9b9b9b9b-1111-4111-8111-9b9b9b9b9b9c',
        slug: 'garden-two',
        hostnames: ['two.nixsites.com'],
      };
      stubCoreApi({
        siteApprover: true,
        members: [entry, other].map((request, index) => ({
          subjectType: 'principal' as const,
          subjectId: request.requestedBy,
          subjectDisplayName: index ? 'Ada Two' : 'Ada One',
          role: 'owner' as const,
          grantedAt: '2026-10-01T00:00:00.000Z',
        })),
      });
      serve({ approvals: [entry, other] });
      const user = userEvent.setup();
      renderAt(<App />, '/settings?tab=site-approvals');
      const person = await screen.findByText('Ada Two');
      const row = person.closest('li,tr');
      if (!row) throw new Error('No approval row');
      expect(row).toHaveTextContent('two.nixsites.com');
      expect(row).not.toHaveTextContent('Ada One');
      await user.click(
        within(row as HTMLElement).getByRole('button', { name: 'Approve Garden notes' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Approve Garden notes' });
      expect(dialog).toHaveTextContent('Ada Two');
      expect(dialog).toHaveTextContent(other.requestedBy);
      expect(dialog).toHaveTextContent('two.nixsites.com');
    },
  );

  it('names the requester from the workspace members', async () => {
    stubCoreApi({
      siteApprover: true,
      members: [
        {
          subjectType: 'principal',
          subjectId: entry.requestedBy,
          subjectDisplayName: 'Ada Lovelace',
          role: 'owner',
          grantedAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    });
    serve();
    renderAt(<App />, '/settings?tab=site-approvals');
    expect(await screen.findByText('Ada Lovelace')).toBeVisible();
  });

  it('shows the short requester id when members cannot be loaded', async () => {
    stubCoreApi({ siteApprover: true, membersFail: true });
    serve();
    renderAt(<App />, '/settings?tab=site-approvals');
    const requester = await screen.findByText('9b9b9b9b');
    expect(requester).toBeVisible();
    expect(requester).toHaveAttribute('title', entry.requestedBy);
  });

  it('rejects with an optional note', async () => {
    stubCoreApi({ siteApprover: true });
    const calls = serve();
    renderAt(<App />, '/settings?tab=site-approvals');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Reject Garden notes' }));
    // Not the Settings screen's own dialog, which this one opens over on desktop.
    const dialog = await screen.findByRole('dialog', { name: (name) => name !== 'Settings' });
    await user.type(within(dialog).getByLabelText('Note (optional)'), 'Not yet');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));

    await waitFor(() => {
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/v1/sites/${SITE}/approval/reject`,
        body: { note: 'Not yet' },
      });
    });
    expect(await screen.findByText(/No site is waiting for approval/)).toBeVisible();
  });

  it('explains why site approvals are unavailable on a server without publishing', async () => {
    stubCoreApi({ siteApprover: true });
    layerRoutes((call) =>
      call.path === '/api/v1/sites/approvals'
        ? reply({ code: 'sites.not_configured' }, 503)
        : undefined,
    );
    renderAt(<App />, '/settings?tab=site-approvals');

    expect(await screen.findByText('Site publishing is unavailable')).toBeVisible();
    expect(screen.getByText(/ask your server administrator/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('shows the error panel with a retry when the list is refused', async () => {
    stubCoreApi({ siteApprover: true });
    serve({ refuse: true });
    renderAt(<App />, '/settings?tab=site-approvals');
    expect(await screen.findByText('Site approvals could not be loaded')).toBeVisible();
    expect(screen.getByText('Not an approver.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});
