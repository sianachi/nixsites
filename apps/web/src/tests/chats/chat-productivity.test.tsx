import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChatFollowUp } from '@nix/api-client';
import { item, STUB_WORKSPACE_ID, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { json } from '@nix/web-foundation/testing/json-response';
import { requestUrl } from '@nix/web-foundation/testing/request-url';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { App } from '../../app';
import { messageHref, parseMessageHref } from '../../chats/message-target';

const writeBody = vi.hoisted(() => vi.fn());
vi.mock('@nix/web-workspaces/import/note-body-writer', () => ({ writeImportedBody: writeBody }));

const workspace = `/w/${STUB_WORKSPACE_ID}`;
const person = 'aaaaaaaa-0000-4000-8000-00000000c222';
const conversation = {
  id: 'aaaaaaaa-0000-4000-8000-00000000c116',
  otherId: person,
  otherName: 'Eli Editor',
  updatedAt: '2026-12-27T12:15:00Z',
  readPosition: 5,
  unread: 0,
};
const message = {
  id: 'aaaaaaaa-0000-4000-8000-00000000c117',
  position: 5,
  mine: false,
  text: 'Check the mobile layout. Private context here.',
  createdAt: conversation.updatedAt,
};
const target = {
  kind: 'direct',
  workspaceId: STUB_WORKSPACE_ID,
  conversationId: conversation.id,
  messageId: message.id,
} as const;
const saved: ChatFollowUp = {
  ...target,
  id: 'aaaaaaaa-0000-4000-8000-00000000c118',
  position: message.position,
  preview: message.text,
  bookmarkedAt: conversation.updatedAt,
  remindAt: null,
};
const start = `${workspace}/chats?direct=${conversation.id}`;
const newItem = item({ id: 'aaaaaaaa-0000-4000-8000-00000000c119', title: 'Reviewed title' });

function setup({
  rows = [],
  url = start,
  earlier = false,
  unread = 0,
  notify = false,
  refuse = false,
  refuseUndo = false,
}: {
  readonly rows?: readonly ChatFollowUp[];
  readonly url?: string;
  readonly earlier?: boolean;
  readonly unread?: number;
  readonly notify?: boolean;
  readonly refuse?: boolean;
  readonly refuseUndo?: boolean;
} = {}) {
  stubCoreApi({
    items: [item({ id: 'aaaaaaaa-0000-4000-8000-00000000c120', title: 'Mobile project' })],
    workspacePrincipals: [{ principalId: person, displayName: 'Eli Editor', kind: 'user' }],
    notificationInbox: notify
      ? [
          {
            id: '66666666-6666-4666-8666-666666666666',
            kind: 'reminder',
            title: 'Message reminder',
            body: 'Open the message in Chats.',
            itemId: null,
            workspaceId: STUB_WORKSPACE_ID,
            chatFollowUpId: saved.id,
            createdAt: conversation.updatedAt,
            readAt: null,
          },
        ]
      : [],
  });
  const core = globalThis.fetch;
  const changes: unknown[] = [];
  const creates: unknown[] = [];
  const earlierReads: string[] = [];
  const marked: unknown[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new URL(requestUrl(input), globalThis.location.origin);
    const path = request.pathname;
    const method = input instanceof Request ? input.method : init?.method;
    const body = async (): Promise<unknown> =>
      input instanceof Request
        ? ((await input.clone().json()) as unknown)
        : (JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown);
    const base = `/api/v1/workspaces/${STUB_WORKSPACE_ID}`;
    if (path === '/api/v1/me/chat-follow-ups') {
      if (method === 'PUT') {
        if (refuseUndo && changes.length === 1) {
          refuseUndo = false;
          return Response.json({ code: 'conflict', detail: 'Refused' }, { status: 409 });
        }
        changes.push(await body());
        return new Response(null, { status: 204 });
      }
      return json({ items: rows, before: null });
    }
    if (path === `${base}/items` && method === 'POST') {
      creates.push(await body());
      return refuse ? json({ code: 'items.forbidden' }, 403) : json(newItem, 201);
    }
    if (path === `${base}/items/${newItem.id}` && creates.length > 0) return json(newItem);
    if (path === `${base}/direct-messages`) return json({ items: [conversation] });
    if (path === `${base}/direct-messages/${conversation.id}/read`) {
      marked.push(await body());
      return new Response(null, { status: 204 });
    }
    if (path === `${base}/direct-messages/${conversation.id}`) {
      const before = request.searchParams.get('before');
      if (before) earlierReads.push(before);
      const latest = { ...message, id: newItem.id, position: 99, text: 'The latest reply.' };
      return json({
        conversation: { ...conversation, unread },
        items: earlier && !before ? [latest] : [message],
        before: earlier && !before ? 99 : null,
        attachments: [],
      });
    }
    return core(input, init);
  });
  const user = userEvent.setup();
  renderAt(<App />, url);
  const menu = async (action: string) => {
    await user.click(await screen.findByRole('button', { name: 'Message actions for Eli Editor' }));
    const command = await screen.findByRole('menuitem', { name: action });
    await waitFor(() => expect(command).toBeEnabled());
    await user.click(command);
  };
  return { user, menu, changes, creates, earlierReads, marked };
}

