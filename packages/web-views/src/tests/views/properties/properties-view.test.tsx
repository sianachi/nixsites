import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, item, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { StatusLine, UndoProvider } from '@nix/ui';
import { PropertiesView } from '../../../properties-view/properties-view';

const SCHEMA = schemaOf(property('done', 'Done', 'checkbox'), property('owner', 'Owner', 'text'));
const view = aView({ kind: 'properties' });

describe('PropertiesView', () => {
  it('saves an edit to that subitem through the container', async () => {
    const setProperties = vi.fn(() => Promise.resolve(null));
    renderAt(
      <PropertiesView
        container={aContainer({
          schema: SCHEMA,
          children: [item('a', 'Alpha', 1), item('b', 'Bravo', 2)],
          setProperties,
        })}
        view={view}
        onOpen={vi.fn()}
      />,
    );
    const bravoDone = screen.getAllByRole('checkbox', { name: 'Done' })[1];
    if (!bravoDone) throw new Error('Bravo should have a Done checkbox.');
    await userEvent.click(bravoDone);
    await waitFor(() => {
      expect(setProperties).toHaveBeenCalledWith('b', { done: true });
    });
  });

  it('opens the subitem from its title', async () => {
    const onOpen = vi.fn();
    renderAt(
      <PropertiesView
        container={aContainer({ schema: SCHEMA, children: [item('a', 'Alpha', 1)] })}
        view={view}
        onOpen={onOpen}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    expect(onOpen).toHaveBeenCalledWith('a');
  });

  it('says there is nothing here when there are no subitems', () => {
    renderAt(
      <PropertiesView container={aContainer({ schema: SCHEMA })} view={view} onOpen={vi.fn()} />,
    );
    expect(screen.getByText('No subitems yet')).toBeVisible();
  });

  it('reports what it shows and offers a select box on each card', async () => {
    const toggle = vi.fn();
    const show = vi.fn();
    renderAt(
      <ItemSelectionContext.Provider
        value={{
          selected: new Set(['b']),
          toggle,
          capabilities: { select: true, move: true, rename: false, delete: true, drag: null },
          shown: [],
          show,
          setTrayActions: vi.fn(),
        }}
      >
        <PropertiesView
          container={aContainer({
            schema: SCHEMA,
            children: [item('a', 'Alpha', 1), item('b', 'Bravo', 2)],
          })}
          view={view}
          onOpen={vi.fn()}
        />
      </ItemSelectionContext.Provider>,
    );
    await waitFor(() => {
      expect(show).toHaveBeenCalledWith(['a', 'b']);
    });
    expect(screen.getByRole('checkbox', { name: 'Select Bravo' })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    expect(toggle).toHaveBeenCalledWith('a', [], false);
  });
});

function nth(list: readonly HTMLElement[], index: number): HTMLElement {
  const found = list[index];
  if (!found) throw new Error(`No element at ${String(index)}.`);
  return found;
}

describe('PropertiesView enrichments', () => {
  const kids = [
    { ...item('a', 'Alpha', 1), properties: { owner: 'Ada' } },
    { ...item('b', 'Bravo', 2), properties: {} },
  ];
  const mount = (setProperties = vi.fn(() => Promise.resolve(null))) =>
    renderAt(
      <UndoProvider>
        <StatusLine />
        <PropertiesView
          container={aContainer({ schema: SCHEMA, children: kids, setProperties })}
          view={aView({ kind: 'properties', id: 'pv-test' })}
          onOpen={vi.fn()}
        />
      </UndoProvider>,
    );

  it('shows how filled in each card is', () => {
    mount();
    expect(screen.getByText('1 of 2 filled')).toBeVisible();
    expect(screen.getByText('0 of 2 filled')).toBeVisible();
  });

  it('hides empty fields behind chips that bring one back and focus it, and remembers the switch', async () => {
    window.localStorage.clear();
    const { unmount } = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Hide empty fields' }));
    expect(screen.queryByRole('checkbox', { name: 'Done' })).toBeNull();
    await userEvent.click(nth(screen.getAllByRole('button', { name: '+ Done' }), 0));
    expect(screen.getAllByRole('checkbox', { name: 'Done' })).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: 'Done' })).toHaveFocus();
    unmount();
    mount();
    expect(screen.getByRole('button', { name: 'Hide empty fields' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('walks one card at a time', async () => {
    window.localStorage.clear();
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'One at a time' }));
    expect(screen.getByText('1 of 2')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Bravo' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2 of 2')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Bravo' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('puts a field edit on the undo history that restores only that field', async () => {
    window.localStorage.clear();
    const setProperties = vi.fn(() => Promise.resolve(null));
    mount(setProperties);
    await userEvent.click(nth(screen.getAllByRole('checkbox', { name: 'Done' }), 1));
    await waitFor(() => {
      expect(setProperties).toHaveBeenCalledWith('b', { done: true });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(setProperties).toHaveBeenLastCalledWith('b', { done: null });
    });
  });
});
