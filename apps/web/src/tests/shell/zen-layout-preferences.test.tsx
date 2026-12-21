import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setZenMode } from '@nix/web-foundation/lib/zen-mode';
import { item, stubCoreApi, STUB_WORKSPACE_ID } from '@nix/web-foundation/testing/api-stub';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { App } from '../../app';

const parent = item({ id: '24b870ac-ed75-479d-b790-bbd7f5452b2a', title: 'Trip plan' });
const route = `/w/${STUB_WORKSPACE_ID}?item=${parent.id}`;
const storageKey = 'nix.layout.test-subject';
const settingsPath = '/api/v1/me/ui-settings';

function layoutWrites(): unknown[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(
      ([input, init]) => requestUrl(input).endsWith(settingsPath) && init?.method === 'PATCH',
    )
    .flatMap(([, init]): unknown[] =>
      typeof init?.body === 'string' && init.body.includes('"shell.layout"')
        ? [JSON.parse(init.body)]
        : [],
    );
}

function stubApi(uiSettings: Record<string, unknown> = {}): void {
  stubCoreApi({
    uiSettings,
    items: [parent],
    views: {
      [parent.id]: {
        views: [
          { id: 'plan', name: 'Plan', kind: 'list', columns: [] },
          { id: 'gallery', name: 'Gallery', kind: 'gallery', columns: [] },
        ],
        default: 'plan',
      },
    },
  });
}

beforeEach(() => {
  signedIn();
  stubViewport(1280);
  localStorage.removeItem(storageKey);
  localStorage.removeItem(`${storageKey}.preferences-seen`);
  localStorage.removeItem('nix.theme');
  localStorage.removeItem('nix.palette');
  stubApi();
});

afterEach(() => {
  setZenMode(false);
  localStorage.removeItem(storageKey);
  localStorage.removeItem(`${storageKey}.preferences-seen`);
  localStorage.removeItem('nix.theme');
  localStorage.removeItem('nix.palette');
});

async function openPreferences(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Test Person' }));
  await user.click(screen.getByText('Preferences', { exact: true }));
  return screen.findByRole('dialog', { name: 'Preferences' });
}

