import { createNixClient, type NixClient, type NotificationDto } from '@nix/api-client';
import { idleChanges } from '@nix/web-foundation/testing/api-stub';
import { StatusLine, UndoProvider } from '@nix/ui';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { groupByDay, groupComments } from '../../../shell/notifications/group-notifications';
import { NotificationInboxPanel } from '../../../shell/notifications/notification-inbox-panel';
import { useNotificationsInbox } from '../../../shell/notifications/use-notifications-inbox';

const ITEM = '55555555-5555-4555-8555-555555555555';
const WORKSPACE = '77777777-7777-4777-8777-777777777777';
const COMMENT = '88888888-8888-4888-8888-888888888888';
const RUN = '99999999-9999-4999-8999-999999999999';
const DECISION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date().toISOString();

function note(id: string, overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id,
    kind: 'system',
    title: `Notice ${id.slice(0, 4)}`,
    body: '',
    itemId: null,
    workspaceId: null,
    createdAt: NOW,
    readAt: null,
    ...overrides,
  };
}

const ids = {
  plain: '11111111-1111-4111-8111-111111111111',
  due: '22222222-2222-4222-8222-222222222222',
  comment: '33333333-3333-4333-8333-333333333333',
  message: '44444444-4444-4444-8444-444444444444',
  pet: '66666666-6666-4666-8666-666666666666',
};

it('folds only comments on the same note, with no loss of notification actions', () => {
  const comment = {
    kind: 'comment' as const,
    itemId: ITEM,
    workspaceId: WORKSPACE,
    commentId: COMMENT,
  };
  const first = note(ids.comment, comment);
  const old = note(ids.plain, comment);
  const review = note(ids.due, { ...comment, collaboration: true, commentId: null });
  const other = note(ids.message, { ...comment, itemId: RUN });
  expect(groupComments([first, review, other, old])).toEqual([
    { first, earlier: [old] },
    { first: review, earlier: [] },
    { first: other, earlier: [] },
  ]);
});

const run = (status: string, proposalStatus: string) => ({
  id: RUN,
  itemId: ITEM,
  workspaceId: WORKSPACE,
  brief: 'Tidy the title.',
  sourceItemIds: [],
  abilities: ['task.rename'],
  workspaceScope: false,
  status,
  revision: 1,
  question: null,
  proposals: [
    {
      id: DECISION,
      capability: 'task.rename',
      description: 'Rename the task',
      preview: { from: 'Old title', to: 'New title' },
      status: proposalStatus,
    },
  ],
  results: [],
  createdAt: NOW,
  updatedAt: NOW,
});

const wireItem = {
  id: ITEM,
  workspaceId: WORKSPACE,
  parentId: null,
  type: 'task',
  title: 'Pay rent',
  hasChildren: false,
  seq: 1,
  lifecycleState: 'active',
  properties: {},
  createdAt: NOW,
  updatedAt: NOW,
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Routes the inbox's own calls; `routes` answers the rest by "METHOD /path". */
function setup(
  inbox: readonly NotificationDto[],
  routes: Record<string, () => Response> = {},
): { client: NixClient; calls: Call[] } {
  const calls: Call[] = [];
  const all = inbox.map((entry) => ({ ...entry }));
  let held = [...all];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const key = `${method} ${url.pathname}`;
    if (url.pathname === '/api/v1/me/changes/stream')
      return Promise.resolve(idleChanges(init?.signal));
    calls.push({ method, path: url.pathname, body });
    const snooze = /notifications\/([^/]+)\/snooze$/.exec(url.pathname);
    if (snooze !== null && !routes[key]) {
      const until = (body as { until: string | null }).until;
      held = until === null ? [...all] : held.filter((entry) => entry.id !== snooze[1]);
      return Promise.resolve(
        json({ unread: held.filter((entry) => entry.readAt === null).length }),
      );
    }
    const read = /notifications\/([^/]+)\/read$/.exec(url.pathname);
    if (read !== null && !routes[key]) {
      held = held.map((entry) => (entry.id === read[1] ? { ...entry, readAt: NOW } : entry));
      return Promise.resolve(
        json({ unread: held.filter((entry) => entry.readAt === null).length }),
      );
    }
    if (url.pathname === '/api/v1/me/notifications' && !routes[key]) {
      return Promise.resolve(
        json({
          items: held,
          nextCursor: null,
          unread: held.filter((entry) => entry.readAt === null).length,
          revision: 1,
        }),
      );
    }
    const route = routes[key];
    return Promise.resolve(route ? route() : json({ code: 'unrouted', key }, 404));
  });
  vi.stubGlobal('fetch', fetchMock);
  const client = createNixClient({
    baseUrl: 'https://nix.test',
    tokens: {
      getAccessToken: () => Promise.resolve('token'),
      refreshAccessToken: () => Promise.resolve('token'),
    },
  });
  return { client, calls };
}

