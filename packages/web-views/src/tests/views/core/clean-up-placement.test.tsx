import { screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { ContainerView, ViewToolSlot } from '../../../core/container-view';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { item } from '@nix/web-foundation/testing/api-stub';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { aView } from '@nix/web-collections/testing/view-fixture';

// The control itself is covered in clean-up-titles.test.tsx; here only where the view puts it.
vi.mock('../../../core/clean-up-titles', () => ({
  CleanUpTitles: () => <button type="button">Clean up titles</button>,
}));

beforeEach(() => {
  stubViewport(true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

const container = aContainer({
  children: [item({ id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', title: 'First' })],
});

it('puts Clean up titles in the view’s own tools row, once, not in a row of its own', () => {
  renderAt(<ContainerView container={container} view={aView({ kind: 'list' })} onOpen={vi.fn()} />);
  const controls = screen.getAllByRole('button', { name: 'Clean up titles' });
  expect(controls).toHaveLength(1);
  expect(controls[0]?.parentElement).toBe(
    screen.getByRole('searchbox', { name: 'Search this view' }).parentElement,
  );
});

it('puts it in the screen’s tools row when the screen draws the tools there', () => {
  const slot = document.createElement('span');
  slot.dataset.testid = 'row';
  document.body.append(slot);
  const { container: body } = renderAt(
    <ViewToolSlot value={slot}>
      <ContainerView
        container={container}
        view={aView({ kind: 'list' })}
        onOpen={vi.fn()}
        toolsInRow
      />
    </ViewToolSlot>,
  );
  const controls = screen.getAllByRole('button', { name: 'Clean up titles' });
  expect(controls).toHaveLength(1);
  expect(controls[0]?.parentElement).toBe(slot);
  expect(body.contains(controls[0] ?? null)).toBe(false);
  slot.remove();
});

it('keeps an embedded view’s control out of the screen’s row', () => {
  const slot = document.createElement('span');
  document.body.append(slot);
  renderAt(
    <ViewToolSlot value={slot}>
      <ContainerView container={container} view={aView({ kind: 'list' })} onOpen={vi.fn()} />
    </ViewToolSlot>,
  );
  expect(slot).toBeEmptyDOMElement();
  expect(screen.getAllByRole('button', { name: 'Clean up titles' })).toHaveLength(1);
  slot.remove();
});
