import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from '../../app';
import { STUB_WORKSPACE, item, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { usePublishingPreference } from '@nix/web-settings/settings/publishing/publishing-preference';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';

let stored: Map<string, string>;

beforeEach(() => {
  signedIn();
  usePublishingPreference.setState({ enabled: true });
  stored = new Map();

  Object.defineProperty(globalThis.window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
      clear: () => {
        stored.clear();
      },
      key: (index: number) => [...stored.keys()][index] ?? null,
      get length() {
        return stored.size;
      },
    },
  });
});

const NOTE = item({ id: '5a5a5a5a-5555-4555-8555-5a5a5a5a5a5a', title: 'Roadmap' });

describe('the settings panel', () => {
  it('switches pane without closing', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /settings/i }));
    const panel = await screen.findByRole('dialog', { name: 'Item settings' });

    await user.click(within(panel).getByRole('button', { name: 'Views' }));

    expect(await within(panel).findByRole('combobox', { name: 'Open as' })).toBeVisible();
    expect(await within(panel).findByRole('button', { name: 'Apply changes' })).toBeVisible();
    expect(within(panel).queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument();
  });

  it('keeps a pending field while switching panes, with one shared discard action', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/?item=${NOTE.id}`);
    await user.click(await screen.findByRole('button', { name: 'Item settings' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Item settings' }));
    await user.click(panel.getByRole('button', { name: 'Fields' }));
    await user.click(await panel.findByRole('button', { name: 'Add field' }));
    await user.type(await panel.findByRole('textbox', { name: 'Name' }), 'Owner');
    await user.click(panel.getByRole('button', { name: 'Views' }));
    expect(panel.getByRole('button', { name: 'Add a view' })).toBeDisabled();
    await user.click(panel.getByRole('button', { name: 'This item' }));
    expect(panel.getByRole('button', { name: 'Discard' })).toBeVisible();
    await user.click(panel.getByRole('button', { name: 'Review & share' }));
    await user.click(await panel.findByRole('button', { name: 'Back to item settings' }));
    expect(panel.getByRole('button', { name: 'Discard' })).toBeVisible();
    await user.click(panel.getByRole('button', { name: 'Fields' }));
    expect(await panel.findByRole('textbox', { name: 'Name' })).toHaveValue('Owner');
    await user.click(panel.getByRole('button', { name: 'Discard' }));
    expect(panel.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(panel.getByRole('button', { name: 'Apply changes' })).toBeDisabled();
  });

  it('keeps keyboard focus on the selected collaboration tool across the settings overview', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/?item=${NOTE.id}`);
    const opener = await screen.findByRole('button', { name: 'Item settings' });
    await user.click(opener);
    const dialog = within(await screen.findByRole('dialog', { name: 'Item settings' }));
    const button = (name: string) => dialog.getByRole('button', { name });

    button('Review & share').focus();
    await user.keyboard('{Enter}');
    expect(button('Review & share')).toHaveFocus();
    await user.tab();
    expect(button('Catch up')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button('Catch up')).toHaveFocus();
    button('Back to item settings').focus();
    await user.keyboard('{Enter}');
    expect(button('Catch up')).toHaveFocus();
    await user.click(button('Close'));
    expect(opener).toHaveFocus();
  });

  it('switches to the Backlinks and Outline tools', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /settings/i }));
    const panel = await screen.findByRole('dialog', { name: 'Item settings' });

    await user.click(within(panel).getByRole('button', { name: 'Backlinks' }));
    const tools = await screen.findByRole('complementary', { name: 'Item tools' });
    expect(panel).toContainElement(tools);
    expect(await within(tools).findByText(/nothing links here yet/i)).toBeVisible();

    await user.click(within(tools).getByRole('button', { name: 'Outline' }));
    expect(within(tools).getByRole('button', { name: 'Outline' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(await within(tools).findByText(/no headings yet|open a note/i)).toBeVisible();
  });

  it('offers the Site entry on a note by default', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE], siteFeature: true });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /item actions/i }));
    expect(await screen.findByRole('menuitem', { name: /site/i })).toBeVisible();
  });

  it('hides the Site entry and tab from someone who cannot manage the workspace', async () => {
    const user = userEvent.setup();
    stubCoreApi({
      items: [NOTE],
      siteFeature: true,
      workspaces: [{ ...STUB_WORKSPACE, canManageMembers: false }],
    });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /item actions/i }));
    expect(await screen.findByRole('menuitem', { name: 'Export' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /site/i })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: /settings/i }));
    const panel = await screen.findByRole('dialog', { name: 'Item settings' });
    expect(within(panel).queryByRole('button', { name: 'Site' })).not.toBeInTheDocument();
  });

  it('opens on the Site pane from the item actions', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE], siteFeature: true });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /item actions/i }));
    await user.click(await screen.findByRole('menuitem', { name: /site/i }));
    const panel = await screen.findByRole('complementary', { name: 'Item tools' });

    expect(within(panel).getByRole('button', { name: 'Site' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('keeps template suggestions out of the Views pane', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /settings/i }));
    const panel = await screen.findByRole('dialog', { name: 'Item settings' });
    await user.click(within(panel).getByRole('button', { name: 'Views' }));

    expect(await within(panel).findByText(/no child-item views yet/i)).toBeVisible();
    expect(within(panel).queryByText(/start from a template/i)).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /kanban board/i })).not.toBeInTheDocument();
  });
});
