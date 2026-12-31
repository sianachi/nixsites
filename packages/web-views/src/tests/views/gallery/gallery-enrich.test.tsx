import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi, afterEach, describe, expect, it } from 'vitest';

import { useState, type ReactNode } from 'react';
import { ItemSelectionContext } from '@nix/web-collections/core/item-selection-context';
import { renderAt } from '@nix/web-editor/testing/render-with-router';
import { aView, itemOf, schemaOf } from '@nix/web-collections/testing/view-fixture';
import { aContainer, views } from '@nix/web-collections/testing/container-fixture';
import type { Item, PropertyDefinition, View } from '@nix/web-collections/core/container-model';
import { StatusLine, UndoProvider } from '@nix/ui';
import { GalleryView } from '../../../gallery/gallery-view';
import type { ContainerData } from '@nix/web-collections/core/use-container';

vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: 'a1000000-0000-4000-8000-000000000001' }),
  useOptionalWorkspace: () => ({ workspaceId: 'a1000000-0000-4000-8000-000000000001' }),
}));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => ({ execute: vi.fn(() => Promise.resolve({})) }),
  useOptionalApiClient: () => null,
}));

afterEach(() => {
  localStorage.clear();
});

const STATUS: PropertyDefinition = {
  key: 'status',
  label: 'Status',
  type: 'select',
  options: ['Todo', 'Done'],
  required: false,
};
const OWNER: PropertyDefinition = {
  key: 'owner',
  label: 'Owner',
  type: 'text',
  options: [],
  required: false,
};
const COVER: PropertyDefinition = {
  key: 'cover',
  label: 'Cover',
  type: 'image',
  options: [],
  required: false,
};

const ITEMS: readonly Item[] = [
  itemOf({ id: 'a', title: 'Alpha', seq: 1, properties: { status: 'Todo', owner: 'Ada' } }),
  itemOf({ id: 'b', title: 'Beta', seq: 2, properties: { status: 'Done', owner: 'Grace' } }),
  itemOf({ id: 'c', title: 'Gamma', seq: 3, properties: { status: 'Todo' } }),
];

const VIEW_ID = 'v1000000-0000-4000-8000-000000000001';

function viewOf(overrides: Partial<View> = {}): View {
  return aView({
    id: VIEW_ID,
    name: 'Cards',
    kind: 'gallery',
    columns: ['status', 'owner'],
    ...overrides,
  });
}

function mount(
  options: {
    view?: View;
    items?: readonly Item[];
    setViews?: ContainerData['setViews'];
    onOpen?: (id: string) => void;
  } = {},
) {
  const view = options.view ?? viewOf();
  const container = aContainer({
    schema: schemaOf(STATUS, OWNER, COVER),
    views: views([view]),
    children: [...(options.items ?? ITEMS)],
    setViews: options.setViews ?? (() => Promise.resolve(null)),
  });
  return renderAt(
    <UndoProvider>
      <GalleryView container={container} view={view} onOpen={options.onOpen ?? (() => undefined)} />
      <StatusLine />
    </UndoProvider>,
  );
}

const titleButton = (title: string): HTMLElement =>
  within(screen.getByRole('heading', { name: title })).getByRole('button');

it('restores only saved status edits and keeps a failed Undo available', async () => {
  const user = userEvent.setup();
  const save = vi
    .fn<ContainerData['setPropertiesMany']>()
    .mockResolvedValueOnce({ saved: 1, refused: [{ itemId: 'c', label: 'Gamma', reason: 'Gone' }] })
    .mockResolvedValueOnce({
      saved: 0,
      refused: [{ itemId: null, label: 'Selection', reason: 'Offline' }],
    })
    .mockResolvedValueOnce({ saved: 1, refused: [] });
  const container = aContainer({
    schema: schemaOf(STATUS, OWNER),
    children: [...ITEMS],
    setPropertiesMany: save,
  });
  const view = viewOf();
  function Selected(): ReactNode {
    const [tray, setTrayActions] = useState<ReactNode>(null);
    return (
      <ItemSelectionContext.Provider
        value={{
          selected: new Set(['a', 'b', 'c']),
          toggle: vi.fn(),
          capabilities: { select: true, move: true, rename: true, delete: true, drag: 'parent' },
          shown: ['a', 'b', 'c'],
          show: vi.fn(),
          setTrayActions,
        }}
      >
        <GalleryView container={container} view={view} onOpen={vi.fn()} />
        {tray}
      </ItemSelectionContext.Provider>
    );
  }
  renderAt(
    <UndoProvider>
      <Selected />
      <StatusLine />
    </UndoProvider>,
  );
  await user.selectOptions(
    await screen.findByRole('combobox', { name: 'Set status of the selected cards' }),
    'Done',
  );
  expect(save.mock.calls[0]?.[0].map((row) => row.itemId)).toEqual(['a', 'c']);
  await user.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('Offline')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Retry Undo' }));
  for (const attempt of save.mock.calls.slice(1))
    expect(attempt[0]).toEqual([{ itemId: 'a', label: 'Alpha', properties: { status: 'Todo' } }]);
  expect(save).toHaveBeenCalledTimes(3);
});

