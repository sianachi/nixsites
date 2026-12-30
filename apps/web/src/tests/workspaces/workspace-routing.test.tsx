import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../app';
import {
  item,
  STUB_WORKSPACE,
  stubCoreApi,
  type StubWorkspace,
} from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { setZenMode } from '@nix/web-foundation/lib/zen-mode';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { openWorkspacePanel, profileTrigger } from './workspace-menu';

const SHARED_ID = '00000000-0000-4000-8000-000000000002';
const INACCESSIBLE_ID = '00000000-0000-4000-8000-000000000099';
const NOTE = item({
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Scoped note',
});

const SHARED: StubWorkspace = {
  ...STUB_WORKSPACE,
  id: SHARED_ID,
  name: 'Shared research',
  kind: 'shared',
  canLeave: true,
};

const ARCHIVED: StubWorkspace = {
  ...STUB_WORKSPACE,
  lifecycleState: 'archived',
  archivedAt: '2026-09-06T12:00:00Z',
};

beforeEach(() => {
  setZenMode(false);
  signedIn();
  vi.stubGlobal('localStorage', memoryStorage());
});

describe('workspace-scoped routing', () => {
  it.each(['templates', `templates/${NOTE.id}/create`])(
    'returns to Homebase from an old %s link without loading a library',
    async (path) => {
      const user = userEvent.setup();
      stubCoreApi({ items: [NOTE] });
      renderAt(<App />, `/w/${STUB_WORKSPACE.id}/${path}`);

      await user.click(await screen.findByRole('button', { name: 'Back to workspace' }));
      expect(await screen.findByRole('heading', { name: 'Start something' })).toBeInTheDocument();
      expect(apiPaths('GET').some((url) => url.includes('/templates'))).toBe(false);
    },
  );

  it('closes an obsolete setup link without running a saved query or creating an item', async () => {
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/w/${STUB_WORKSPACE.id}/new/query`);

    const dialog = await screen.findByRole('dialog', { name: 'Guided setup' });
    expect(dialog).toHaveTextContent('This guided setup is not available.');
    // jsdom does not translate Escape into the native dialog cancellation event.
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByRole('heading', { name: 'Start something' })).toBeInTheDocument();
    expect(apiPaths('GET').some((url) => url.endsWith('/query'))).toBe(false);
    expect(apiPaths('POST').some((url) => url.endsWith('/items'))).toBe(false);
  });

  it('loads a direct note with the account bootstrap and one read per selected note', async () => {
    const user = userEvent.setup();
    const next = item({ id: '22222222-2222-4222-8222-222222222222', title: 'Next note' });
    stubCoreApi({ items: [NOTE, next] });
    renderAt(<App />, `/w/${STUB_WORKSPACE.id}?item=${NOTE.id}`);

    expect(await screen.findByRole('textbox', { name: /note title/i })).toHaveValue(NOTE.title);
    await waitFor(() => {
      expect(apiPaths('POST')).toContain('/api/v1/me/changes/stream');
    });
    await user.click(screen.getByRole('button', { name: next.title }));
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /note title/i })).toHaveValue(next.title);
    });

    expect(apiPaths('GET')).toEqual([
      '/api/v1/me/bootstrap',
      `/api/v1/items/${NOTE.id}/open`,
      `/api/v1/items/${next.id}/open`,
    ]);
  });

  it('opens the personal workspace from a legacy route when no accessible workspace was remembered', async () => {
    stubCoreApi({ workspaces: [SHARED, STUB_WORKSPACE] });
    renderAt(<App />, '/graph');

    expect(await screen.findByRole('heading', { name: 'Graph' })).toBeVisible();
    expect(profileTrigger()).toBeVisible();
    expect(screen.getByRole('link', { name: 'Graph' })).toHaveAttribute(
      'href',
      `/w/${STUB_WORKSPACE.id}/graph`,
    );
    const reads = apiPaths('GET');
    expect(reads.filter((path) => path === '/api/v1/me/bootstrap')).toHaveLength(1);
    expect(reads).not.toContain('/api/v1/workspaces');
  });

  it('uses an accessible remembered workspace but ignores an opaque id the caller cannot reach', async () => {
    vi.stubGlobal('localStorage', memoryStorage({ 'nix.last-workspace-id': SHARED_ID }));
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED] });
    const first = renderAt(<App />, '/calendar');
    expect(await screen.findByRole('heading', { name: 'Calendar' })).toBeVisible();
    expect(profileTrigger()).toBeVisible();
    first.unmount();

    vi.stubGlobal('localStorage', memoryStorage({ 'nix.last-workspace-id': INACCESSIBLE_ID }));
    renderAt(<App />, '/calendar');
    expect(await screen.findByRole('heading', { name: 'Calendar' })).toBeVisible();
    expect(profileTrigger()).toBeVisible();
  });

  it('opens an accessible deep link without passing through the legacy resolver', async () => {
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED] });
    renderAt(<App />, `/w/${SHARED_ID}/graph`);

    expect(await screen.findByRole('heading', { name: 'Graph' })).toBeVisible();
    expect(profileTrigger()).toBeVisible();
  });

  it('routes an account with no active workspace to recover or replace archived work', async () => {
    stubCoreApi({ workspaces: [ARCHIVED] });
    renderAt(<App />);

    expect(await screen.findByRole('heading', { name: 'Archived workspaces' })).toBeVisible();
    expect(screen.getByText(ARCHIVED.name)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Restore workspace' })).toBeVisible();
  });

  it('requires an archived workspace before offering permanent deletion', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [ARCHIVED] });
    renderAt(<App />, '/workspaces/archived');

    await user.click(await screen.findByRole('button', { name: 'Delete permanently' }));
    expect(screen.getByText(/cannot be undone/i)).toBeVisible();
    const confirmationButton = screen.getAllByRole('button', { name: 'Delete permanently' })[1];
    if (confirmationButton === undefined)
      throw new Error('Permanent deletion confirmation was not shown.');
    await user.click(confirmationButton);

    await waitFor(() => {
      expect(screen.getByText('No archived workspaces.')).toBeVisible();
    });
  });

  it('lets a new account check for an invitation from the shared link without fetching the note', async () => {
    const user = userEvent.setup();
    stubCoreApi({ workspaces: [] });
    renderAt(<App />, `/w/${INACCESSIBLE_ID}?item=${NOTE.id}`);

    expect(await screen.findByRole('heading', { name: 'You need workspace access' })).toBeVisible();
    expect(screen.getByText(/entire workspace/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Request workspace access' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Check for invitation' }));
    expect(await screen.findByRole('button', { name: 'Request workspace access' })).toBeVisible();
    expect(screen.queryByText('Scoped note')).not.toBeInTheDocument();
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) => requestUrl(input).includes('/items/')),
    ).toBe(false);
  });

  it('does not confirm whether an inaccessible workspace exists', async () => {
    stubCoreApi({ workspaces: [STUB_WORKSPACE] });
    renderAt(<App />, `/w/${INACCESSIBLE_ID}`);

    expect(await screen.findByRole('heading', { name: 'Workspace not found' })).toBeVisible();
    expect(screen.getByText(/unavailable or you do not have access/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeVisible();
    expect(profileTrigger()).toBeNull();
  });

  it('does not call a workspace missing when the accessible list is partial', async () => {
    stubCoreApi({ workspaces: [STUB_WORKSPACE, SHARED], workspacesPartial: true });
    renderAt(<App />, `/w/${SHARED.id}`);

    expect(
      await screen.findByRole('heading', { name: 'Workspace access could not be checked' }),
    ).toBeVisible();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Workspace not found' })).not.toBeInTheDocument();
    const pageReads = () => apiPaths('GET').filter((path) => path === '/api/v1/workspaces');
    expect(pageReads()).toHaveLength(1);
    await userEvent.setup().click(retry);
    await waitFor(() => {
      expect(pageReads()).toHaveLength(3);
    });
    expect(apiPaths('GET').filter((path) => path === '/api/v1/me/bootstrap')).toHaveLength(1);
  });

  it('clears item and pane state when switching and reloads against the target workspace', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      workspaces: [STUB_WORKSPACE, SHARED],
      items: [
        NOTE,
        item({
          id: '22222222-2222-4222-8222-222222222222',
          workspaceId: SHARED.id,
          title: 'Research notes',
        }),
      ],
    });
    renderAt(<App />, `/w/${STUB_WORKSPACE.id}?item=${NOTE.id}&view=board&item2=${NOTE.id}`);

    const selected = await screen.findByRole('button', { name: 'Scoped note' });
    expect(selected).toHaveAttribute('aria-current', 'page');

    await openWorkspacePanel(user);
    await user.click(
      within(screen.getByRole('region', { name: 'Workspaces' })).getByRole('link', {
        name: SHARED.name,
      }),
    );

    await waitFor(() => {
      expect(profileTrigger()).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Scoped note' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Research notes' })).not.toHaveAttribute(
        'aria-current',
      );
    });
    expect(screen.getByRole('link', { name: 'Homebase' })).toHaveAttribute(
      'href',
      `/w/${SHARED_ID}`,
    );
  });
});

function apiPaths(verb: string): string[] {
  return vi.mocked(fetch).mock.calls.flatMap(([input, init]) => {
    const path = new URL(requestUrl(input), location.origin).pathname;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    return method.toUpperCase() === verb && path.startsWith('/api/v1/') ? [path] : [];
  });
}
