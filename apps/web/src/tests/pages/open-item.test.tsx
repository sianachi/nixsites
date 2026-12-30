import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from '../../app';
import { item, stubCoreApi, STUB_AI_ON } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';

/**
 * One item, open - and the claim that there is only one kind of it.
 *
 * The application used to fork here: a folder opened into its views and could not hold a document,
 * a note opened into an editor and could not hold anything. Neither restriction was ever in the
 * schema. What these tests hold is that the fork is gone and that its absence did not cost the
 * plain case anything - a note nobody has configured still opens straight into its body.
 */

beforeEach(() => {
  signedIn();
});

const NOTES = item({
  id: '2a2a2a2a-2222-4222-8222-2a2a2a2a2a2a',
  title: 'Roadmap',
  hasChildren: true,
  // Comments are off until an item switches them on.
  settings: {
    comments: true,
    suggesting: false,
    reviewStates: false,
    fullWidth: false,
    withholdFromPets: false,
  },
});

const CHILD = item({
  id: '2b2b2b2b-2222-4222-8222-2b2b2b2b2b2b',
  title: 'Q1',
  parentId: NOTES.id,
});

const BOARD = {
  id: 'by-status',
  name: 'By status',
  kind: 'list',
  columns: [],
  groupBy: null,
  groupOrder: [],
  dateProperty: null,
  sortBy: null,
  sortDescending: false,
  mode: null,
  coverProperty: null,
  endDateProperty: null,
  cardSize: null,
  layout: null,
};

