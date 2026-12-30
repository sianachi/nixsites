import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pets } from '@nix/api-client';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { STUB_AI_ON, STUB_WORKSPACE_ID, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { App } from '../../app';
import { SettingsPage } from '../../pages/settings-page';
// Collect the lazy panel before starting the interaction timeout.
import '@nix/web-pets/pets/calls/media-panel';
import {
  CapabilitiesProvider,
  NO_CAPABILITIES,
} from '@nix/web-platform/session/capabilities-context';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';

/**
 * How the settings screen is reached: by address, from the persistent rail, and through the
 * profile menu. The rail makes workspace administration findable; the account menu keeps the
 * personal-token path available where somebody already expects it.
 */

beforeEach(() => {
  signedIn();
  stubCoreApi();
});

function NavigationType() {
  return <output aria-label="navigation type">{useNavigationType()}</output>;
}

describe('reaching the settings screen', () => {
  it('lists sections as navigation links at its own address, under a single main landmark', async () => {
    renderAt(<App />, '/settings');

    // Desktop shows the screen as a dialog over the work; the dialog's title names it.
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeVisible();
    const workspaceNav = screen.getByRole('navigation', { name: 'Workspace settings' });
    expect(within(workspaceNav).getByRole('link', { name: 'Workspace' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('heading', { level: 2, name: /workspace/i })).toBeVisible();
    expect(screen.getAllByRole('main')).toHaveLength(1);

    const user = userEvent.setup();
    const yourNav = screen.getByRole('navigation', { name: 'Your settings' });
    await user.click(within(yourNav).getByRole('link', { name: 'Editor' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Editor' })).toBeVisible();
    expect(within(yourNav).getByRole('link', { name: 'Editor' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Access tokens' }),
    ).not.toBeInTheDocument();
  });

  it('sends the old publishing address to the General toggle', () => {
    renderAt(
      <CapabilitiesProvider value={{ ...NO_CAPABILITIES, sites: true }}>
        <SettingsPage />
      </CapabilitiesProvider>,
      '/settings?tab=publishing',
    );

    expect(screen.getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('checkbox', { name: 'Show publishing on pages' })).toBeVisible();
  });

  it.each([true, false])('finds the theme by keyword in Settings (wide: %s)', async (wide) => {
    stubViewport(wide);
    const user = userEvent.setup();
    renderAt(<App />, '/settings');

    await user.type(await screen.findByRole('searchbox', { name: 'Search settings' }), 'theme');
    expect(screen.queryByRole('link', { name: 'Editor' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'General' }));
    await user.click(await screen.findByRole('button', { name: 'Theme' }));
    const preferences = await screen.findByRole('dialog', { name: 'Preferences' });
    expect(within(preferences).getByRole('radio', { name: 'System' })).toBeVisible();
    expect(within(preferences).getByRole('radio', { name: 'Pine' })).toBeVisible();
  });

  it.each([true, false])(
    'finds Calls in Settings and opens the selected companion without dialing (wide: %s)',
    async (wide) => {
      stubViewport(wide);
      stubCoreApi({ petSettings: STUB_AI_ON });
      const core = fetch;
      const commands: unknown[] = [];
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(requestUrl(input), 'http://nix.test').pathname;
        if (path === pets.providers().path) return Promise.resolve(Response.json({ keys: [] }));
        if (path === pets.call({ operation: 'info' }).path) {
          if (typeof init?.body !== 'string') throw new Error('Missing call request.');
          commands.push(JSON.parse(init.body));
          return Promise.resolve(Response.json({ state: 'ready', instanceAvailable: true }));
        }
        return core(input, init);
      });
      const user = userEvent.setup();
      renderAt(<App />, '/settings');
      await user.type(await screen.findByRole('searchbox', { name: 'Search settings' }), 'calls');
      await user.click(screen.getByRole('link', { name: 'AI' }));
      expect(await screen.findByRole('option', { name: 'OpenAI' })).toBeInTheDocument();
      await user.click(await screen.findByRole('button', { name: 'Calls' }));
      expect(await screen.findByText('Using the instance key for calls.')).toBeVisible();
      expect(screen.queryByLabelText('Personal OpenAI API key')).toBeNull();
      expect(
        screen.getByRole('checkbox', { name: 'Allow everything without asking' }),
      ).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Allow verbal approvals' })).toBeVisible();
      await user.click(await screen.findByRole('button', { name: 'Open call with Owl' }));
      const panel = await screen.findByLabelText('Companion call');
      expect(within(panel).getByRole('heading', { name: 'Owl' })).toBeVisible();
      expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
      await waitFor(() => {
        expect(within(panel).queryByText('Checking call access…')).toBeNull();
      });
      expect(within(panel).queryByText('Instance key')).toBeNull();
      expect(within(panel).queryByRole('combobox', { name: 'Bill this call to' })).toBeNull();
      expect(commands).toEqual([{ operation: 'info' }, { operation: 'info' }]);
    },
  );

  it('opens sidebar preferences directly from General', async () => {
    stubViewport(true);
    const user = userEvent.setup();
    renderAt(<App />, '/settings?tab=preferences');

    await user.click(await screen.findByRole('button', { name: 'Sidebar and tools' }));
    const preferences = await screen.findByRole('dialog', { name: 'Preferences' });
    expect(within(preferences).getByRole('group', { name: 'Sidebar shortcuts' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('returns to the exact work address when closing Settings on a landscape tablet', async () => {
    stubViewport(1024, { touch: true, portrait: false });
    const user = userEvent.setup();
    const work = `/w/${STUB_WORKSPACE_ID}/calendar?grain=week#agenda`;

    function Address() {
      const { pathname, search, hash } = useLocation();
      return (
        <output aria-label="current address">
          {pathname}
          {search}
          {hash}
        </output>
      );
    }

    renderAt(
      <>
        <App />
        <Address />
      </>,
      work,
    );
    const rail = await screen.findByRole('navigation', { name: 'Destinations' });
    await user.click(within(rail).getByRole('link', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Close settings' }));
    expect(screen.getByLabelText('current address')).toHaveTextContent(work);
  });

  describe('on a phone', () => {
    beforeEach(() => {
      stubViewport(false);
    });

    it('shows the list, drills into a section, and returns focus to its row', async () => {
      const user = userEvent.setup();
      renderAt(<App />, '/settings');

      expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
      await user.click(await screen.findByRole('link', { name: 'Calendars' }));

      const heading = await screen.findByRole('heading', { level: 2, name: 'Calendars' });
      expect(heading.closest('[tabindex="-1"]')).toHaveFocus();

      await user.click(screen.getByRole('link', { name: 'Settings' }));
      expect(await screen.findByRole('link', { name: 'Calendars' })).toHaveFocus();
      expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    });
  });

  it('goes back to the section list by undoing the push, not adding another entry', async () => {
    stubViewport(false);
    const user = userEvent.setup();
    renderAt(
      <>
        <App />
        <NavigationType />
      </>,
      '/settings',
    );

    await user.click(await screen.findByRole('link', { name: 'Calendars' }));
    await screen.findByRole('heading', { level: 2, name: 'Calendars' });
    await user.click(screen.getByRole('link', { name: 'Settings' }));

    expect(await screen.findByRole('link', { name: 'Calendars' })).toHaveFocus();
    expect(screen.getByLabelText('navigation type')).toHaveTextContent('POP');
  });
});
