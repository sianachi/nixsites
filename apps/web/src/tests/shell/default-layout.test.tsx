import { screen, within } from '@testing-library/react';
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
const OTHERS = ['Calendar', 'Habits', 'My Day', 'Chats', 'Graph'];

function rail(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Destinations' });
}

beforeEach(() => {
  signedIn();
  stubViewport(1280);
  localStorage.removeItem(storageKey);
  localStorage.removeItem(`${storageKey}.preferences-seen`);
});

afterEach(() => {
  localStorage.removeItem(storageKey);
  localStorage.removeItem(`${storageKey}.preferences-seen`);
});

describe('the default layout', () => {
  it('is Workspace: Daily notes and Bookmarks in the sidebar, the Explorer pinned, no status bar', async () => {
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, route);
    await screen.findByRole('textbox', { name: 'Note title' });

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

  it('is what the welcome panel opens on', async () => {
    stubCoreApi({ items: [NOTE], uiSettings: { 'shell.preferencesSeen': false } });
    renderAt(<App />, route);

    const dialog = within(await screen.findByRole('dialog', { name: 'Preferences' }));
    expect(dialog.getByText('Make Nix yours')).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Workspace' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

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
    expect(within(rail()).getByRole('button', { name: 'Smart lists' })).toBeVisible();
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
