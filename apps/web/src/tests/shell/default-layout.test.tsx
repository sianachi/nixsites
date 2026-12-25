import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { item, stubCoreApi, STUB_WORKSPACE_ID } from '@nix/web-foundation/testing/api-stub';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { App } from '../../app';

/** What the app looks like for someone who has never chosen a layout, and for someone who has. */

const NOTE = item({ id: '1e1e1e1e-1111-4111-8111-1e1e1e1e1e1e', title: 'Acquisition memo' });
const storageKey = 'nix.layout.test-subject';
const route = `/w/${STUB_WORKSPACE_ID}?item=${NOTE.id}`;
const OTHERS = ['Calendar', 'Habits', 'Chats', 'Graph'];

function rail(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Destinations' });
}

beforeEach(() => {
  signedIn();
  stubViewport(1280);
  localStorage.removeItem('nix.theme');
  localStorage.removeItem('nix.palette');
  localStorage.removeItem(storageKey);
  localStorage.removeItem(`${storageKey}.preferences-seen`);
});

afterEach(() => {
  localStorage.removeItem('nix.theme');
  localStorage.removeItem('nix.palette');
  localStorage.removeItem(storageKey);
  localStorage.removeItem(`${storageKey}.preferences-seen`);
});

describe('the default layout', () => {
  it('is Workspace: Daily notes and Bookmarks in the sidebar, the Explorer pinned, no status bar', async () => {
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, route);
    await screen.findByRole('textbox', { name: 'Note title' });

    expect(within(rail()).getByRole('link', { name: 'My Day' })).toBeVisible();
    expect(within(rail()).getByRole('button', { name: /^Inbox/ })).toBeVisible();
    expect(within(rail()).getByRole('link', { name: 'Daily notes' })).toBeVisible();
    expect(within(rail()).getByRole('link', { name: 'Bookmarks' })).toBeVisible();
    for (const name of OTHERS) {
      expect(within(rail()).queryByRole('link', { name })).not.toBeInTheDocument();
    }
    expect(within(rail()).queryByRole('button', { name: 'Smart lists' })).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: /explorer/i })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Status bar' })).not.toBeInTheDocument();
  });

  it('keeps the page you are on in the sidebar even though the layout hides it', async () => {
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/w/${STUB_WORKSPACE_ID}/calendar`);
    await screen.findByRole('heading', { name: 'Calendar' });

    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(rail()).queryByRole('link', { name: 'Habits' })).not.toBeInTheDocument();
  });

  it('offers a skippable tour once and replays it from the profile without changing the current note', async () => {
    stubCoreApi({ items: [NOTE], uiSettings: { 'shell.preferencesSeen': false } });
    const user = userEvent.setup();
    const first = renderAt(<App />, route);
    const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
    await user.click(within(welcome).getByRole('button', { name: 'Skip' }));
    expect(welcome).not.toBeInTheDocument();
    expect(localStorage.getItem(`${storageKey}.preferences-seen`)).toBe('1');
    first.unmount();
    renderAt(<App />, route);
    await screen.findByRole('textbox', { name: 'Note title' });
    expect(screen.queryByRole('dialog', { name: 'Welcome to Nix' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Test Person' }));
    await user.click(screen.getByRole('button', { name: 'Take a tour' }));
    const tour = within(screen.getByRole('dialog', { name: 'Workspace tour' }));
    expect(tour.getByText('Step 1 of 4')).toBeVisible();
    await user.click(tour.getByRole('button', { name: 'Next' }));
    await user.click(tour.getByRole('button', { name: 'Back' }));
    expect(tour.getByText('Step 1 of 4')).toBeVisible();
    for (let step = 2; step <= 4; step++) {
      await user.click(tour.getByRole('button', { name: 'Next' }));
      expect(tour.getByText(`Step ${String(step)} of 4`)).toBeVisible();
    }
    await user.click(tour.getByRole('button', { name: 'Finish' }));
    expect(screen.queryByRole('dialog', { name: 'Workspace tour' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue(NOTE.title);
  });

  it('offers just theme and shortcuts on first visit, and keeps both drafts on Back', async () => {
    stubCoreApi({ items: [NOTE], uiSettings: { 'shell.preferencesSeen': false } });
    renderAt(<App />, route);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Customize Nix' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Make Nix yours' }));
    expect(dialog.getByRole('radio', { name: 'System' })).toBeChecked();
    expect(dialog.getAllByRole('radio')).toHaveLength(9);
    expect(dialog.queryByRole('button', { name: 'Workspace' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('group', { name: 'Layout presets' })).not.toBeInTheDocument();
    await user.click(dialog.getByRole('radio', { name: 'Dark' }));
    await user.click(dialog.getByRole('radio', { name: 'Pine' }));
    expect(document.documentElement).toHaveAttribute('data-palette', 'pine');
    expect(localStorage.getItem('nix.palette')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getByRole('checkbox', { name: 'My Day' })).toBeChecked();
    expect(dialog.getByRole('checkbox', { name: 'Calendar' })).not.toBeChecked();
    await user.click(dialog.getByRole('checkbox', { name: 'Calendar' }));
    await user.click(dialog.getByRole('button', { name: 'Back' }));
    expect(dialog.getByRole('radio', { name: 'Pine' })).toBeChecked();
    expect(dialog.getByRole('radio', { name: 'Dark' })).toBeChecked();
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getByRole('checkbox', { name: 'Calendar' })).toBeChecked();
    await user.click(dialog.getByRole('button', { name: 'Finish setup' }));
    await screen.findByText('Preferences applied');
    expect(screen.queryByRole('dialog', { name: 'Make Nix yours' })).not.toBeInTheDocument();
    expect(localStorage.getItem('nix.palette')).toBe('pine');
    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toBeVisible();
    const saved: unknown = await (await fetch('/api/v1/me/ui-settings')).json();
    expect(saved).toHaveProperty(['settings', 'shell.preferencesSeen'], true);
    expect(saved).toHaveProperty(['settings', 'shell.sidebarHidden'], { calendar: false });
    await user.click(screen.getByText('Undo', { exact: true }));
    await waitFor(() => {
      expect(within(rail()).queryByRole('link', { name: 'Calendar' })).toBeNull();
    });
    expect(document.documentElement).not.toHaveAttribute('data-palette');
  });

  it.each(['skip', 'finish', 'escape'])(
    'keeps the default sidebar without writing a layout on %s',
    async (exit) => {
      stubViewport(false);
      stubCoreApi({ items: [NOTE], uiSettings: { 'shell.preferencesSeen': false } });
      renderAt(<App />, route);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Customize Nix' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Make Nix yours' }));
      if (exit === 'finish') {
        await user.click(dialog.getByRole('button', { name: 'Continue' }));
        await user.click(dialog.getByRole('button', { name: 'Finish setup' }));
      } else {
        await user.click(dialog.getByRole('radio', { name: 'Rose' }));
        if (exit === 'skip') await user.click(dialog.getByRole('button', { name: 'Skip for now' }));
        else
          fireEvent(
            screen.getByRole('dialog', { name: 'Make Nix yours' }),
            new Event('cancel', { cancelable: true }),
          );
      }
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Make Nix yours' })).toBeNull();
      });
      expect(localStorage.getItem('nix.palette')).toBeNull();
      expect(document.documentElement).not.toHaveAttribute('data-palette');
      const saved: unknown = await (await fetch('/api/v1/me/ui-settings')).json();
      expect(saved).toHaveProperty(['settings', 'shell.preferencesSeen'], true);
      expect(saved).not.toHaveProperty(['settings', 'shell.sidebarHidden']);
      expect(saved).not.toHaveProperty(['settings', 'shell.layout']);
      await user.click(screen.getByRole('button', { name: 'Test Person' }));
      await user.click(screen.getByText('Preferences', { exact: true }));
      const preferences = within(await screen.findByRole('dialog', { name: 'Preferences' }));
      expect(preferences.getByRole('button', { name: 'Sidebar' })).toBeVisible();
      expect(preferences.queryByRole('button', { name: 'Layout' })).toBeNull();
    },
  );

  it('is replaced by a saved Full toolkit layout: every destination and the status bar', async () => {
    stubCoreApi({
      items: [NOTE],
      uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } },
    });
    renderAt(<App />, route);
    await screen.findByRole('group', { name: 'Status bar' });

    for (const name of ['Daily notes', 'Bookmarks', ...OTHERS]) {
      expect(within(rail()).getByRole('link', { name })).toBeVisible();
    }
    expect(within(rail()).queryByRole('button', { name: 'Smart lists' })).not.toBeInTheDocument();
  });

  it('keeps what someone saved from the sidebar before layouts existed', async () => {
    stubCoreApi({ items: [NOTE], uiSettings: { 'shell.sidebarHidden': { graph: true } } });
    renderAt(<App />, route);
    await screen.findByRole('group', { name: 'Status bar' });

    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toBeVisible();
    expect(within(rail()).queryByRole('link', { name: 'Graph' })).not.toBeInTheDocument();
  });

  it('on a phone still has the workspace switch and a menu with the sidebar pages', async () => {
    stubViewport(false);
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />);
    const user = userEvent.setup();

    const controls = await screen.findByRole('banner', { name: 'Workspace controls' });
    expect(within(controls).getByRole('button', { name: /'s workspace/i })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    expect(screen.getByRole('menuitem', { name: 'Daily notes' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Bookmarks' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Calendar' })).not.toBeInTheDocument();
  });

  it('saves a sidebar choice made on the default together with the Workspace layout', async () => {
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, route);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Test Person' }));
    await user.click(screen.getByText('Preferences', { exact: true }));
    const preferences = within(await screen.findByRole('dialog', { name: 'Preferences' }));
    await user.click(preferences.getByRole('button', { name: 'Sidebar' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Calendar' }));
    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toBeVisible();
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');

    const saved: unknown = await (await fetch('/api/v1/me/ui-settings')).json();
    expect(saved).toHaveProperty(['settings', 'shell.layout'], {
      preset: 'workspace',
      overrides: {},
    });
    expect(saved).toHaveProperty(['settings', 'shell.sidebarHidden'], { calendar: false });
  });
});
