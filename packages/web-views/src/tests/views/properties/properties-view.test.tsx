import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, item, property, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { aContainer } from '@nix/web-collections/testing/container-fixture';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { PropertiesView } from '../../../properties-view/properties-view';

const SCHEMA = schemaOf(property('done', 'Done', 'checkbox'), property('owner', 'Owner', 'text'));
const view = aView({ kind: 'properties' });

describe('PropertiesView', () => {
  it('draws one card per subitem with its title and every property', () => {
    renderAt(
      <PropertiesView
        container={aContainer({
          schema: SCHEMA,
          children: [item('a', 'Alpha', 1, { owner: 'Ada' }), item('b', 'Bravo', 2)],
        })}
        view={view}
        onOpen={vi.fn()}
      />,
    );
    const cards = screen.getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    const [alpha, bravo] = cards;
    if (!alpha || !bravo) throw new Error('Both subitem cards should be listed.');
    expect(within(alpha).getByRole('button', { name: 'Alpha' })).toBeVisible();
    expect(within(alpha).getByLabelText('Owner')).toHaveValue('Ada');
    expect(within(bravo).getByRole('checkbox', { name: 'Done' })).toBeVisible();
  });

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