describe('workspace preferences', () => {
  it('previews sidebar and theme changes together, keeps required destinations, and supports undo', async () => {
    stubApi({ 'shell.layout': { preset: 'full', overrides: {} } });
    const user = userEvent.setup();
    renderAt(<App />, route);
    let preferences = within(await openPreferences(user));
    const rail = within(screen.getByRole('navigation', { name: 'Destinations' }));
    await user.click(preferences.getByRole('button', { name: 'Sidebar' }));
    expect(
      preferences.getByText('Homebase, Inbox, Trash and Settings stay available.'),
    ).toBeVisible();
    for (const name of ['Homebase', 'Inbox', 'Trash', 'Settings']) {
      expect(preferences.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    }
    await user.click(preferences.getByRole('checkbox', { name: 'Graph' }));
    expect(rail.queryByRole('link', { name: 'Graph' })).not.toBeInTheDocument();
    await user.click(preferences.getByRole('button', { name: 'Theme' }));
    await user.click(preferences.getByRole('radio', { name: 'Dark' }));
    await user.click(preferences.getByRole('radio', { name: 'Pine' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(document.documentElement).toHaveAttribute('data-palette', 'pine');
    expect(localStorage.getItem('nix.palette')).toBeNull();
    await user.click(preferences.getByRole('button', { name: 'Cancel' }));
    expect(document.documentElement).not.toHaveAttribute('data-palette');
    expect(rail.getByRole('link', { name: 'Graph' })).toBeVisible();

    preferences = within(await openPreferences(user));
    await user.click(preferences.getByRole('button', { name: 'Sidebar' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Graph' }));
    await user.click(preferences.getByRole('button', { name: 'Theme' }));
    await user.click(preferences.getByRole('radio', { name: 'Rose' }));
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');
    expect(localStorage.getItem('nix.palette')).toBe('rose');
    const saved: unknown = await (await fetch(settingsPath)).json();
    expect(saved).toHaveProperty(['settings', 'shell.sidebarHidden'], { graph: true });
    await user.click(screen.getByRole('button', { name: /^Undo$/ }));
    await waitFor(() => {
      expect(document.documentElement).not.toHaveAttribute('data-palette');
      expect(rail.getByRole('link', { name: 'Graph' })).toBeVisible();
    });
  });

  it('adds a shortcut and enables the status bar without requiring a preset', async () => {
    const user = userEvent.setup();
    renderAt(<App />, route);
    const preferences = within(await openPreferences(user));
    const rail = within(screen.getByRole('navigation', { name: 'Destinations' }));
    expect(preferences.queryByRole('button', { name: 'Layout' })).not.toBeInTheDocument();
    expect(preferences.queryByRole('group', { name: 'Layout presets' })).not.toBeInTheDocument();
    for (const name of ['Daily notes', 'Bookmarks']) {
      expect(rail.getByRole('link', { name })).toBeVisible();
    }
    for (const name of ['Graph', 'Calendar']) {
      expect(rail.queryByRole('link', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('group', { name: 'Status bar' })).not.toBeInTheDocument();
    await user.click(preferences.getByRole('checkbox', { name: 'Graph' }));
    expect(rail.getByRole('link', { name: 'Graph' })).toBeVisible();
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Status bar' }));
    expect(screen.getByRole('group', { name: 'Status bar' })).toBeVisible();
    await user.click(preferences.getByRole('button', { name: 'Reset tools' }));
    expect(screen.queryByRole('group', { name: 'Status bar' })).not.toBeInTheDocument();
    await user.click(preferences.getByRole('checkbox', { name: 'Status bar' }));
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');
    const saved: unknown = await (await fetch(settingsPath)).json();
    expect(saved).toHaveProperty(['settings', 'shell.sidebarHidden'], { graph: false });
    expect(saved).toHaveProperty(['settings', 'shell.layout'], {
      preset: 'workspace',
      overrides: { status: true },
    });
  });

  it('previews tool changes in place, cancels and undoes an account save', async () => {
    const user = userEvent.setup();
    renderAt(<App />, route);
    const title = await screen.findByRole('textbox', { name: 'Note title' }, { timeout: 5000 });
    await screen.findByRole('navigation', { name: 'Views' });
    let preferences = within(await openPreferences(user));
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Collection controls' }));
    expect(screen.getByRole('combobox', { name: 'View' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toBe(title);
    expect(localStorage.getItem(storageKey)).toBeNull();

    await user.click(preferences.getByRole('button', { name: 'Cancel' }));
    expect(layoutWrites()).toEqual([]);
    expect(screen.getByRole('navigation', { name: 'Views' })).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Test Person' })).toHaveFocus());

    preferences = within(await openPreferences(user));
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Collection controls' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Advanced note tools' }));
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');
    const layout = { preset: 'workspace', overrides: { view: false, advanced: true } };
    const write = { settings: { 'shell.layout': layout } };
    expect(layoutWrites()).toEqual([write]);
    await user.click(screen.getByRole('button', { name: /^Undo$/ }));
    await screen.findByRole('navigation', { name: 'Views' });
    await waitFor(() => {
      expect(localStorage.getItem(storageKey)).toBeNull();
    });
    expect(layoutWrites()).toEqual([write, { settings: { 'shell.layout': null } }]);
  });

  it('can restore a previously hidden sidebar without changing the editor tools', async () => {
    stubApi({ 'shell.layout': { preset: 'essentials', overrides: { advanced: true } } });
    const user = userEvent.setup();
    renderAt(<App />, route);
    await screen.findByRole('combobox', { name: 'View' });
    const preferences = within(await openPreferences(user));
    await user.click(preferences.getByRole('button', { name: 'Restore sidebar shortcuts' }));
    expect(preferences.getByRole('checkbox', { name: 'My Day' })).toBeChecked();
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    expect(preferences.getByRole('checkbox', { name: 'Advanced note tools' })).toBeChecked();
    expect(preferences.getByRole('checkbox', { name: 'Collection controls' })).not.toBeChecked();
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');
    expect(screen.getByRole('navigation', { name: 'Destinations' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'View' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByRole('button', { name: 'Show the Explorer' });
    expect(screen.queryByRole('link', { name: 'My Day' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(storageKey) ?? 'null')).toEqual({
      preset: 'essentials',
      overrides: { advanced: true },
    });
  });

  it('loads the account layout without browser storage and keeps Preferences reachable in focus mode', async () => {
    const user = userEvent.setup();
    await fetch(settingsPath, {
      method: 'PATCH',
      body: JSON.stringify({
        settings: {
          'shell.layout': { preset: 'essentials', overrides: { advanced: true } },
          'shell.preferencesSeen': null,
        },
      }),
    });
    renderAt(<App />, route);
    await screen.findByRole('combobox', { name: 'View' });
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
    act(() => {
      setZenMode(true);
    });

    expect(screen.getByRole('button', { name: 'Exit Zen mode' })).toBeVisible();
    const preferences = within(await openPreferences(user));
    expect(preferences.getByRole('button', { name: 'Restore sidebar shortcuts' })).toBeVisible();
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    expect(preferences.getByRole('checkbox', { name: 'Advanced note tools' })).toBeChecked();
    fireEvent(
      screen.getByRole('dialog', { name: 'Preferences' }),
      new Event('cancel', { cancelable: true }),
    );
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exit Zen mode' })).toBeVisible();
  });

  it('keeps the draft open if Core refuses to save it', async () => {
    const coreFetch = fetch;
    let failed = false;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (!failed && requestUrl(input).endsWith(settingsPath) && init?.method === 'PATCH') {
        failed = true;
        return Promise.resolve(Response.json({ detail: 'Unavailable' }, { status: 503 }));
      }
      return coreFetch(input, init);
    });
    const user = userEvent.setup();
    renderAt(<App />, route);
    const preferences = within(await openPreferences(user));
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Advanced note tools' }));
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    expect(await preferences.findByRole('alert')).toHaveTextContent(
      'Could not save your preferences',
    );
    expect(preferences.getByRole('checkbox', { name: 'Advanced note tools' })).toBeChecked();
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(screen.queryByText('Preferences applied')).toBeNull();
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).toBeNull();
  });

  it('leaves a layout applied from another device in place when undoing', async () => {
    const user = userEvent.setup();
    renderAt(<App />, route);
    const preferences = within(await openPreferences(user));
    await user.click(preferences.getByRole('button', { name: 'Tools' }));
    await user.click(preferences.getByRole('checkbox', { name: 'Advanced note tools' }));
    await user.click(preferences.getByRole('button', { name: 'Apply preferences' }));
    await screen.findByText('Preferences applied');
    await fetch(settingsPath, {
      method: 'PATCH',
      body: JSON.stringify({
        settings: { 'shell.layout': { preset: 'workspace', overrides: {} } },
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(
        screen
          .getAllByRole('status')
          .some((status) => status.textContent.includes('Your saved layout has already changed.')),
      ).toBe(true);
    });
    expect(layoutWrites()).toHaveLength(2);
    const reopened = within(await openPreferences(user));
    await user.click(reopened.getByRole('button', { name: 'Tools' }));
    expect(reopened.getByRole('checkbox', { name: 'Advanced note tools' })).not.toBeChecked();
  });
});