describe('a message', () => {
  it('names its body Chat, not Document', async () => {
    const message = item({
      id: '2c2c2c2c-2222-4222-8222-2c2c2c2c2c2c',
      title: 'Hello',
      type: 'message',
    });
    stubCoreApi({ items: [message] });
    renderAt(<App />, `/?item=${message.id}`);

    const views = within(await screen.findByRole('navigation', { name: 'Views' }));
    expect(views.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-current', 'page');
    expect(views.queryByRole('button', { name: 'Document' })).not.toBeInTheDocument();
  });
});

describe('an artifact', () => {
  it('names its body Artifact, not Document', async () => {
    const artifact = item({
      id: '3d3d3d3d-3333-4333-8333-3d3d3d3d3d3d',
      title: 'List',
      type: 'artifact',
    });
    stubCoreApi({ items: [artifact] });
    renderAt(<App />, `/?item=${artifact.id}`);

    const views = within(await screen.findByRole('navigation', { name: 'Views' }));
    expect(views.getByRole('button', { name: 'Artifact' })).toHaveAttribute('aria-current', 'page');
    expect(views.queryByRole('button', { name: 'Document' })).not.toBeInTheDocument();
  });
});

describe('an item nobody has configured', () => {
  it('keeps Comments, review and catch-up in the same settings dialog', async () => {
    stubCoreApi({ items: [NOTES, CHILD] });
    renderAt(<App />, `/?item=${NOTES.id}`);

    // The editor is what is on screen.
    expect(await screen.findByRole('textbox', { name: /note title/i })).toHaveValue('Roadmap');

    const views = within(await screen.findByRole('navigation', { name: 'Views' }));
    expect(views.getByRole('button', { name: 'Document' })).toHaveAttribute('aria-current', 'page');
    expect(views.queryByRole('button', { name: 'Comments' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Item settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Item settings' });
    const settings = within(dialog);
    await userEvent.click(settings.getByRole('button', { name: 'Comments' }));
    expect(await settings.findByRole('textbox', { name: 'New comment' })).toBeVisible();
    for (const name of ['Review & share', 'Catch up', 'Comments']) {
      await userEvent.click(settings.getByRole('button', { name }));
      expect(settings.getByRole('button', { name })).toHaveAttribute('aria-current', 'true');
      expect(screen.getByRole('dialog', { name: 'Item settings' })).toBe(dialog);
    }
    await userEvent.click(settings.getByRole('button', { name: 'Back to item settings' }));
    expect(settings.getByRole('button', { name: 'Fields' })).toBeVisible();
  });

  it('offers its own properties and views to configure, even so', async () => {
    stubCoreApi({ items: [NOTES, CHILD] });
    renderAt(<App />, `/?item=${NOTES.id}`);

    // This is the unification's point: a note is a container the moment somebody wants it to be,
    // and it does not have to be converted into something else first. One control now rather than
    // two, because the panel it opens holds both - and "Properties" used to name two different
    // things, which is the collision the rename settles.
    expect(await screen.findByRole('button', { name: /settings/i })).toBeVisible();
  });

  it('offers no Ask companion button while AI is not configured', async () => {
    stubCoreApi({ items: [NOTES, CHILD] });
    renderAt(<App />, `/?item=${NOTES.id}`);

    await screen.findByRole('button', { name: 'Item settings' });
    expect(screen.queryByRole('button', { name: 'Ask companion' })).not.toBeInTheDocument();
  });

  it('keeps note chat and Item settings beside the title and focused commands in Item actions', async () => {
    stubCoreApi({ items: [NOTES, CHILD], petSettings: STUB_AI_ON });
    renderAt(<App />, `/?item=${NOTES.id}`);

    await screen.findByRole('button', { name: 'Ask companion' });
    const actions = screen.getByRole('button', { name: 'Item actions' });
    const controls = actions.parentElement;
    if (controls === null) throw new Error('The item actions control must sit in a group');
    expect(
      within(controls)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(['Ask companion', 'Item settings', 'Item actions']);

    await userEvent.click(actions);
    expect(screen.queryByRole('menuitem', { name: 'Ask companion' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Bookmark' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: 'Hide children in tree' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Export' })).toBeVisible();
  });

  it('keeps import and export in the item menu without library actions', async () => {
    stubCoreApi({ items: [NOTES, CHILD] });
    renderAt(
      <StrictMode>
        <App />
      </StrictMode>,
      `/?item=${NOTES.id}`,
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Item actions' }));
    expect(screen.getByRole('menuitem', { name: 'Export' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Apply template' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Save as template' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Import' })).toBeVisible();
  });
});

describe('an item with views', () => {
  it('renders a beside companion with an adjustable splitter', async () => {
    const user = userEvent.setup();
    const primary = {
      ...BOARD,
      id: 'primary',
      name: 'Primary',
      companionViewId: 'companion',
      companionPlacement: 'beside',
    };
    const companion = { ...BOARD, id: 'companion', name: 'Companion' };
    stubCoreApi({
      items: [NOTES, CHILD],
      views: { [NOTES.id]: { views: [primary, companion], default: 'primary' } },
    });
    renderAt(<App />, `/?item=${NOTES.id}`);

    const primarySlot = await screen.findByRole('region', { name: 'Primary' });
    const companionSlot = screen.getByRole('region', { name: 'Companion' });
    const composition = primarySlot.parentElement;

    expect(composition).toHaveClass('flex', 'min-h-full', 'flex-row');
    expect(primarySlot).toHaveClass('min-h-0', 'min-w-0');
    expect(companionSlot).toHaveClass('min-h-0', 'min-w-0');

    const splitter = screen.getByRole('separator', { name: 'Resize Primary and Companion' });
    expect(splitter).toHaveAttribute('aria-orientation', 'vertical');
    expect(splitter).toHaveAttribute('aria-valuenow', '50');
    splitter.focus();
    await user.keyboard('{ArrowRight}');
    expect(splitter).toHaveAttribute('aria-valuenow', '51');
  });

  it('gives below companions an adjustable stacked split', async () => {
    const primary = {
      ...BOARD,
      id: 'primary',
      name: 'Primary',
      companionViewId: 'companion',
      companionPlacement: 'below',
    };
    const companion = { ...BOARD, id: 'companion', name: 'Companion' };
    stubCoreApi({
      items: [NOTES, CHILD],
      views: { [NOTES.id]: { views: [primary, companion], default: 'primary' } },
    });
    renderAt(<App />, `/?item=${NOTES.id}`);

    const primarySlot = await screen.findByRole('region', { name: 'Primary' });
    expect(primarySlot.parentElement).toHaveClass('flex', 'min-h-full', 'flex-col');
    expect(screen.getByRole('separator', { name: 'Resize Primary and Companion' })).toHaveAttribute(
      'aria-orientation',
      'horizontal',
    );
    expect(screen.getByRole('region', { name: 'Companion' })).toHaveClass('min-h-0', 'min-w-0');
  });

  it('offers its document alongside them', async () => {
    stubCoreApi({
      items: [NOTES, CHILD],
      views: { [NOTES.id]: { views: [BOARD], default: 'document' } },
    });
    renderAt(<App />, `/?item=${NOTES.id}`);

    const switcher = await screen.findByRole('navigation', { name: /views/i });

    expect(within(switcher).getByRole('button', { name: 'Document' })).toBeVisible();
    expect(await within(switcher).findByRole('button', { name: 'By status' })).toBeVisible();
  });

  it('opens on the one it says it opens on', async () => {
    stubCoreApi({
      items: [NOTES, CHILD],
      views: { [NOTES.id]: { views: [BOARD], default: 'by-status' } },
    });
    renderAt(<App />, `/?item=${NOTES.id}`);

    const switcher = await screen.findByRole('navigation', { name: /views/i });

    await waitFor(() => {
      expect(within(switcher).getByRole('button', { name: 'By status' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });

    // Its children, not its body.
    expect(await screen.findByText('Q1')).toBeVisible();
  });

  it('goes back to the body when the document is chosen', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      items: [NOTES, CHILD],
      views: { [NOTES.id]: { views: [BOARD], default: 'by-status' } },
    });
    renderAt(<App />, `/?item=${NOTES.id}`);

    const switcher = await screen.findByRole('navigation', { name: /views/i });
    await user.click(within(switcher).getByRole('button', { name: 'Document' }));

    await waitFor(() => {
      expect(within(switcher).getByRole('button', { name: 'Document' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });
  });

  it('opens on its body when the stored default names a view it no longer has', async () => {
    stubCoreApi({
      items: [NOTES, CHILD],
      views: { [NOTES.id]: { views: [BOARD], default: 'deleted-one' } },
    });
    renderAt(<App />, `/?item=${NOTES.id}`);

    const switcher = await screen.findByRole('navigation', { name: /views/i });

    // The body, rather than whichever view happens to be first. Promoting a survivor would mean
    // deleting one view silently changed what the item opens as.
    await waitFor(() => {
      expect(within(switcher).getByRole('button', { name: 'Document' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });
  });
});