describe('card size in the toolbar', () => {
  it('saves the chosen size on the view and puts the change on the undo history', async () => {
    const user = userEvent.setup();
    const setViews = vi.fn(() => Promise.resolve(null));
    mount({ setViews });

    await user.click(
      within(screen.getByRole('group', { name: 'Card size' })).getByRole('button', {
        name: 'Large',
      }),
    );

    await waitFor(() => {
      expect(setViews).toHaveBeenCalledWith([
        expect.objectContaining({ id: VIEW_ID, cardSize: 'large' }),
      ]);
    });
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(setViews).toHaveBeenLastCalledWith([
        expect.objectContaining({ id: VIEW_ID, cardSize: null }),
      ]);
    });
  });
});

describe('quick look', () => {
  it('previews a card with its fields, steps with Next and returns focus to the card on Escape', async () => {
    const user = userEvent.setup();
    mount();

    await user.click(screen.getByRole('button', { name: 'Preview Alpha' }));
    const dialog = screen.getByRole('dialog', { name: 'Alpha' });
    expect(within(dialog).getByText('Ada')).toBeInTheDocument();
    expect(within(dialog).getByText('1 of 3')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Next card' }));
    expect(screen.getByRole('dialog', { name: 'Beta' })).toBeInTheDocument();

    // Escape reaches the dialog as the platform's cancel event.
    fireEvent(
      screen.getByRole('dialog', { name: 'Beta' }),
      new Event('cancel', { cancelable: true }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(titleButton('Beta')).toHaveFocus();
    });
  });

  it('opens on Space from a focused card instead of opening the item', () => {
    const onOpen = vi.fn();
    mount({ onOpen });

    titleButton('Gamma').focus();
    fireEvent.keyDown(titleButton('Gamma'), { key: ' ' });

    expect(screen.getByRole('dialog', { name: 'Gamma' })).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('group by', () => {
  it('saves the chosen field on the view', async () => {
    const user = userEvent.setup();
    const setViews = vi.fn(() => Promise.resolve(null));
    mount({ setViews });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'status');

    await waitFor(() => {
      expect(setViews).toHaveBeenCalledWith([expect.objectContaining({ groupBy: 'status' })]);
    });
  });

  it('draws headings with counts and keeps a collapsed group collapsed after a remount', async () => {
    const user = userEvent.setup();
    const first = mount({ view: viewOf({ groupBy: 'status' }) });

    expect(screen.getByRole('button', { name: 'Todo · 2' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Done · 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Todo · 2' }));
    expect(screen.queryByRole('heading', { name: 'Alpha' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Beta' })).toBeInTheDocument();

    first.unmount();
    mount({ view: viewOf({ groupBy: 'status' }) });
    expect(screen.getByRole('button', { name: 'Todo · 2' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('heading', { name: 'Alpha' })).not.toBeInTheDocument();
  });
});

describe('keyboard movement and the count line', () => {
  it('moves focus between cards with arrows, Home and End', async () => {
    mount();
    titleButton('Alpha').focus();

    await userEvent.keyboard('{ArrowRight}');
    expect(titleButton('Beta')).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(titleButton('Gamma')).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(titleButton('Alpha')).toHaveFocus();
  });

  it('moves down to the card below by position', () => {
    mount();
    const rect = (left: number, top: number): DOMRect =>
      ({ left, top, width: 100, height: 50, right: left + 100, bottom: top + 50 }) as DOMRect;
    // Alpha and Beta share a row; Gamma sits under Beta.
    vi.spyOn(titleButton('Alpha'), 'getBoundingClientRect').mockReturnValue(rect(0, 0));
    vi.spyOn(titleButton('Beta'), 'getBoundingClientRect').mockReturnValue(rect(120, 0));
    vi.spyOn(titleButton('Gamma'), 'getBoundingClientRect').mockReturnValue(rect(120, 80));
    titleButton('Beta').focus();

    fireEvent.keyDown(titleButton('Beta'), { key: 'ArrowDown' });

    expect(titleButton('Gamma')).toHaveFocus();
  });

  it('says how many cards are shown', () => {
    mount();
    expect(screen.getByText(/3 cards/)).toBeInTheDocument();
  });
});

describe('a cover that failed to load', () => {
  it('can be tried again without changing the address', () => {
    const items = [
      itemOf({
        id: 'p',
        title: 'Plan',
        properties: { cover: 'https://images.example.test/x.jpg' },
      }),
    ];
    mount({ view: viewOf({ coverProperty: 'cover' }), items });

    const picture = within(
      screen.getByRole('heading', { name: 'Plan' }).closest('li') as HTMLElement,
    ).getByRole('presentation', { hidden: true });
    fireEvent.error(picture);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });
});
