import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CanvasElement } from '../../editor/canvas-binding';
import { CanvasEditor } from '../../editor/canvas-editor';
import type { CollabSyncOptions } from '../../editor/collab-sync';
import type { NixCanvasProps } from '../../editor/nix-canvas';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';

const canvasHarness = vi.hoisted(() => ({
  props: null as NixCanvasProps | null,
  rendered: vi.fn(),
  destroyed: vi.fn(),
  syncStarted: vi.fn<(options: CollabSyncOptions) => void>(),
  getAccessToken: vi.fn(() => Promise.resolve('token')),
}));

vi.mock('@nix/web-platform/auth/auth-provider', () => ({
  useAuth: () => ({ getAccessToken: canvasHarness.getAccessToken }),
}));

vi.mock('@nix/web-foundation/lib/session-store', () => ({
  useSessionStore: (selector: (state: { profile: { name: string } }) => unknown) =>
    selector({ profile: { name: 'Test person' } }),
}));

vi.mock('../../editor/collab-sync', () => ({
  startCollabSync: (options: CollabSyncOptions) => {
    canvasHarness.syncStarted(options);
    return { destroy: canvasHarness.destroyed };
  },
}));

vi.mock('../../editor/presence-list', () => ({
  PresenceList: () => null,
}));

vi.mock('../../editor/nix-canvas', async () => {
  const React = await import('react');
  return {
    NixCanvas: (props: NixCanvasProps): React.ReactNode => {
      canvasHarness.rendered();
      canvasHarness.props = props;
      return React.createElement(
        'div',
        { 'data-testid': 'canvas-elements' },
        props.elements.map((element) => element.id).join(','),
      );
    },
  };
});

function currentCanvasProps(): NixCanvasProps {
  if (canvasHarness.props === null) throw new Error('The canvas has not rendered.');
  return canvasHarness.props;
}

function activeSync(): CollabSyncOptions {
  const sync = canvasHarness.syncStarted.mock.lastCall?.[0];
  if (!sync) throw new Error('Collaboration did not start.');
  return sync;
}

function receiveCurrentBody(): void {
  act(() => {
    activeSync().onState('live');
    activeSync().onInitialSync?.();
  });
}

function element(id: string): CanvasElement {
  return { id, type: 'rectangle', version: 1, versionNonce: 1, index: 'a0' };
}