function Harness(): ReactElement {
  const inbox = useNotificationsInbox();
  const [statusHost, setStatusHost] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <NotificationInboxPanel
        statusHost={setStatusHost}
        open
        onClose={() => undefined}
        inbox={inbox}
        onOpenItem={() => undefined}
      />
      <StatusLine portalTarget={statusHost} />
    </>
  );
}

function open(client: NixClient): void {
  render(
    <ApiClientOverrideProvider client={client}>
      <MemoryRouter>
        <UndoProvider>
          <Harness />
        </UndoProvider>
      </MemoryRouter>
    </ApiClientOverrideProvider>,
  );
}

const rowOf = (title: string): HTMLElement => {
  const li = screen.getByRole('button', { name: new RegExp(title) }).closest('li');
  if (li === null) throw new Error('row not found');
  return li;
};

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('notification actions', () => {
  it('offers each row only the actions that fit its kind', async () => {
    const { client } = setup([
      note(ids.plain, { title: 'Plain notice' }),
      note(ids.due, {
        kind: 'reminder',
        title: 'Pay rent',
        itemId: ITEM,
        workspaceId: WORKSPACE,
        taskDue: true,
      }),
      note(ids.comment, {
        kind: 'comment',
        title: 'Ana replied',
        itemId: ITEM,
        workspaceId: WORKSPACE,
        commentId: COMMENT,
      }),
      note(ids.message, {
        kind: 'message',
        title: 'Bo sent a message',
        itemId: ITEM,
        workspaceId: WORKSPACE,
      }),
      note(ids.pet, {
        title: 'Companion needs approval',
        itemId: ITEM,
        workspaceId: WORKSPACE,
        petDecision: { runId: RUN, decisionId: DECISION, kind: 'proposal' },
      }),
    ]);
    open(client);
    await screen.findByText('Plain notice');

    const names = (title: string): string[] =>
      within(rowOf(title))
        .getAllByRole('button')
        .slice(1)
        .map((button) => button.textContent);
    expect(names('Plain notice')).toEqual(['Mark read', 'Snooze']);
    expect(names('Pay rent')).toEqual(['Mark done', 'Mark read', 'Snooze']);
    expect(names('Ana replied')).toEqual(['Reply', 'Mark read', 'Snooze']);
    expect(names('Bo sent a message')).toEqual(['Reply', 'Mark read', 'Snooze']);
    expect(names('Companion needs approval')).toEqual(['Review change', 'Mark read', 'Snooze']);
  });

  it('snoozes at once, undoes from the notice, and puts the row back when refused', async () => {
    const user = userEvent.setup();
    const { client, calls } = setup([note(ids.plain, { title: 'Plain notice' })]);
    open(client);
    await screen.findByText('Plain notice');

    await user.click(within(rowOf('Plain notice')).getByRole('button', { name: /Snooze/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Tomorrow morning' }));
    await waitFor(() => {
      expect(screen.queryByText('Plain notice')).not.toBeInTheDocument();
    });
    const snooze = calls.find((call) => call.path.endsWith('/snooze'));
    expect(new Date((snooze?.body as { until: string }).until).getHours()).toBe(9);

    const modal = screen.getByRole('dialog', { name: 'Notifications' });
    await user.click(await within(modal).findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Plain notice')).toBeVisible();
    expect(calls.filter((call) => call.path.endsWith('/snooze')).at(-1)?.body).toEqual({
      until: null,
    });
  });

  it('rolls a refused snooze back', async () => {
    const user = userEvent.setup();
    const { client } = setup([note(ids.plain, { title: 'Plain notice' })], {
      [`POST /api/v1/me/notifications/${ids.plain}/snooze`]: () => json({ code: 'x' }, 500),
    });
    open(client);
    await screen.findByText('Plain notice');
    await user.click(within(rowOf('Plain notice')).getByRole('button', { name: /Snooze/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Later today' }));
    expect(await screen.findByText('Plain notice')).toBeVisible();
    expect(await screen.findByText('Could not snooze that notification.')).toBeVisible();
  });

  it('waits for older pages before claiming that no unread notifications exist', async () => {
    const user = userEvent.setup();
    let first = true;
    const { client } = setup([], {
      'GET /api/v1/me/notifications': () => {
        const earlier = first;
        first = false;
        return json({
          items: [
            earlier ? note(ids.plain, { readAt: NOW }) : note(ids.due, { title: 'Unread later' }),
          ],
          nextCursor: earlier ? 'older' : null,
          unread: 1,
          revision: 1,
        });
      },
    });
    open(client);
    await user.click(await screen.findByRole('button', { name: 'Unread' }));
    expect(screen.queryByText(/Nothing unread/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Unread later')).toBeVisible();
  });

  it('keeps a refused notification read out of the Undo history', async () => {
    const user = userEvent.setup();
    const { client } = setup([note(ids.plain, { title: 'Plain notice' })], {
      [`POST /api/v1/me/notifications/${ids.plain}/read`]: () => json({ code: 'busy' }, 409),
    });
    open(client);
    await screen.findByText('Plain notice');
    await user.click(within(rowOf('Plain notice')).getByRole('button', { name: 'Mark read' }));
    expect(await screen.findByText('Could not mark this notification as read.')).toBeVisible();
    expect(within(rowOf('Plain notice')).getByRole('button', { name: 'Mark read' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('retries only the notification when the task was already restored', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const { client, calls } = setup(
      [note(ids.due, { kind: 'reminder', title: 'Pay rent', itemId: ITEM, taskDue: true })],
      {
        [`GET /api/v1/items/${ITEM}`]: () =>
          json({ ...wireItem, properties: { completion: false } }),
        [`PATCH /api/v1/items/${ITEM}/properties`]: () => json(wireItem),
        [`POST /api/v1/me/notifications/${ids.due}/snooze`]: () =>
          ++attempts === 1 ? json({ code: 'locked' }, 409) : json({ unread: 1 }),
      },
    );
    open(client);
    await screen.findByText('Pay rent');
    await user.click(within(rowOf('Pay rent')).getByRole('button', { name: 'Mark done' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    const retry = await screen.findByRole('button', { name: 'Retry Undo' });
    expect(screen.queryByText(/Undid:/)).toBeNull();
    await user.click(retry);
    expect(await screen.findByText(/Undid: Marked Pay rent done/)).toBeVisible();
    expect(attempts).toBe(2);
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(2);
  });

  it('marks read with an Undo that brings it back unread', async () => {
    const user = userEvent.setup();
    const { client, calls } = setup([note(ids.plain, { title: 'Plain notice' })]);
    open(client);
    await screen.findByText('Plain notice');
    await user.click(within(rowOf('Plain notice')).getByRole('button', { name: 'Mark read' }));
    await waitFor(() => {
      expect(within(rowOf('Plain notice')).queryByRole('button', { name: 'Mark read' })).toBeNull();
    });
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(
        calls.some(
          (call) => call.path.endsWith('/snooze') && JSON.stringify(call.body) === '{"until":null}',
        ),
      ).toBe(true);
    });
  });

  it('marks a due task done, shows it, and undoes it', async () => {
    const user = userEvent.setup();
    const { client, calls } = setup(
      [note(ids.due, { kind: 'reminder', title: 'Pay rent', itemId: ITEM, taskDue: true })],
      {
        [`GET /api/v1/items/${ITEM}`]: () =>
          json({ ...wireItem, properties: { completion: false } }),
        [`PATCH /api/v1/items/${ITEM}/properties`]: () => json(wireItem),
      },
    );
    open(client);
    await screen.findByText('Pay rent');
    await user.click(within(rowOf('Pay rent')).getByRole('button', { name: 'Mark done' }));
    expect(await within(rowOf('Pay rent')).findByText('Done')).toBeVisible();
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      properties: { completion: true },
    });
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PATCH').at(-1)?.body).toEqual({
        properties: { completion: false },
      });
    });
    expect(
      await within(rowOf('Pay rent')).findByRole('button', { name: 'Mark done' }),
    ).toBeEnabled();
  });

  it('shows a refused Mark done as an error and restores the button', async () => {
    const user = userEvent.setup();
    const { client } = setup(
      [note(ids.due, { kind: 'reminder', title: 'Pay rent', itemId: ITEM, taskDue: true })],
      {
        [`GET /api/v1/items/${ITEM}`]: () => json(wireItem),
        [`PATCH /api/v1/items/${ITEM}/properties`]: () =>
          json({ code: 'no', detail: 'Refused' }, 403),
      },
    );
    open(client);
    await screen.findByText('Pay rent');
    await user.click(within(rowOf('Pay rent')).getByRole('button', { name: 'Mark done' }));
    expect(await within(rowOf('Pay rent')).findByRole('alert')).toBeVisible();
    expect(within(rowOf('Pay rent')).getByRole('button', { name: 'Mark done' })).toBeEnabled();
  });

  it('replies to a message with one line and Enter', async () => {
    const user = userEvent.setup();
    const { client, calls } = setup(
      [
        note(ids.message, {
          kind: 'message',
          title: 'Bo sent a message',
          itemId: ITEM,
          workspaceId: WORKSPACE,
        }),
      ],
      {
        [`POST /api/v1/items/${ITEM}/messages`]: () =>
          json({ id: ids.plain, threadId: ITEM, parentId: ITEM, created: true, pets: [] }, 201),
      },
    );
    open(client);
    await screen.findByText('Bo sent a message');
    await user.click(within(rowOf('Bo sent a message')).getByRole('button', { name: 'Reply' }));
    await user.type(screen.getByRole('textbox', { name: /Reply to/ }), 'On my way{Enter}');
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/messages'))?.body).toMatchObject({
        text: 'On my way',
      });
    });
  });

  it('replies to the thread that holds the comment', async () => {
    const user = userEvent.setup();
    const thread = {
      id: '12121212-1212-4212-8212-121212121212',
      anchorStart: null,
      anchorEnd: null,
      quote: null,
      resolvedAt: null,
      resolvedBy: null,
      resolvedByName: null,
      comments: [
        {
          id: '12121212-1212-4212-8212-121212121212',
          authorId: ids.plain,
          authorName: 'Me',
          importedAuthor: null,
          body: 'Hi',
          mentionIds: [],
          createdAt: NOW,
          editedAt: null,
          deleted: false,
        },
        {
          id: COMMENT,
          authorId: ids.due,
          authorName: 'Ana',
          importedAuthor: null,
          body: 'Hello',
          mentionIds: [],
          createdAt: NOW,
          editedAt: null,
          deleted: false,
        },
      ],
    };
    const { client, calls } = setup(
      [
        note(ids.comment, {
          kind: 'comment',
          title: 'Ana replied',
          itemId: ITEM,
          workspaceId: WORKSPACE,
          commentId: COMMENT,
        }),
      ],
      {
        [`GET /api/v1/items/${ITEM}/comments`]: () =>
          json({ revision: 1, threads: [thread], canComment: true, enabled: true }),
        [`POST /api/v1/items/${ITEM}/comments/${thread.id}/replies`]: () => json(thread, 201),
      },
    );
    open(client);
    await screen.findByText('Ana replied');
    await user.click(within(rowOf('Ana replied')).getByRole('button', { name: 'Reply' }));
    await user.type(screen.getByRole('textbox', { name: /Reply to/ }), 'Thanks{Enter}');
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/replies'))?.body).toMatchObject({
        body: 'Thanks',
      });
    });
  });

  it('shows what a companion wants to change before any Approve exists, then approves through the run', async () => {
    const user = userEvent.setup();
    let status = 'pending';
    const { client, calls } = setup(
      [
        note(ids.pet, {
          title: 'Companion needs approval',
          itemId: ITEM,
          workspaceId: WORKSPACE,
          petDecision: { runId: RUN, decisionId: DECISION, kind: 'proposal' },
        }),
      ],
      {
        [`GET /api/v1/items/${ITEM}/pet-runs/${RUN}`]: () =>
          json(run('waiting_for_approval', status)),
        [`POST /api/v1/items/${ITEM}/pet-runs/${RUN}/proposals/${DECISION}/decision`]: () => {
          status = 'approved';
          return json(run('running', 'approved'));
        },
      },
    );
    open(client);
    await screen.findByText('Companion needs approval');
    expect(screen.queryByRole('button', { name: /Rename task|Approve/ })).toBeNull();

    await user.click(
      within(rowOf('Companion needs approval')).getByRole('button', { name: 'Review change' }),
    );
    expect((await screen.findAllByText('New title')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Old title').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Rename task' }));
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/decision'))?.body).toEqual({
        approve: true,
      });
    });
  });
});

