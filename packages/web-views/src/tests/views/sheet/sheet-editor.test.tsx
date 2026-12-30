import { readCells, writeCell } from '@nix/sheet';
import type { CollabSyncOptions } from '@nix/web-editor/editor/collab-sync';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { SheetEditor } from '../../../sheet/sheet-editor';

const { start, token } = vi.hoisted(() => ({
  start: vi.fn<(options: CollabSyncOptions) => { destroy: () => void }>(() => ({
    destroy: vi.fn(),
  })),
  token: vi.fn(() => Promise.resolve('token')),
}));
vi.mock('@nix/web-editor/editor/collab-sync', () => ({ startCollabSync: start }));
vi.mock('@nix/web-platform/auth/auth-provider', () => ({
  useAuth: () => ({ getAccessToken: token }),
}));

it('opens a cached sheet read-only offline and permits edits after the server document arrives', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  render(
    <MemoryRouter>
      <SheetEditor itemId="sheet" />
    </MemoryRouter>,
  );
  const sync = start.mock.lastCall?.[0];
  if (!sync) throw new Error('The sheet did not start collaboration.');
  act(() => {
    sync.onState('offline');
  });
  expect(screen.getByText('Reconnect to open this sheet.')).toBeVisible();
  expect(screen.queryByRole('grid')).toBeNull();

  act(() => {
    writeCell(sync.doc, { row: 0, col: 0 }, 'Original');
    sync.onLocalCopy?.();
  });
  expect(screen.getByText('Reconnect to edit this sheet.')).toBeVisible();
  expect(screen.getByRole('gridcell', { name: 'A1, Original' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Formula' })).toHaveAttribute('readonly');
  fireEvent.keyDown(screen.getByRole('grid'), { key: 'Delete' });
  expect(readCells(sync.doc).get('A1')).toBe('Original');

  act(() => {
    sync.onState('live');
  });
  expect(screen.getByRole('textbox', { name: 'Formula' })).toHaveAttribute('readonly');
  act(() => sync.onInitialSync?.());
  expect(screen.getByRole('textbox', { name: 'Formula' })).not.toHaveAttribute('readonly');
  fireEvent.keyDown(screen.getByRole('grid'), { key: 'Delete' });
  expect(readCells(sync.doc).has('A1')).toBe(false);
});

it('keeps sheet presence alive through effect replay and retires it on unmount', async () => {
  const view = render(
    <StrictMode>
      <MemoryRouter>
        <SheetEditor itemId="sheet" />
      </MemoryRouter>
    </StrictMode>,
  );
  const sync = start.mock.lastCall?.[0];
  if (!sync?.awareness) throw new Error('Expected a connected sheet');
  const presence = sync.awareness;
  await Promise.resolve();
  expect(sync.doc.isDestroyed).toBe(false);
  expect(presence.getLocalState()).toHaveProperty('user');
  view.unmount();
  await waitFor(() => {
    expect(sync.doc.isDestroyed).toBe(true);
    expect(presence.getLocalState()).toBeNull();
  });
});
