import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { StatusLine, UndoProvider } from '@nix/ui';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';

import { ApiClientProvider } from '@nix/web-platform/api/api-client-provider';
import { executeBulkDelete } from '@nix/web-collections/items/bulk-delete';
import { ItemCommandsProvider } from '@nix/web-collections/items/item-commands-context';
import { useWorkspaceTree } from '@nix/web-collections/items/use-workspace-tree';
import { ContainerView } from '../../core/container-view';
import { useContainer } from '@nix/web-collections/core/use-container';
import { WorkspaceProvider } from '@nix/web-workspaces/workspaces/workspace-context';
import { item, STUB_WORKSPACE, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { aView } from '@nix/web-collections/testing/view-fixture';

vi.mock('@nix/web-platform/auth/auth-provider', () => ({
  useAuth: () => ({ getAccessToken: () => Promise.resolve('token') }),
}));

const FOLDER = item({ id: '5f5f5f5f-1111-4111-8111-5f5f5f5f5f5f', title: 'Folder' });
const MOVING = item({
  id: '5a5a5a5a-1111-4111-8111-5a5a5a5a5a5a',
  title: 'Alpha',
  parentId: FOLDER.id,
});
const STAYING = item({
  id: '5b5b5b5b-1111-4111-8111-5b5b5b5b5b5b',
  title: 'Beta',
  parentId: FOLDER.id,
});
const DESTINATION = item({ id: '5c5c5c5c-1111-4111-8111-5c5c5c5c5c5c', title: 'Gamma' });

/** The shell's wiring in miniature: one real tree feeding the commands, one real container list. */
function Harness(): ReactNode {
  const tree = useWorkspaceTree();
  const container = useContainer(FOLDER.id);
  return (
    <ItemCommandsProvider
      tree={tree}
      onDeleteItem={vi.fn()}
      onDeleteItems={async (items) => {
        const outcome = await executeBulkDelete(tree, items);
        return outcome.deleted.map((item) => item.id);
      }}
    >
      <ContainerView container={container} view={aView({ kind: 'list' })} onOpen={vi.fn()} />
    </ItemCommandsProvider>
  );
}

function renderHarness(): void {
  render(
    <MemoryRouter initialEntries={[`/w/${STUB_WORKSPACE.id}`]}>
      <ApiClientProvider>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={
              <WorkspaceProvider
                state={{
                  status: 'ready',
                  workspaces: [STUB_WORKSPACE],
                  error: null,
                  reload: () => undefined,
                  workspaceCreated: () => undefined,
                  workspaceUpdated: () => undefined,
                  workspaceRemoved: () => undefined,
                }}
              >
                <UndoProvider>
                  <StatusLine />
                  <Harness />
                </UndoProvider>
              </WorkspaceProvider>
            }
          />
        </Routes>
      </ApiClientProvider>
    </MemoryRouter>,
  );
}

it('keeps a refused row rename editable and returns focus to that row after retry', async () => {
  const user = userEvent.setup();
  const renameRefusal = vi.fn((title: string) =>
    title === 'Beta' ? 'Choose a different title.' : null,
  );
  stubCoreApi({ items: [FOLDER, MOVING, STAYING], renameRefusal });
  renderHarness();
  const row = await screen.findByRole('row', { name: /Alpha/ });
  await user.pointer({ keys: '[MouseRight]', target: row });
  await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Rename' });
  const title = within(dialog).getByRole('textbox', { name: 'Title' });
  expect(title).toHaveValue('Alpha');
  await user.clear(title);
  await user.type(title, 'Beta{Enter}');
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Choose a different title.');
  expect(title).toHaveValue('Beta');
  expect(title).toHaveFocus();
  await user.type(title, ' II{Enter}');
  await waitFor(() => {
    expect(dialog).not.toBeInTheDocument();
  });
  expect(renameRefusal.mock.calls).toEqual([['Beta'], ['Beta II']]);
  const renamed = await screen.findByRole('row', { name: /Beta II/ });
  await waitFor(() => {
    expect(renamed.contains(document.activeElement)).toBe(true);
  });
});

it('drops a row from the list it left when Move to... finishes, without a reload', async () => {
  const user = userEvent.setup();
  stubCoreApi({ items: [FOLDER, MOVING, STAYING, DESTINATION] });
  renderHarness();

  await user.click(await screen.findByRole('checkbox', { name: 'Select Alpha' }));
  await user.click(
    within(await screen.findByRole('toolbar', { name: 'Selected items' })).getByRole('button', {
      name: 'Move to…',
    }),
  );
  const dialog = await screen.findByRole('dialog', { name: 'Move item' });
  await user.click(within(dialog).getByRole('button', { name: 'Gamma' }));
  await user.click(within(dialog).getByRole('button', { name: 'Move here' }));

  await waitFor(() => {
    expect(screen.queryByRole('checkbox', { name: 'Select Alpha' })).not.toBeInTheDocument();
  });
  expect(screen.getByRole('checkbox', { name: 'Select Beta' })).toBeInTheDocument();
});

it('puts a finished Move to... on the undo history and moves the item back', async () => {
  const user = userEvent.setup();
  stubCoreApi({ items: [FOLDER, MOVING, STAYING, DESTINATION] });
  renderHarness();

  await user.click(await screen.findByRole('checkbox', { name: 'Select Alpha' }));
  await user.click(
    within(await screen.findByRole('toolbar', { name: 'Selected items' })).getByRole('button', {
      name: 'Move to…',
    }),
  );
  const dialog = await screen.findByRole('dialog', { name: 'Move item' });
  await user.click(within(dialog).getByRole('button', { name: 'Gamma' }));
  await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
  await waitFor(() => {
    expect(screen.queryByRole('checkbox', { name: 'Select Alpha' })).not.toBeInTheDocument();
  });

  await user.click(await screen.findByRole('button', { name: /Undo/ }));
  await waitFor(() => {
    const calls = vi.mocked(fetch).mock.calls as unknown as [string, { body: string }][];
    const moves = calls
      .filter(([url]) => url.endsWith(`/items/${MOVING.id}/move`))
      .map(([, init]) => JSON.parse(init.body) as { parentId: string | null });
    expect(moves.map((body) => body.parentId)).toEqual([DESTINATION.id, FOLDER.id]);
  });
});