describe('canvas document identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canvasHarness.props = null;
  });

  it('requires a connection to open an uncached canvas and keeps a cached canvas read-only', async () => {
    render(
      <MemoryRouter>
        <CanvasEditor itemId="canvas" />
      </MemoryRouter>,
    );
    const sync = activeSync();
    act(() => {
      sync.onState('offline');
    });
    expect(screen.getByText('Reconnect to open this canvas.')).toBeVisible();
    expect(screen.queryByTestId('canvas-elements')).toBeNull();

    act(() => {
      sync.doc.getMap<CanvasElement>('elements').set('stored', element('stored'));
      sync.onLocalCopy?.();
    });
    expect(await screen.findByTestId('canvas-elements')).toHaveTextContent('stored');
    expect(screen.getByText('Reconnect to edit this canvas.')).toBeVisible();
    expect(currentCanvasProps().readOnly).toBe(true);
    act(() => {
      currentCanvasProps().onChange([element('lost-edit')]);
    });
    expect(sync.doc.getMap('elements').has('lost-edit')).toBe(false);

    act(() => {
      sync.onState('live');
    });
    expect(currentCanvasProps().readOnly).toBe(true);
    act(() => sync.onInitialSync?.());
    expect(currentCanvasProps().readOnly).toBe(false);
    act(() => {
      sync.onState('offline');
    });
    expect(currentCanvasProps().readOnly).toBe(true);
  });

  it.each([
    ['populated', true],
    ['empty', false],
  ])(
    'captures a %s first sync before later collaboration changes arrive',
    async (_name, populated) => {
      render(
        <MemoryRouter>
          <CanvasEditor itemId="10000000-0000-4000-8000-000000000001" />
        </MemoryRouter>,
      );
      await screen.findByTestId('canvas-elements');
      const sync = canvasHarness.syncStarted.mock.lastCall?.[0];
      if (sync === undefined) throw new Error('Collab did not start.');
      const map = sync.doc.getMap<CanvasElement>('elements');
      act(() => {
        if (populated) map.set('first', element('first'));
        sync.onInitialSync?.();
        map.set('later', element('later'));
        sync.onInitialSync?.();
      });
      expect(currentCanvasProps().initialFitElementIds).toEqual(populated ? ['first'] : []);
      expect(screen.getByTestId('canvas-elements')).toHaveTextContent('later');
    },
  );

  it('replaces the Y.Doc when the item changes instead of carrying the old scene across', async () => {
    const view = render(
      <MemoryRouter>
        <CanvasEditor itemId="10000000-0000-4000-8000-000000000001" />
      </MemoryRouter>,
    );
    await screen.findByTestId('canvas-elements');
    receiveCurrentBody();
    const firstAwareness = currentCanvasProps().awareness;

    act(() => {
      currentCanvasProps().onChange([element('from-first-canvas')]);
    });
    expect(await screen.findByTestId('canvas-elements')).toHaveTextContent('from-first-canvas');

    view.rerender(
      <MemoryRouter>
        <CanvasEditor itemId="20000000-0000-4000-8000-000000000002" />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('canvas-elements')).toBeEmptyDOMElement();
    });
    expect(currentCanvasProps().awareness).not.toBe(firstAwareness);
    expect(canvasHarness.destroyed).toHaveBeenCalledOnce();
  });

  it('does not rerender the editor for an unchanged Excalidraw scene callback', async () => {
    render(
      <MemoryRouter>
        <CanvasEditor itemId="10000000-0000-4000-8000-000000000001" />
      </MemoryRouter>,
    );
    receiveCurrentBody();
    const first = element('drawn-shape');

    act(() => {
      currentCanvasProps().onChange([first]);
    });
    await waitFor(() => {
      expect(screen.getByTestId('canvas-elements')).toHaveTextContent('drawn-shape');
    });
    const rendersAfterChange = canvasHarness.rendered.mock.calls.length;

    act(() => {
      currentCanvasProps().onChange([first]);
    });

    expect(canvasHarness.rendered).toHaveBeenCalledTimes(rendersAfterChange);
  });

  it('starts phones in contents and preserves the live scene when switching presentation', async () => {
    stubViewport(280);
    render(
      <MemoryRouter>
        <CanvasEditor itemId="10000000-0000-4000-8000-000000000001" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('searchbox', { name: 'Find in canvas' })).toBeInTheDocument();
    expect(canvasHarness.props).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Spatial canvas' }));
    await screen.findByTestId('canvas-elements');
    receiveCurrentBody();
    const firstAwareness = currentCanvasProps().awareness;
    const spatialElement = screen.getByTestId('canvas-elements');
    act(() => {
      currentCanvasProps().onChange([
        { id: 'text', type: 'text', text: 'A phone canvas note', version: 1, versionNonce: 1 },
      ]);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Contents' }));
    expect(screen.getByText('A phone canvas note')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Spatial canvas' }));
    expect(await screen.findByTestId('canvas-elements')).toBe(spatialElement);
    expect(spatialElement).toHaveTextContent('text');
    expect(currentCanvasProps().awareness).toBe(firstAwareness);
    expect(canvasHarness.destroyed).not.toHaveBeenCalled();
  });
});

it('keeps canvas presence alive through effect replay and retires it on unmount', async () => {
  const view = render(
    <StrictMode>
      <MemoryRouter>
        <CanvasEditor itemId="canvas" />
      </MemoryRouter>
    </StrictMode>,
  );
  const sync = activeSync();
  if (!sync.awareness) throw new Error('Expected a connected canvas');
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