beforeEach(() => {
  signedIn();
  writeBody.mockReset().mockResolvedValue({ ok: true });
});

describe('work from private messages', () => {
  it('offers Open task inside the phone panel and reveals the item without replaying the notice', async () => {
    stubViewport(false);
    try {
      const { user, menu, creates } = setup({ url: workspace });
      await user.click(await screen.findByRole('button', { name: 'Open chat panel' }));
      const phone = within(await screen.findByRole('dialog', { name: 'Chats' }));
      await user.click(await phone.findByRole('button', { name: /Eli Editor/ }));
      await menu('Create task');
      const dialog = within(await screen.findByRole('dialog', { name: 'Create task' }));
      await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
      await user.click(dialog.getByRole('button', { name: 'Create task' }));
      const open = await phone.findByRole('button', { name: 'Open task' });
      expect(creates).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Open task' })).toHaveLength(1);
      await user.click(open);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Chats' })).toBeNull();
      });
      expect(screen.queryByRole('button', { name: 'Open task' })).toBeNull();
      await user.click(await screen.findByRole('button', { name: 'Open chat panel' }));
      expect(await screen.findByRole('textbox', { name: 'Message' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Open task' })).toBeNull();
    } finally {
      stubViewport(true);
    }
  });

  it('keeps the open task draft across a resize, then switches to the phone panel', async () => {
    const media = window.matchMedia.bind(window);
    const resize = new EventTarget();
    let wide = true;
    vi.stubGlobal('matchMedia', (query: string) => {
      if (!query.includes('min-width')) return media(query);
      return {
        media: query,
        get matches() {
          return wide;
        },
        addEventListener: resize.addEventListener.bind(resize),
        removeEventListener: resize.removeEventListener.bind(resize),
      };
    });
    const { user, menu } = setup({ url: workspace });
    await user.click(await screen.findByRole('button', { name: 'Open chat panel' }));
    const panel = within(await screen.findByRole('complementary', { name: 'Chat panel' }));
    await user.click(await panel.findByRole('button', { name: /Eli Editor/ }));
    await menu('Create task');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create task' }));
    const title = dialog.getByLabelText('Task name');
    await user.clear(title);
    await user.type(title, 'Check mobile controls');
    act(() => {
      wide = false;
      resize.dispatchEvent(new Event('change'));
    });
    expect(screen.getByLabelText('Task name')).toHaveValue('Check mobile controls');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    const phone = within(await screen.findByRole('dialog', { name: 'Chats' }));
    expect(await phone.findByRole('textbox', { name: 'Message' })).toBeVisible();
  });

  it('requires a destination, keeps the draft, and creates a task using only the reviewed text and selected properties', async () => {
    const { user, menu, creates } = setup();
    const draft = await screen.findByRole('textbox', { name: 'Message' });
    await user.type(draft, 'Unsent reply');
    await menu('Create task');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create task' }));
    const submit = dialog.getByRole('button', { name: 'Create task' });
    expect(submit).toBeDisabled();
    expect(dialog.getByRole('checkbox')).not.toBeChecked();
    expect(dialog.getByLabelText('Details')).toHaveValue('');
    await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
    expect(dialog.getByText(/Anyone who can read the top level/)).toBeVisible();
    const title = dialog.getByLabelText('Task name');
    await user.clear(title);
    await user.type(title, 'Review the layout');
    fireEvent.change(dialog.getByLabelText('Due date'), { target: { value: '2027-01-15' } });
    await user.selectOptions(dialog.getByLabelText('Assign to'), person);
    expect(creates).toEqual([]);
    await user.click(submit);
    await waitFor(() => {
      expect(creates).toHaveLength(1);
    });
    expect(creates[0]).toMatchObject({
      type: 'note',
      title: 'Review the layout',
      parentId: null,
      properties: { completion: false, due_date: '2027-01-15', assignee: person },
    });
    expect(JSON.stringify(creates)).not.toContain('Private context');
    expect(writeBody).not.toHaveBeenCalled();
    expect(draft).toHaveValue('Unsent reply');
  });

  it('holds automatic updates for a task draft and releases them on cancel', async () => {
    const { user, menu } = setup();
    await menu('Create task');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create task' }));
    await user.type(dialog.getByLabelText('Task name'), ' tomorrow');
    await expect(flushPendingWork()).rejects.toThrow('unsaved');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await expect(flushPendingWork()).resolves.toBeUndefined();
  });

  it('requires a specific parent after choosing to save beneath an item', async () => {
    const { user, menu, creates } = setup();
    await menu('Create task');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create task' }));
    await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
    await user.click(dialog.getByRole('button', { name: 'Choose an item' }));
    const create = dialog.getByRole('button', { name: 'Create task' });
    expect(create).toBeDisabled();
    const option = await dialog.findByRole('option', { name: 'Mobile project' });
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Save under' }), option);
    expect(dialog.getByText(/read the selected item/)).toBeVisible();
    expect(dialog.queryByRole('searchbox', { name: 'Find a location' })).toBeNull();
    await user.click(dialog.getByRole('button', { name: /Change destination, Mobile project/ }));
    expect(create).toBeDisabled();
    await user.selectOptions(
      dialog.getByRole('combobox', { name: 'Save under' }),
      await dialog.findByRole('option', { name: 'Mobile project' }),
    );
    await user.click(create);
    await waitFor(() => {
      expect(creates[0]).toMatchObject({ parentId: 'aaaaaaaa-0000-4000-8000-00000000c120' });
    });
  });

  it('copies literal note text, with a link to the exact message only after opt-in', async () => {
    const { user, menu, creates } = setup();
    await menu('Create note');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create note' }));
    await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
    await user.type(dialog.getByLabelText('Note title'), 'Reviewed title');
    const body = dialog.getByLabelText('Note text');
    expect(body).toHaveValue(message.text);
    const safeText = '![preview](https://example.test/private.png)';
    fireEvent.change(body, { target: { value: safeText } });
    await user.click(dialog.getByRole('checkbox'));
    await user.click(dialog.getByRole('button', { name: 'Create note' }));
    await waitFor(() => {
      expect(writeBody).toHaveBeenCalledTimes(1);
    });
    expect(creates[0]).toMatchObject({ title: 'Reviewed title', properties: null });
    expect(writeBody.mock.calls[0]?.[0]).toMatchObject({
      itemId: newItem.id,
      doc: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: safeText }] },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'View original message in Chats',
                marks: [
                  {
                    type: 'link',
                    attrs: {
                      href: `${window.location.origin}${start}&at=${message.id}&position=5`,
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    });
  });

  it('leaves the copy open after a denied create and never writes its body', async () => {
    const { user, menu, creates } = setup({ refuse: true });
    await menu('Create note');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create note' }));
    await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
    await user.type(dialog.getByLabelText('Note title'), 'Reviewed title');
    await user.click(dialog.getByRole('button', { name: 'Create note' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/write access/);
    expect(creates).toHaveLength(1);
    expect(dialog.getByLabelText('Note text')).toHaveValue(message.text);
    expect(writeBody).not.toHaveBeenCalled();
  });

  it('retries only the reviewed details on the existing task', async () => {
    writeBody.mockResolvedValueOnce({ ok: false, error: 'Offline' });
    const { user, menu, creates } = setup();
    await menu('Create task');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create task' }));
    await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
    await user.type(dialog.getByLabelText('Details'), 'Keep these details');
    await user.click(dialog.getByRole('button', { name: 'Create task' }));
    await user.click(await dialog.findByRole('button', { name: 'Retry details' }));
    await waitFor(() => {
      expect(writeBody).toHaveBeenCalledTimes(2);
    });
    expect(writeBody.mock.calls[1]?.[0]).toEqual(writeBody.mock.calls[0]?.[0]);
    expect(writeBody.mock.calls[1]?.[0]).toMatchObject({ onlyIfEmpty: true });
    expect(creates).toHaveLength(1);
  });

  it('offers the new note once after a partial save and keeps the text available for recovery', async () => {
    writeBody.mockResolvedValueOnce({ ok: false, error: 'Offline' });
    const { user, menu, creates } = setup();
    await menu('Create note');
    const dialog = within(await screen.findByRole('dialog', { name: 'Create note' }));
    await user.selectOptions(dialog.getByLabelText('Save in'), STUB_WORKSPACE_ID);
    await user.type(dialog.getByLabelText('Note title'), 'Reviewed title');
    await user.click(dialog.getByRole('button', { name: 'Create note' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/body could not be saved/);
    expect(dialog.getByRole('button', { name: 'Open note' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: 'Create note' })).toBeNull();
    expect(dialog.getByLabelText('Note text')).toHaveValue(message.text);
    expect(creates).toHaveLength(1);
  });

  it('bookmarks and undoes without posting any of the text or opening a copy dialog', async () => {
    const { user, menu, changes, creates } = setup();
    await menu('Bookmark message');
    expect(await screen.findByText('Message bookmarked')).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    await waitFor(() => {
      expect(changes).toEqual([
        { target, action: 'bookmark' },
        { target, action: 'unbookmark' },
      ]);
    });
    expect(creates).toEqual([]);
  });

  it('keeps the bookmark reversal available after a refusal', async () => {
    const { user, menu, changes } = setup({ refuseUndo: true });
    await menu('Bookmark message');
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/Check your saved messages/)).toBeVisible();
    expect(changes).toEqual([{ target, action: 'bookmark' }]);
    await user.click(screen.getByRole('button', { name: 'Retry Undo' }));
    await waitFor(() => {
      expect(changes).toEqual([
        { target, action: 'bookmark' },
        { target, action: 'unbookmark' },
      ]);
    });
  });

  it('copies a link without any message text and makes no changes to the conversation', async () => {
    const { menu, creates, changes } = setup();
    await menu('Copy message link');
    expect(await screen.findByText(/Link copied\. Chat access is unchanged/)).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe(
      window.location.origin + messageHref(target, message.position),
    );
    expect(creates).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('rejects past times locally and sends a future time as UTC', async () => {
    const { user, menu, changes } = setup();
    await menu('Remind me');
    const dialog = within(await screen.findByRole('dialog', { name: 'Remind me' }));
    const field = dialog.getByLabelText('Date and time');
    await expect(flushPendingWork()).resolves.toBeUndefined();
    fireEvent.change(field, { target: { value: '2000-01-01T08:30' } });
    await expect(flushPendingWork()).rejects.toThrow('unsaved');
    await user.click(dialog.getByRole('button', { name: 'Set reminder' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/future/);
    expect(changes).toEqual([]);
    fireEvent.change(field, { target: { value: '2099-02-14T14:35' } });
    await user.click(dialog.getByRole('button', { name: 'Set reminder' }));
    await waitFor(() => {
      expect(changes).toEqual([
        { target, action: 'remind', remindAt: new Date(2099, 1, 14, 14, 35).toISOString() },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Remind me' })).toBeNull();
    });
    await expect(flushPendingWork()).resolves.toBeUndefined();
  });

  it('finds a message on an otherwise empty shelf and loads the original outside the latest direct page', async () => {
    const { user, earlierReads } = setup({
      url: `${workspace}/bookmarks`,
      rows: [saved],
      earlier: true,
    });
    const link = await screen.findByRole('link', { name: /Check the mobile layout/ });
    expect(link).toHaveAttribute('href', messageHref(target, 5));
    const search = screen.getByRole('searchbox', { name: 'Search bookmarks' });
    await user.type(search, 'absent');
    expect(screen.getByText('No matches')).toBeVisible();
    await user.clear(search);
    await user.click(await screen.findByRole('link', { name: /Check the mobile layout/ }));
    expect(await screen.findByText(message.text)).toBeVisible();
    expect(screen.getByText('The latest reply.')).toBeVisible();
    expect(earlierReads).toEqual(['6']);
  });

  it('keeps newer direct messages unread until the reader returns to the end', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
      this: Element,
    ) {
      const log = this.closest('[role="log"]');
      if (!log) return;
      Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1200 });
      log.scrollTop = 100;
    });
    try {
      const { user, marked } = setup({ url: messageHref(target, 5), earlier: true, unread: 4 });
      const jump = await screen.findByRole('button', { name: 'Jump to latest message' });
      expect(jump).toHaveTextContent('4 unread');
      expect(marked).toEqual([]);
      await user.click(jump);
      await waitFor(() => {
        expect(marked).toEqual([{ through: 99 }]);
      });
    } finally {
      scroll.mockRestore();
    }
  });

  it('drops saved previews when the workspace reports access was revoked', async () => {
    const rows: ChatFollowUp[] = [{ ...saved, kind: 'group' }];
    setup({ url: `${workspace}/bookmarks`, rows });
    expect(await screen.findByRole('link', { name: /Check the mobile layout/ })).toBeVisible();
    rows.splice(0);
    fireEvent.focus(window);
    expect(await screen.findByText('No bookmarks yet')).toBeVisible();
    expect(screen.queryByText(message.text)).toBeNull();
  });

  it('resolves a personal reminder from Notifications against the current saved address', async () => {
    const { user } = setup({
      url: workspace,
      notify: true,
      rows: [{ ...saved, remindAt: conversation.updatedAt }],
    });
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Notifications' }));
    await user.click(dialog.getByRole('button', { name: /Message reminder/ }));
    expect(await screen.findByText(message.text)).toBeVisible();
  });

  it('shows an unavailable state when a reminder no longer has a readable source', async () => {
    setup({ url: `${workspace}/chats?followUp=${saved.id}` });
    expect(await screen.findByText(/reminder or its message is no longer available/)).toBeVisible();
    expect(screen.queryByText(message.text)).toBeNull();
  });
});

describe('original message links', () => {
  it('accepts exact local destinations only and distinguishes companion profiles and direct message positions', () => {
    const origin = window.location.origin;
    for (const kind of ['direct', 'group', 'thread', 'pet'] as const) {
      const address = {
        ...target,
        kind,
        messageId: kind === 'pet' ? 'chat:turn-7' : target.messageId,
      };
      const relative = messageHref(address, 5);
      const url = origin + relative;
      const parsed = parseMessageHref(url, origin);
      expect(parsed?.workspaceId).toBe(STUB_WORKSPACE_ID);
      expect(parsed?.params.get('at')).toBe(address.messageId);
      expect(parsed?.params.get(kind === 'pet' ? 'profile' : kind)).toBe(target.conversationId);
      expect(parsed?.params.get('position')).toBe(kind === 'direct' ? '5' : null);
      expect(parseMessageHref('https://example.test' + relative, origin)).toBeNull();
      expect(parseMessageHref(url + '&tab=automations', origin)).toBeNull();
      expect(parseMessageHref(url + '&group=' + target.conversationId, origin)).toBeNull();
      expect(parseMessageHref(url.replace(target.conversationId, 'invalid'), origin)).toBeNull();
    }
  });
});