describe('grouping', () => {
  it('groups by day, newest day first, unread before read inside a day', () => {
    const now = new Date(2026, 10, 30, 12);
    const at = (days: number, hours: number): string =>
      new Date(2026, 10, 30 - days, hours).toISOString();
    const groups = groupByDay(
      [
        note(ids.plain, { createdAt: at(0, 9), readAt: at(0, 10) }),
        note(ids.due, { createdAt: at(0, 8) }),
        note(ids.comment, { createdAt: at(1, 9) }),
        note(ids.message, { createdAt: at(5, 9) }),
      ],
      now,
    );
    expect(groups.map((group) => group.label).slice(0, 2)).toEqual(['Today', 'Yesterday']);
    expect(groups[0]?.items.map((entry) => entry.id)).toEqual([ids.due, ids.plain]);
    expect(groups).toHaveLength(3);
  });

  it('filters to unread and says when nothing is left', async () => {
    const user = userEvent.setup();
    const { client } = setup([note(ids.plain, { title: 'Plain notice', readAt: NOW })]);
    open(client);
    await screen.findByText('Plain notice');
    await user.click(screen.getByRole('button', { name: 'Unread' }));
    expect(screen.queryByText('Plain notice')).not.toBeInTheDocument();
    expect(screen.getByText(/all caught up/i)).toBeVisible();
  });
});
