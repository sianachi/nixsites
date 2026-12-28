import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  item,
  STUB_AI_ON,
  STUB_WORKSPACE_ID,
  stubCoreApi,
} from '@nix/web-foundation/testing/api-stub';
import { stubAutomations } from '@nix/web-foundation/testing/api-stub/automations';
import { json } from '@nix/web-foundation/testing/json-response';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { App } from '../../app';

/**
 * Workspaces, trash and settings open as dialogs over the work on desktop, and as
 * pages on phones and tablets. Driven through the whole app, because the claim is about routing:
 * the address changes, and on desktop what was on screen stays there underneath.
 */
beforeEach(() => {
  signedIn();
  stubCoreApi({ uiSettings: { 'shell.layout': { preset: 'full', overrides: {} } } });
});

afterEach(() => {
  stubViewport(true);
  vi.restoreAllMocks();
});

const WORKSPACE = `/w/${STUB_WORKSPACE_ID}`;

function rail(): HTMLElement {
  return screen.getByRole('navigation', { name: /destinations/i });
}

describe('workspace screens as dialogs', () => {
  it.each([
    ['Settings', 'settings'],
    ['Trash', 'trash'],
    ['Workspaces', 'workspaces'],
  ])('opens %s over the page on desktop, and closing returns to it', async (name, path) => {
    const user = userEvent.setup();
    renderAt(<App />, `${WORKSPACE}/calendar`);

    await user.click(
      await within(await screen.findByRole('navigation', { name: /destinations/i })).findByRole(
        'link',
        { name },
      ),
    );

    const dialog = await screen.findByRole('dialog', { name });
    expect(dialog).toBeVisible();
    // The page underneath is still the calendar, not the screen's own page.
    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(rail()).getByRole('link', { name })).toHaveAttribute(
      'href',
      `${WORKSPACE}/${path}`,
    );

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name })).not.toBeInTheDocument();
    });
    expect(within(rail()).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it.each([true, false])('keeps Chats mounted under group setup (desktop %s)', async (desktop) => {
    stubViewport(desktop);
    const user = userEvent.setup();
    renderAt(<App />, `${WORKSPACE}/chats?q=launch`);
    const search = await screen.findByRole('searchbox', { name: 'Search chats' });
    const trigger = screen.getByRole('button', { name: 'New chat' });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: 'Group chat' }));
    const dialog = await screen.findByRole('dialog', { name: 'New group chat' });
    expect(search).toBeInTheDocument();
    expect(search).toHaveValue('launch');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(dialog).not.toBeInTheDocument();
    });
    expect(screen.getByRole('searchbox', { name: 'Search chats' })).toBe(search);
    expect(trigger).toHaveFocus();
  });

  it('allows people-only creation from New chat with AI off', async () => {
    const user = userEvent.setup();
    const principalId = 'aaaaaaaa-0000-4000-8000-00000000c222';
    stubCoreApi({
      workspacePrincipals: [{ principalId, displayName: 'Eli Editor', kind: 'user' }],
    });
    stubAutomations();
    renderAt(<App />, `${WORKSPACE}/chats`);
    await user.click(await screen.findByRole('button', { name: 'New chat' }));
    expect(screen.queryByRole('menuitem', { name: 'Chat note' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'AI conversation' })).toBeNull();
    await user.click(await screen.findByRole('menuitem', { name: 'Group chat' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New group chat' }));
    const person = await dialog.findByRole('checkbox', { name: 'Eli Editor' });
    const create = dialog.getByRole('button', { name: 'Start group chat' });
    expect(create).toBeDisabled();
    expect(dialog.queryByRole('group', { name: /Pets/ })).toBeNull();
    person.focus();
    await user.keyboard(' ');
    expect(person).toBeChecked();
    expect(create).toBeEnabled();
    // Browsers turn Escape into a native cancel on a modal dialog. jsdom only fires keydown.
    fireEvent(
      screen.getByRole('dialog', { name: 'New group chat' }),
      new Event('cancel', { cancelable: true }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New group chat' })).toBeNull();
      expect(screen.getByRole('button', { name: 'New chat' })).toHaveFocus();
    });
  });

  it('opens the created group, refreshes its row and keeps a reply across Automations', async () => {
    const user = userEvent.setup();
    const group = item({
      id: 'aaaaaaaa-0000-4000-8000-00000000c111',
      type: 'chat',
      title: 'Release check-in',
      properties: {
        $chat: JSON.stringify({ pets: [{ id: STUB_AI_ON.settings.activePetId, name: 'Owl' }] }),
      },
    });
    stubCoreApi({ petSettings: STUB_AI_ON, items: [group] });
    stubAutomations();
    const core = globalThis.fetch;
    let created = false;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestUrl(input), globalThis.location.origin).pathname;
      if (path === `/api/v1/workspaces/${STUB_WORKSPACE_ID}/group-chats`) {
        created = true;
        return Promise.resolve(json(group, 201));
      }
      if (path === `/api/v1/workspaces/${STUB_WORKSPACE_ID}/chats`) {
        const row = {
          itemId: group.id,
          title: group.title,
          kind: 'group_chat',
          updatedAt: group.updatedAt,
        };
        return Promise.resolve(json({ items: created ? [row] : [], nextCursor: null }));
      }
      return core(input, init);
    });
    renderAt(<App />, `${WORKSPACE}/chats`);
    await user.click(await screen.findByRole('button', { name: 'New chat' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Group chat' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New group chat' }));
    const name = await dialog.findByRole('textbox', { name: 'Chat name' });
    await expect(flushPendingWork()).resolves.toBeUndefined();
    await user.clear(name);
    await user.type(name, group.title);
    await expect(flushPendingWork()).rejects.toThrow('unsaved');
    await user.click(dialog.getByRole('checkbox', { name: 'Owl' }));
    await user.click(dialog.getByRole('button', { name: 'Start group chat' }));
    const reply = await screen.findByRole('textbox', { name: 'Message' });
    expect(screen.queryByRole('dialog', { name: 'New group chat' })).toBeNull();
    await expect(flushPendingWork()).resolves.toBeUndefined();
    const conversations = within(screen.getByRole('complementary', { name: 'Conversations' }));
    const selected = await conversations.findByRole('link', {
      name: /Release check-in/,
      current: 'page',
    });
    expect(selected).toHaveAttribute('href', `${WORKSPACE}/chats?group=${group.id}`);
    await user.type(reply, 'Still writing');
    await user.click(screen.getByRole('button', { name: 'Automations' }));
    await screen.findByRole('heading', { name: 'No automations yet' });
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Automations' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Still writing');
  });

  it.each([true, false])(
    'keeps the current page and group draft when Chats closes or expands (desktop %s)',
    async (desktop) => {
      stubViewport(desktop);
      const group = item({
        id: 'aaaaaaaa-0000-4000-8000-00000000c114',
        type: 'chat',
        title: 'Release crew',
        properties: {
          $chat: JSON.stringify({
            people: [{ id: 'aaaaaaaa-0000-4000-8000-00000000c222', name: 'Eli Editor' }],
            pets: [],
          }),
        },
      });
      stubCoreApi({ items: [group] });
      stubAutomations();
      const core = globalThis.fetch;
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(requestUrl(input), globalThis.location.origin).pathname;
        if (path === `/api/v1/workspaces/${STUB_WORKSPACE_ID}/chats`)
          return Promise.resolve(
            json({
              items: [
                {
                  itemId: group.id,
                  title: group.title,
                  kind: 'group_chat',
                  updatedAt: group.updatedAt,
                },
              ],
              nextCursor: null,
            }),
          );
        return core(input, init);
      });
      const user = userEvent.setup();
      renderAt(<App />, `${WORKSPACE}/calendar`);
      const toggle = await screen.findByRole('button', { name: 'Open chat panel' });
      await user.click(toggle);
      const panel = await screen.findByRole(desktop ? 'complementary' : 'dialog', {
        name: desktop ? 'Chat panel' : 'Chats',
      });
      await user.click(await within(panel).findByRole('button', { name: /Release crew/ }));
      const draft = await within(panel).findByRole('textbox', { name: 'Message' });
      await user.type(draft, 'Ready for review');
      if (desktop) await user.keyboard('{Escape}');
      else await user.click(within(panel).getByRole('button', { name: 'Close chats' }));
      await waitFor(() => {
        expect(panel).not.toBeInTheDocument();
      });
      expect(toggle).toBeInTheDocument();
      await expect(flushPendingWork()).rejects.toThrow('unsaved');
      await user.click(toggle);
      expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue(
        'Ready for review',
      );
      await user.click(screen.getByRole('button', { name: 'Open full Chats' }));
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Close chats' })).toBeNull();
      });
      expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue(
        'Ready for review',
      );
      expect(
        await screen.findByRole('link', { name: /Release crew/, current: 'page' }),
      ).toHaveAttribute('href', `${WORKSPACE}/chats?group=${group.id}`);
      await user.clear(screen.getByRole('textbox', { name: 'Message' }));
      await expect(flushPendingWork()).resolves.toBeUndefined();
    },
  );

  it('stages a workspace item in a private draft and sends only its link on explicit send', async () => {
    const note = item({
      id: 'aaaaaaaa-0000-4000-8000-00000000c115',
      title: 'Private release memo',
    });
    const conversation = {
      id: 'aaaaaaaa-0000-4000-8000-00000000c116',
      otherId: 'aaaaaaaa-0000-4000-8000-00000000c222',
      otherName: 'Eli Editor',
      updatedAt: note.updatedAt,
      readPosition: 0,
      unread: 0,
    };
    stubCoreApi({ items: [note] });
    stubAutomations();
    const core = globalThis.fetch;
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestUrl(input), globalThis.location.origin).pathname;
      const base = `/api/v1/workspaces/${STUB_WORKSPACE_ID}/direct-messages`;
      if (path === base) return json({ items: [conversation] });
      if (path === `${base}/${conversation.id}`)
        return json({ conversation, items: [], attachments: [] });
      if (path === `${base}/${conversation.id}/messages`) {
        const body =
          input instanceof Request
            ? ((await input.clone().json()) as unknown)
            : (JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown);
        sent.push(body);
        return json(
          {
            id: 'aaaaaaaa-0000-4000-8000-00000000c117',
            position: 1,
            text: 'Review',
            mine: true,
            createdAt: note.updatedAt,
          },
          201,
        );
      }
      return core(input, init);
    });
    const user = userEvent.setup();
    renderAt(<App />, `${WORKSPACE}?item=${note.id}`);
    await user.click(await screen.findByRole('button', { name: 'Item actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Send to chat' }));
    const panel = within(await screen.findByRole('complementary', { name: 'Chat panel' }));
    expect(panel.getByText(note.title)).toBeVisible();
    await user.click(await panel.findByRole('button', { name: /Eli Editor/ }));
    await user.type(await panel.findByRole('textbox', { name: 'Message' }), 'Review');
    expect(panel.getByRole('button', { name: 'Remove link to ' + note.title })).toBeVisible();
    expect(sent).toHaveLength(0);
    await user.click(panel.getByRole('button', { name: 'Close chats' }));
    await user.click(await screen.findByRole('button', { name: 'Open chat panel' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Review');
    expect(sent).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      text: `Review\n${window.location.origin}${WORKSPACE}?item=${note.id}`,
      attachments: [],
    });
    expect(JSON.stringify(sent)).not.toContain(note.title);
  });

  it('lands on Chats when closing a direct link to its group setup', async () => {
    stubViewport(false);
    const user = userEvent.setup();
    renderAt(<App />, `${WORKSPACE}/pet/group/new?from=chats`);
    const dialog = await screen.findByRole('dialog', { name: 'New group chat' });
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(await screen.findByRole('searchbox', { name: 'Search chats' })).toBeVisible();
    expect(dialog).not.toBeInTheDocument();
  });

  it('redirects a legacy automation link to the Automations tab of Chats', async () => {
    function CurrentPath() {
      const { pathname, search } = useLocation();
      return <output>{pathname + search}</output>;
    }
    renderAt(
      <>
        <App />
        <CurrentPath />
      </>,
      `${WORKSPACE}/automations?new=1`,
    );

    expect(await screen.findByText(`${WORKSPACE}/chats?tab=automations`)).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Automations' })).not.toBeInTheDocument();
  });

  it('opens a deep link as a dialog over the workspace home on desktop', async () => {
    renderAt(<App />, `${WORKSPACE}/trash`);

    expect(await screen.findByRole('dialog', { name: 'Trash' })).toBeVisible();
    expect(within(rail()).getByRole('link', { name: 'Homebase' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('keeps the dialog open while its own address changes', async () => {
    const user = userEvent.setup();
    renderAt(<App />, `${WORKSPACE}/settings`);

    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    const sections = await within(dialog).findAllByRole('link');
    const other = sections.find((link) => link.getAttribute('aria-current') !== 'page');
    if (other === undefined) throw new Error('expected a second settings section');
    await user.click(other);

    await waitFor(() => {
      expect(other).toHaveAttribute('aria-current', 'page');
    });
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(dialog);
  });

  it('is a page on a phone', async () => {
    stubViewport(false);
    renderAt(<App />, `${WORKSPACE}/settings`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('is a page on a tablet', async () => {
    stubViewport(true, { touch: true });
    renderAt(<App />, `${WORKSPACE}/trash`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Trash' })).not.toBeInTheDocument();
  });
});
