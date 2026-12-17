import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from '../../app';
import { STUB_WORKSPACE, item, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { usePublishingPreference } from '@nix/web-settings/settings/publishing/publishing-preference';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';

/**
 * The settings panel.
 *
 * Two ghost buttons opening two modals became one control opening one panel with three panes. The
 * rename inside it is the substantive part: "Properties" named both the values on an item and the
 * schema it gives its children, which are different questions that happened to share a word.
 */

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
    const panel = await screen.findByRole('complementary', { name: /item settings/i });

    await user.click(within(panel).getByRole('button', { name: 'Views' }));

    expect(await within(panel).findByRole('button', { name: /save views/i })).toBeVisible();
    expect(within(panel).queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument();
  });

  it('switches to the Backlinks and Outline tabs', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE] });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /settings/i }));
    const panel = await screen.findByRole('complementary', { name: /item settings/i });

    await user.click(within(panel).getByRole('button', { name: 'Backlinks' }));
    expect(await within(panel).findByText(/nothing links here yet/i)).toBeVisible();

    await user.click(within(panel).getByRole('button', { name: 'Outline' }));
    expect(within(panel).getByRole('button', { name: 'Outline' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(await within(panel).findByText(/no headings yet|open a note/i)).toBeVisible();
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
    const panel = await screen.findByRole('complementary', { name: /item settings/i });
    expect(within(panel).queryByRole('button', { name: 'Site' })).not.toBeInTheDocument();
  });

  it('opens on the Site pane from the item actions', async () => {
    const user = userEvent.setup();
    stubCoreApi({ items: [NOTE], siteFeature: true });
    renderAt(<App />, `/?item=${NOTE.id}`);

    await user.click(await screen.findByRole('button', { name: /item actions/i }));
    await user.click(await screen.findByRole('menuitem', { name: /site/i }));
    const panel = await screen.findByRole('complementary', { name: /item settings/i });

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
    const panel = await screen.findByRole('complementary', { name: /item settings/i });
    await user.click(within(panel).getByRole('button', { name: 'Views' }));

    expect(await within(panel).findByText(/no child-item views yet/i)).toBeVisible();
    expect(within(panel).queryByText(/start from a template/i)).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /kanban board/i })).not.toBeInTheDocument();
  });
});
