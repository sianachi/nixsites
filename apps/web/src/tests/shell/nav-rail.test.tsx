import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as importRun from '@nix/web-workspaces/import/import-run';
import {
  item,
  STUB_WORKSPACE,
  stubCoreApi,
  type StubWorkspace,
} from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { App } from '../../app';

/**
 * The navigation rail: the workspace-level destinations, Notes among them.
 *
 * Driven through the whole application rather than the component in isolation, because half of
 * what the rail promises is only true in a router - which link the URL makes current, and what
 * following one does to the address. The rail's own keyboard contract is asserted here too, on
 * the real controls, since a roving tabindex is a claim about the document's tab order and
 * nothing short of tabbing through it checks that.
 */
beforeEach(() => {
  signedIn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const NOTE = item({
  id: '1e1e1e1e-1111-4111-8111-1e1e1e1e1e1e',
  title: 'Acquisition memo',
});

function rail(): HTMLElement {
  return screen.getByRole('navigation', { name: /destinations/i });
}

async function fullRailOnCalendar(): Promise<HTMLElement> {
  // Calendar can render before the saved shortcuts arrive. Graph belongs to the full preset.
  await screen.findByRole('heading', { name: 'Calendar' });
  await screen.findByRole('link', { name: 'Graph' });
  return within(rail()).getByRole('link', { name: 'Graph' });
}

describe('the navigation rail', () => {
  it('drags shortcuts directly and lets Pinned move above them without moving the note', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      items: [NOTE],
      bookmarks: [
        {
          itemId: '2e2e2e2e-2222-4222-8222-2e2e2e2e2e2e',
          title: 'Nested note',
          type: 'note',
          workspaceId: STUB_WORKSPACE.id,
          keptAt: '2026-01-01T00:00:00Z',
        },
      ],
    });
    renderAt(<App />, '/');
    const pinned = await screen.findByRole('list', { name: 'Pinned' });
    const shortcuts = screen.getByRole('list', { name: 'Workspace shortcuts' });
    const home = within(shortcuts).getByRole('link', { name: 'Homebase' });
    const day = within(shortcuts).getByRole('link', { name: 'My Day' });
    const dataTransfer = { setData: vi.fn(), types: ['application/x-nix-shortcut'] };
    fireEvent.dragStart(home, { dataTransfer });
    fireEvent.dragOver(day, { dataTransfer });
    fireEvent.drop(day, { dataTransfer });
    expect(within(shortcuts).getAllByRole('link')[0]).toBe(day);
    await user.click(screen.getByRole('button', { name: 'Arrange sidebar' }));
    await user.click(screen.getByRole('button', { name: 'Move Pinned up' }));
    await user.click(screen.getByRole('button', { name: 'Save order' }));
    expect(
      pinned.compareDocumentPosition(shortcuts) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(pinned).getByRole('button', { name: 'Nested note' })).toBeVisible();
    expect(within(shortcuts).getAllByRole('link')[0]).toBe(day);
  });

  it('saves section and shortcut order for this workspace, supports cancelling changes and restores defaults', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    const first = renderAt(<App />, '/');
    const click = async (name: string): Promise<void> => {
      await user.click(await screen.findByRole('button', { name }));
    };
    const list = (): HTMLElement => screen.getByRole('list', { name: 'Workspace shortcuts' });
    const firstLink = (): HTMLElement | undefined => within(list()).getAllByRole('link')[0];
    await click('Arrange sidebar');
    await click('Move Explorer up');
    await click('Move Explorer up');
    await click('Move My Day up');
    await click('Save order');
    expect(firstLink()).toHaveTextContent('My Day');
    expect(
      screen.getByRole('list', { name: 'Items' }).compareDocumentPosition(list()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    first.unmount();
    renderAt(<App />, '/');
    await screen.findByRole('list', { name: 'Workspace shortcuts' });
    expect(firstLink()).toHaveTextContent('My Day');
    await click('Arrange sidebar');
    await click('Reset order');
    await click('Cancel');
    expect(firstLink()).toHaveTextContent('My Day');
    await click('Arrange sidebar');
    await click('Reset order');
    await click('Save order');
    expect(firstLink()).toHaveTextContent('Homebase');
    expect(
      list().compareDocumentPosition(screen.getByRole('list', { name: 'Items' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps Calendar current and roves through the filtered rail without Daily notes', async () => {
    const user = userEvent.setup();
    const shared: StubWorkspace = {
      ...STUB_WORKSPACE,
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Shared research',
      kind: 'shared',
      canUseDailyNotes: false,
    };
    stubCoreApi({
      workspaces: [STUB_WORKSPACE, shared],
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />, `/w/${shared.id}/calendar`);

    const graph = await fullRailOnCalendar();

    const calendar = within(rail()).getByRole('link', { name: 'Calendar' });
    expect(calendar).toHaveAttribute('aria-current', 'page');
    expect(calendar).toHaveAttribute('tabindex', '0');
    expect(graph).not.toHaveAttribute('aria-current');

    calendar.focus();
    await user.keyboard('{ArrowDown}');
    expect(within(rail()).getByRole('link', { name: 'Habits' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(graph).toHaveFocus();
  });

  it('costs one Tab press to enter and one to leave, however many destinations it holds', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />, '/calendar');

    const graph = await fullRailOnCalendar();

    const notes = within(rail()).getByRole('link', { name: 'Homebase' });
    const calendar = within(rail()).getByRole('link', { name: 'Calendar' });
    const bookmarks = within(rail()).getByRole('link', { name: 'Bookmarks' });
    const templates = within(rail()).getByRole('link', { name: 'Templates' });
    const queries = within(rail()).getByRole('button', { name: 'Smart lists' });
    const attachments = within(rail()).getByRole('link', { name: 'Attachments' });
    const trash = within(rail()).getByRole('link', { name: 'Trash' });
    const importControl = within(rail()).getByRole('button', { name: 'Import' });
    const settings = within(rail()).getByRole('link', { name: 'Settings' });

    // Only the entry point is in the tab order; the others are reachable by arrow key alone.
    expect(notes).toHaveAttribute('tabindex', '-1');
    expect(calendar).toHaveAttribute('tabindex', '0');
    expect(graph).toHaveAttribute('tabindex', '-1');
    expect(bookmarks).toHaveAttribute('tabindex', '-1');
    expect(templates).toHaveAttribute('tabindex', '-1');
    expect(queries).toHaveAttribute('tabindex', '-1');
    expect(attachments).toHaveAttribute('tabindex', '-1');
    expect(trash).toHaveAttribute('tabindex', '-1');
    expect(importControl).toHaveAttribute('tabindex', '-1');
    expect(settings).toHaveAttribute('tabindex', '-1');

    // In an expanded sidebar, the destination group is between search and the tree.
    screen.getByRole('searchbox', { name: 'Search Explorer' }).focus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Arrange sidebar' })).toHaveFocus();
    await user.tab();
    expect(calendar).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'New note in Explorer' })).toHaveFocus();
  });

  it('moves between destinations with the arrow keys, and stops at the ends', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />, '/calendar');

    const graph = await fullRailOnCalendar();

    const notes = within(rail()).getByRole('link', { name: 'Homebase' });
    const daily = within(rail()).getByRole('link', { name: 'Daily notes' });
    const calendar = within(rail()).getByRole('link', { name: 'Calendar' });
    const templates = within(rail()).getByRole('link', { name: 'Templates' });
    const queries = within(rail()).getByRole('button', { name: 'Smart lists' });
    const workspaces = within(rail()).getByRole('link', { name: 'Workspaces' });
    const attachments = within(rail()).getByRole('link', { name: 'Attachments' });
    const trash = within(rail()).getByRole('link', { name: 'Trash' });
    const importControl = within(rail()).getByRole('button', { name: 'Import' });
    const settings = within(rail()).getByRole('link', { name: 'Settings' });

    calendar.focus();

    await user.keyboard('{ArrowUp}');
    expect(daily).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(within(rail()).getByRole('link', { name: 'My Day' })).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(notes).toHaveFocus();

    // Nothing wraps: the ends of the rail are meant to be findable by feel.
    await user.keyboard('{ArrowUp}');
    expect(notes).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(within(rail()).getByRole('link', { name: 'My Day' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(daily).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(calendar).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(within(rail()).getByRole('link', { name: 'Habits' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(graph).toHaveFocus();

    templates.focus();
    await user.keyboard('{ArrowDown}');
    expect(queries).toHaveFocus();

    // The Smart lists menu participates in the same arrow-key order.
    await user.keyboard('{ArrowDown}');
    expect(within(rail()).getByRole('button', { name: /^Inbox/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(workspaces).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(attachments).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(importControl).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(trash).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(settings).toHaveFocus();

    await user.keyboard('{End}');
    expect(settings).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(settings).toHaveFocus();

    await user.keyboard('{Home}');
    expect(notes).toHaveFocus();
  });

  it('leaves the tab stop where focus last was, so tabbing out and back returns there', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />, '/calendar');

    const graph = await fullRailOnCalendar();

    within(rail()).getByRole('link', { name: 'Calendar' }).focus();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}');

    expect(graph).toHaveAttribute('tabindex', '0');
    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
      'tabindex',
      '-1',
    );
  });

  it('opens a workspace-level import without requiring a note to be open', async () => {
    const user = userEvent.setup();
    const run = vi.spyOn(importRun, 'runImportPlan').mockResolvedValue({
      rootItemId: null,
      created: [],
      failed: [],
      notAttempted: [],
      stoppedEarly: false,
      couldNotStart: 'Stopped after the request was captured.',
    });
    stubCoreApi({ uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } } });
    renderAt(<App />);

    await screen.findByRole('navigation', { name: /destinations/i });
    await user.click(within(rail()).getByRole('button', { name: 'Import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import' });
    expect(within(dialog).getByText(/Obsidian vault/i)).toBeVisible();

    await user.upload(
      within(dialog).getByLabelText('Markdown files to import'),
      new File(['Body.'], 'note.md', { type: 'text/markdown' }),
    );
    await user.click(await within(dialog).findByRole('button', { name: 'Import 2 items' }));

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ parentId: null }));
  });

  /*
   * The deliberate-stub test that lived here is gone, and its absence is the point: every
   * destination the rail offers is now built, so there is no placeholder left to assert on. The
   * rule it guarded - a destination the product cannot yet fill says so rather than drawing an
   * empty one that looks finished - still stands, and `status-panels.tsx`'s `EmptyPanel` is still
   * how it would be honoured. Reinstate a test here the next time a route lands ahead of its view.
   */
});

describe('workspace pages on a phone', () => {
  function menuButton(): HTMLElement {
    return within(screen.getByRole('navigation', { name: 'Mobile navigation' })).getByRole(
      'button',
      { name: 'Menu' },
    );
  }

  it('keeps Templates and Import available in the phone menu under a minimal layout', async () => {
    stubViewport(false);
    stubCoreApi({
      uiSettings: { 'shell.layout': { preset: 'essentials', overrides: {} } },
    });
    renderAt(<App />);

    await screen.findByRole('button', { name: /^test person/i });
    await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(screen.getByRole('menuitem', { name: 'Templates' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Import' })).toBeVisible();
  });

  it('dismisses the tree drawer on the way to a destination, rather than leaving it over the top', async () => {
    const user = userEvent.setup();
    stubViewport(false);
    stubCoreApi({
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />);

    await user.click(await screen.findByRole('button', { name: /show the explorer/i }));
    expect(await screen.findByRole('complementary', { name: /explorer/i })).toBeVisible();

    await user.click(menuButton());
    await user.click(screen.getByRole('menuitem', { name: 'Graph' }));

    expect(await screen.findByRole('heading', { name: 'Graph' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: /explorer/i })).not.toBeInTheDocument();
  });

  it('dismisses the tree drawer before opening the import dialog', async () => {
    const user = userEvent.setup();
    stubViewport(false);
    stubCoreApi({
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />);

    await user.click(await screen.findByRole('button', { name: /show the explorer/i }));
    expect(await screen.findByRole('complementary', { name: /explorer/i })).toBeVisible();

    await user.click(menuButton());
    await user.click(screen.getByRole('menuitem', { name: 'Import' }));

    expect(await screen.findByRole('dialog', { name: 'Import' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: /explorer/i })).not.toBeInTheDocument();
  });
});
