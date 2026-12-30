import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readGroupChat, type Item } from '@nix/api-client';
import { LinkedMessage } from '@nix/web-foundation/layout/chat-message-actions';
import { MessageView } from '../../messages/message-view';

const PET = '33333333-3333-4333-8333-333333333333';
const ITEM = '11111111-1111-4111-8111-111111111111';
const execute = vi.fn();
const query = vi.fn();
const paginate = vi.fn();
const client = {
  execute,
  query,
  paginate,
  cache: { subscribeInvalidation: () => () => undefined },
};

vi.mock('@nix/web-pets/pets/pet-avatar', () => ({
  PetAvatar: ({ label, state }: { label: string; state?: string }) => (
    <span data-testid="pet-avatar" data-state={state}>
      {label}
    </span>
  ),
}));

vi.mock('@nix/web-pets/pets/work-tools/pet-work-tools', () => ({
  PetWorkTools: (props: {
    messageId?: string;
    petId: string;
    runtime: { tools?: { id: string }[] };
  }) => (
    <div data-testid="pet-work-tools">{`${props.petId} ${props.messageId ?? ''} ${props.runtime.tools?.map((tool) => tool.id).join() ?? ''}`}</div>
  ),
}));

vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => client,
}));

const ai = vi.hoisted(() => ({ configured: true }));
vi.mock('@nix/web-platform/api/use-ai-configured', () => ({
  useAiConfigured: () => ai.configured,
}));
beforeEach(() => {
  ai.configured = true;
});

const message = {
  id: ITEM,
  workspaceId: '22222222-2222-4222-8222-222222222222',
  type: 'message',
  createdAt: '2026-11-27T00:00:00.000Z',
  properties: {
    $message: JSON.stringify({
      text: 'hello',
      author: { id: PET, kind: 'person', name: 'Ada', via: 'Claude' },
      to: [{ id: PET, kind: 'pet', name: 'Pip' }],
    }),
  },
};

function snapshot(
  pets: readonly object[],
  replies: readonly ReturnType<typeof reply>[] = [],
  root: { id: string } = message,
  selectedId = root.id,
) {
  return {
    root,
    ...('type' in root && root.type === 'chat' ? { groupCreatorId: ME } : {}),
    selectedId,
    older: replies.length > 300,
    replies: replies
      .slice(-300)
      .map(({ id, createdAt, properties }) => ({ id, createdAt, message: properties.$message })),
    turns: pets.length ? [{ messageId: root.id, pets }] : [],
  };
}

describe('a message that addressed a companion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/thread'))
        return Promise.resolve(
          snapshot([{ petId: PET, name: 'Pip', status: 'pending', reason: null, expiresAt: null }]),
        );
      if (endpoint.path?.endsWith('/notifications')) return Promise.resolve({ items: [] });
      return Promise.resolve(message);
    });
    execute.mockResolvedValue({
      petId: PET,
      name: 'Pip',
      status: 'working',
      reason: null,
      expiresAt: null,
    });
  });

  it('loads a reply, its root and its pending states with one interactive thread read', async () => {
    const replyId = '55555555-5555-4555-8555-555555555555';
    const answer = {
      root: message,
      selectedId: replyId,
      older: false,
      replies: [
        {
          id: replyId,
          createdAt: message.createdAt,
          message: JSON.stringify({
            text: 'Will do',
            author: { id: PET, kind: 'person', name: 'Ada' },
            to: [],
          }),
        },
      ],
      turns: [
        {
          messageId: ITEM,
          pets: [{ petId: PET, name: 'Pip', status: 'pending', reason: null, expiresAt: null }],
        },
      ],
    };
    query.mockImplementation(({ path }: { path: string }) =>
      Promise.resolve(
        path.endsWith('/thread')
          ? answer
          : path.endsWith('/notifications')
            ? { items: [] }
            : message,
      ),
    );
    render(<MessageView itemId={replyId} />);
    expect(await screen.findByText(/Pip is waiting for your approval/)).toBeTruthy();
    expect(screen.getByText('Will do')).toBeTruthy();
    const paths = query.mock.calls.map(([endpoint]) => (endpoint as { path: string }).path);
    expect(paths.filter((path) => path.endsWith('/thread'))).toEqual([
      `/api/v1/items/${replyId}/thread`,
    ]);
    expect(paths.some((path) => path.endsWith('/pet-turns'))).toBe(false);
    expect(paginate).not.toHaveBeenCalled();
  });

  it.each([403, 404])(
    'offers the same way back for a blocked or missing group (%s)',
    async (status) => {
      const { NixApiError } = await import('@nix/api-client');
      const back = vi.fn();
      query.mockRejectedValue(NixApiError.fromStatus(status));
      render(<MessageView itemId={ITEM} onBackToChats={back} />);
      expect(
        await screen.findByRole('heading', { name: 'This chat is unavailable' }),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Back to chats' }));
      expect(back).toHaveBeenCalledOnce();
    },
  );

  it('does not walk the tree when a combined read fails and retries only on request', async () => {
    const user = userEvent.setup();
    let requests = 0;
    query.mockImplementation(({ path }: { path: string }) => {
      if (!path.endsWith('/thread')) return Promise.resolve(message);
      requests += 1;
      return requests === 1
        ? Promise.reject(new Error('Unavailable'))
        : Promise.resolve({
            root: message,
            selectedId: ITEM,
            older: false,
            replies: [],
            turns: [],
          });
    });
    render(<MessageView itemId={ITEM} />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(requests).toBe(1);
    await user.click(retry);
    expect(await screen.findByText('hello')).toBeTruthy();
    expect(requests).toBe(2);
    expect(paginate).not.toHaveBeenCalled();
  });

  it('shows the waiting companion to its owner with Approve and Dismiss', async () => {
    const user = userEvent.setup();
    render(<MessageView itemId={ITEM} />);
    expect(await screen.findByText(/Pip is waiting for your approval/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/api/v1/items/${ITEM}/pet-turns/${PET}/approve`,
    });
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(execute.mock.calls[1]?.[0]).toMatchObject({
      path: `/api/v1/items/${ITEM}/pet-turns/${PET}/dismiss`,
    });
  });

  it('says why an approval did not start the turn', async () => {
    execute.mockRejectedValue(new Error('Disconnected'));
    const user = userEvent.setup();
    render(<MessageView itemId={ITEM} />);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('offers the skills of the item that holds the chat, and reads them from that item', async () => {
    const HOLDER = '44444444-4444-4444-8444-444444444444';
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/thread')) {
        const root = { ...message, parentId: HOLDER };
        return Promise.resolve(snapshot([], [], root));
      }
      if (endpoint.path?.endsWith('/notifications')) return Promise.resolve({ items: [] });
      if (endpoint.path?.endsWith('/skills')) return Promise.resolve([]);
      return Promise.resolve(message);
    });
    render(<MessageView itemId={ITEM} />);
    expect(await screen.findByRole('button', { name: /Skills/ })).toBeTruthy();
    await waitFor(() => {
      expect(
        query.mock.calls.some(
          ([endpoint]) => (endpoint as { path?: string }).path === `/api/v1/items/${HOLDER}/skills`,
        ),
      ).toBe(true);
    });
  });

  it('reserves the taller reply footer across panes and clears it on exit', async () => {
    const property = '--message-composer-clearance';
    const clearance = () => document.documentElement.style.getPropertyValue(property);
    const first = render(<MessageView itemId={ITEM} />);
    const second = render(<MessageView itemId={ITEM} />);
    const firstButton = await within(first.container).findByRole('button', { name: 'Send' });
    const secondButton = await within(second.container).findByRole('button', { name: 'Send' });
    const firstFooter = firstButton.closest('footer');
    const secondFooter = secondButton.closest('footer');
    if (!firstFooter || !secondFooter) throw new Error('Expected both reply footers');
    const measure = (inset: number) =>
      DOMRect.fromRect({ y: window.innerHeight - inset, height: 64, width: 600 });
    vi.spyOn(firstFooter, 'getBoundingClientRect').mockReturnValue(measure(160));
    const secondRect = vi
      .spyOn(secondFooter, 'getBoundingClientRect')
      .mockReturnValue(measure(120));
    window.dispatchEvent(new Event('resize'));
    expect(clearance()).toBe('160px');
    first.unmount();
    expect(clearance()).toBe('120px');
    secondRect.mockReturnValue(measure(96));
    window.dispatchEvent(new Event('nix-mobile-nav-resized'));
    expect(clearance()).toBe('96px');
    second.unmount();
    expect(clearance()).toBe('');
  });

  it('recovers the participants’ turn status when the first read fails', async () => {
    let firstRead = true;
    query.mockImplementation((endpoint: { path: string }) => {
      if (endpoint.path.endsWith('/thread')) {
        if (firstRead) {
          firstRead = false;
          return Promise.reject(new Error('Disconnected'));
        }
        return Promise.resolve(snapshot([{ petId: PET, name: 'Pip', status: 'answered' }]));
      }
      return Promise.resolve(endpoint.path.endsWith('/notifications') ? { items: [] } : message);
    });
    const user = userEvent.setup();
    render(<MessageView itemId={ITEM} />);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Pip answered')).toBeVisible();
    expect(execute).not.toHaveBeenCalled();
  });

  it('offers a fact the companion wants to remember with Remember and Dismiss', async () => {
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/thread'))
        return Promise.resolve(
          snapshot([
            {
              petId: PET,
              name: 'Pip',
              status: 'answered',
              reason: null,
              expiresAt: null,
              memory: 'Prefers metric units',
            },
          ]),
        );
      if (endpoint.path?.endsWith('/notifications')) return Promise.resolve({ items: [] });
      return Promise.resolve(message);
    });
    const user = userEvent.setup();
    render(<MessageView itemId={ITEM} />);
    expect(await screen.findByText(/Wants to remember: Prefers metric units/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remember' }));
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1);
    });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      path: `/api/v1/items/${ITEM}/pet-turns/${PET}/approve`,
    });
  });
});

const ME = '44444444-4444-4444-8444-444444444444';

function reply(id: string, author: object, text: string, at: string) {
  return {
    id,
    workspaceId: message.workspaceId,
    type: 'message',
    createdAt: at,
    properties: { $message: JSON.stringify({ text, author, to: [] }) },
  };
}

describe('the chat', () => {
  function open(
    turns: object[],
    thread: ReturnType<typeof reply>[],
    root: { id: string } = message,
    onQuery?: (path: string) => unknown,
    linked: string | null = null,
  ) {
    query.mockImplementation((endpoint: { path?: string }) => {
      const path = endpoint.path ?? '';
      const custom = onQuery?.(path);
      if (custom !== undefined) return Promise.resolve(custom);
      if (path.endsWith('/preferences'))
        return Promise.resolve({ revision: 0, mutedContainerIds: [] });
      if (path.endsWith('/group-chat')) {
        const group = readGroupChat(root as Item);
        const ownerId =
          (onQuery?.('/thread') as { groupCreatorId?: string } | undefined)?.groupCreatorId ?? ME;
        return Promise.resolve({
          ownerId,
          revision: 0,
          canEdit: true,
          pets: group?.pets ?? [],
          people: (group?.people ?? [{ id: ME, name: 'Ada' }]).map((person) => ({
            ...person,
            active: true,
          })),
        });
      }
      if (path.endsWith('/thread')) return Promise.resolve(snapshot(turns, thread, root));
      if (path.endsWith('/notifications')) return Promise.resolve({ items: [] });
      if (path.endsWith('/me')) return Promise.resolve({ id: ME });
      return Promise.resolve(message);
    });
    return render(
      <MemoryRouter>
        <LinkedMessage value={linked}>
          <MessageView itemId={ITEM} />
        </LinkedMessage>
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    execute.mockResolvedValue({ question: null });
  });

  it('puts the viewer on the right, groups an author and gives companions their avatar', async () => {
    const mine = { id: ME, kind: 'person', name: 'Ada Admin' };
    open(
      [],
      [
        reply('a1', mine, 'one', '2026-11-27T00:01:00.000Z'),
        reply('a2', mine, 'two', '2026-11-27T00:02:00.000Z'),
        reply('a3', { id: PET, kind: 'pet', name: 'Pip' }, 'hi there', '2026-11-27T00:03:00.000Z'),
      ],
    );
    await waitFor(() => {
      expect(screen.getAllByRole('article')).toHaveLength(4);
      expect(screen.getAllByText('You')).toHaveLength(1);
    });
    const articles = screen.getAllByRole('article');
    // The opening message is Ada's too, from another id, so it reads as someone else's.
    expect(articles[1]?.className).toContain('justify-end');
    expect(articles[2]?.className).toContain('justify-end');
    expect(articles[0]?.className).not.toContain('justify-end');
    expect(screen.getByTestId('pet-avatar')).toHaveTextContent('Pip');
    expect(screen.getByTestId('pet-avatar')).toHaveAttribute('data-state', 'idle');
    expect(screen.getByRole('log', { name: 'Conversation' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
  });

  it('shows a typing indicator while a companion works', async () => {
    open([{ petId: PET, name: 'Pip', status: 'working', reason: null, expiresAt: null }], []);
    const typing = await screen.findByRole('status', { name: 'Pip is answering' });
    expect(within(typing).getByTestId('pet-avatar')).toHaveAttribute('data-state', 'working');
  });

  it('points to Settings when the companion has no provider key', async () => {
    open(
      [
        {
          petId: PET,
          name: 'Pip',
          status: 'failed',
          reason: 'Add a key.',
          expiresAt: null,
          code: 'pets.no_provider_key',
        },
      ],
      [],
    );
    const link = await screen.findByRole('link', { name: /provider key/ });
    expect(link.getAttribute('href')).toBe(`/w/${message.workspaceId}/settings?tab=pets`);
  });

  it('reads an old sharing_required failure and offers to try again', async () => {
    open(
      [
        {
          petId: PET,
          name: 'Pip',
          status: 'failed',
          reason: 'Review sharing.',
          expiresAt: null,
          code: 'pets.sharing_required',
        },
      ],
      [],
    );
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('opens a reply as the whole thread, from its first message', async () => {
    const REPLY = '55555555-5555-4555-8555-555555555555';
    const user = userEvent.setup();
    const opened = reply(
      REPLY,
      { id: ME, kind: 'person', name: 'Ada' },
      'the reply',
      message.createdAt,
    );
    query.mockImplementation(({ path }: { path: string }) => {
      if (path === `/api/v1/items/${REPLY}/thread`)
        return Promise.resolve(snapshot([], [opened], message, REPLY));
      return Promise.resolve({ items: [] });
    });
    execute.mockResolvedValue({
      message: reply('next', { id: ME, kind: 'person', name: 'Ada' }, 'another', message.createdAt),
      pets: [],
      budget: null,
    });
    render(<MessageView itemId={REPLY} />);
    expect(await screen.findByText('the reply')).toBeVisible();
    expect(screen.getByText('hello')).toBeVisible();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'another');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(execute.mock.calls[0]?.[0]).toMatchObject({ path: `/api/v1/items/${ITEM}/messages` });
    });
    expect(paginate).not.toHaveBeenCalled();
  });

  describe('on a group chat item', () => {
    const CHAT = ITEM;
    const chat = {
      id: CHAT,
      workspaceId: message.workspaceId,
      type: 'chat',
      title: 'Planning',
      parentId: null,
      createdAt: '2026-11-27T00:00:00.000Z',
      properties: { $chat: JSON.stringify({ pets: [{ id: PET, name: 'Pip' }] }) },
    };
    const pets = {
      settings: { profiles: [{ id: PET, name: 'Pip', appearance: {} }] },
    };
    const onChat = (path: string): unknown =>
      path.endsWith('/pets/settings') ? pets : path.endsWith('/skills') ? [] : undefined;

    const eli = '55555555-5555-4555-8555-555555555555';
    const groupWithPeople = {
      ...chat,
      properties: {
        $chat: JSON.stringify({
          pets: [{ id: PET, name: 'Pip' }],
          people: [
            { id: ME, name: 'Ada' },
            { id: eli, name: 'Eli' },
          ],
        }),
      },
    };

    it.each([403, 404])(
      'resolves a shared item for each reader and hides a refused title (%i)',
      async (status) => {
        const { NixApiError } = await import('@nix/api-client');
        const allowed = '66666666-6666-4666-8666-666666666666';
        const privateId = '77777777-7777-4777-8777-777777777777';
        const workspace = `/w/${chat.workspaceId}`;
        const link = `${window.location.origin}${workspace}?item=`;
        const post = reply(
          'shared',
          { id: eli, name: 'Eli', kind: 'person' },
          `Review these\n${link}${allowed}\n${link}${privateId}`,
          message.createdAt,
        );
        open([], [post], groupWithPeople, (path) => {
          if (path === `/api/v1/items/${allowed}`)
            return {
              id: allowed,
              workspaceId: chat.workspaceId,
              lifecycleState: 'active',
              title: 'Daily notes',
            };
          if (path === `/api/v1/items/${privateId}`)
            return Promise.reject(NixApiError.fromStatus(status));
          return onChat(path);
        });
        expect(
          await screen.findByRole('link', { name: 'Daily notes, Open in workspace' }),
        ).toHaveAttribute('href', `${workspace}?item=${allowed}`);
        expect(
          await screen.findByRole('link', { name: 'Workspace item, Unavailable' }),
        ).toHaveAttribute('href', `${workspace}?item=${privateId}`);
        expect(query).toHaveBeenCalledWith(
          expect.objectContaining({ path: `/api/v1/items/${privateId}` }),
          expect.objectContaining({ forceRefresh: true }),
        );
      },
    );

    it('lets a viewer inspect the roster and leave with their own membership revision', async () => {
      const user = userEvent.setup();
      open([], [], groupWithPeople, (path) => {
        if (path.endsWith('/group-chat'))
          return {
            ownerId: eli,
            canEdit: false,
            revision: 5,
            people: [
              { id: eli, name: 'Eli', active: true },
              { id: ME, name: 'Ada', active: true },
            ],
            pets: [{ id: PET, name: 'Pip' }],
          };
        return onChat(path);
      });
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      const modal = within(await screen.findByRole('dialog', { name: 'Group details' }));
      expect(await modal.findByText('Eli')).toBeVisible();
      expect(modal.getByText('Owner')).toBeVisible();
      expect(modal.getByText('Pip')).toBeVisible();
      expect(modal.queryByRole('button', { name: 'Edit group chat' })).toBeNull();
      expect(modal.queryByRole('button', { name: 'Transfer ownership' })).toBeNull();
      await user.click(modal.getByRole('button', { name: 'Leave group' }));
      expect(await modal.findByText(/lose access/)).toBeVisible();
      expect(execute).not.toHaveBeenCalled();
      await user.click(modal.getByRole('button', { name: 'Leave group' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PATCH',
        body: { action: 'leave', expectedRevision: 5 },
      });
    });

    it('distinguishes an owner leaving from a transfer in place', async () => {
      const user = userEvent.setup();
      open([], [], groupWithPeople, onChat);
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      await user.click(await screen.findByRole('button', { name: 'Leave group' }));
      expect(screen.getByRole('combobox', { name: 'New owner' })).toHaveValue(eli);
      expect(screen.getByText(/personal skills stay with you/)).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(execute).not.toHaveBeenCalled();
      await user.click(await screen.findByRole('button', { name: 'Transfer ownership' }));
      expect(screen.getByText(/stay in the group/)).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PATCH',
        body: { action: 'transfer', expectedRevision: 0, successorId: eli },
      });
    });

    it('mutes just this group and preserves other preferences', async () => {
      const user = userEvent.setup();
      open([], [], groupWithPeople, (path) =>
        path.endsWith('/preferences')
          ? {
              revision: 2,
              timeZone: 'Europe/London',
              habitReminders: true,
              mutedContainerIds: [PET],
            }
          : onChat(path),
      );
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      await screen.findByText('All messages');
      await user.click(screen.getByRole('button', { name: 'Mute group' }));
      expect(await screen.findByText('Muted for you')).toBeVisible();
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PUT',
        body: {
          expectedRevision: 2,
          preferences: {
            timeZone: 'Europe/London',
            habitReminders: true,
            mutedContainerIds: [PET, CHAT],
          },
        },
      });
    });

    it('keeps the group roster out of each timestamp and still names extra recipients', async () => {
      const author = { id: ME, kind: 'person', name: 'Ada' };
      const to = [
        { id: eli, kind: 'person', name: 'Eli' },
        { id: PET, kind: 'pet', name: 'Pip' },
      ];
      const post = {
        ...reply('post', author, 'Ready?', message.createdAt),
        properties: { $message: JSON.stringify({ text: 'Ready?', author, to }) },
      };
      open([], [post], groupWithPeople, onChat);
      const bubble = await screen.findByRole('article', { name: 'Message from Ada' });
      expect(bubble).toHaveTextContent('You to Pip');
      expect(bubble).not.toHaveTextContent('Eli');
      expect(screen.getByText('You, Eli, Pip')).toBeVisible();
    });

    it('shows the saved people and edits them without re-adding a past sender on reply', async () => {
      const user = userEvent.setup();
      const earlier = reply(
        'previous',
        { id: eli, name: 'Eli', kind: 'person' },
        'See you soon',
        message.createdAt,
      );
      open([], [earlier], groupWithPeople, (path) => {
        if (path.endsWith('/principals'))
          return { items: [{ principalId: eli, displayName: 'Eli', kind: 'user' }] };
        if (path.endsWith('/thread'))
          return { ...snapshot([], [earlier], groupWithPeople), groupCreatorId: ME };
        return onChat(path);
      });
      expect(await screen.findByText('You, Eli, Pip')).toBeVisible();
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      await user.click(await screen.findByRole('button', { name: 'Edit group chat' }));
      const other = await screen.findByRole('checkbox', { name: 'Eli' });
      expect(other).toBeChecked();
      await user.click(other);
      execute.mockResolvedValue(chat);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PUT',
        body: { personIds: [], petIds: null },
      });
      expect(screen.queryByRole('button', { name: "Don't send to Eli" })).toBeNull();
      expect(screen.getByRole('button', { name: "Don't send to Pip" })).toBeVisible();
    });

    it('lets the creator make a people-only group private to themselves', async () => {
      const user = userEvent.setup();
      const members = [
        { id: ME, name: 'Ada' },
        { id: eli, name: 'Eli' },
      ];
      const room = {
        ...chat,
        properties: { $chat: JSON.stringify({ pets: [], people: members }) },
      };
      open([], [], room, (path) => {
        if (path.endsWith('/principals'))
          return { items: [{ principalId: eli, displayName: 'Eli', kind: 'user' }] };
        return onChat(path);
      });
      expect(await screen.findByRole('img', { name: 'Private group' })).toBeVisible();
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      await user.click(await screen.findByRole('button', { name: 'Edit group chat' }));
      expect(await screen.findByText(/New members can read earlier messages/)).toBeVisible();
      await user.click(await screen.findByRole('checkbox', { name: 'Eli' }));
      expect(screen.getByText(/Only you will have access/)).toBeVisible();
      execute.mockResolvedValue({
        ...chat,
        properties: { $chat: JSON.stringify({ pets: [], people: [] }) },
      });
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText('Only you')).toBeVisible();
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PUT',
        body: { personIds: [], petIds: null },
      });
      expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled();
    });

    it('refreshes a blocked link after an invitation without treating the list as access', async () => {
      const { NixApiError } = await import('@nix/api-client');
      const user = userEvent.setup();
      const back = vi.fn();
      let invited = false;
      let reads = 0;
      query.mockImplementation(({ path }: { path: string }) => {
        if (path.endsWith('/thread')) {
          reads += 1;
          return invited
            ? Promise.resolve(snapshot([], [], groupWithPeople))
            : Promise.reject(NixApiError.fromStatus(404));
        }
        return Promise.resolve(onChat(path) ?? (path.endsWith('/me') ? { id: ME } : { items: [] }));
      });
      const link = (listed: boolean) => (
        <MemoryRouter>
          <MessageView itemId={CHAT} groupListed={listed} onBackToChats={back} />
        </MemoryRouter>
      );
      const view = render(link(false));
      expect(
        await screen.findByRole('heading', { name: 'This chat is unavailable' }),
      ).toBeVisible();
      view.rerender(link(true));
      await waitFor(() => {
        expect(reads).toBe(2);
      });
      expect(screen.queryByText('Planning')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
      view.rerender(link(false));
      invited = true;
      view.rerender(link(true));
      const input = await screen.findByRole('textbox', { name: 'Message' });
      await user.type(input, 'Unsent message');
      view.rerender(link(false));
      expect(input).toHaveValue('Unsent message');
      invited = false;
      fireEvent(document, new Event('visibilitychange'));
      expect(
        await screen.findByRole('heading', { name: 'This chat is unavailable' }),
      ).toBeVisible();
      invited = true;
      view.rerender(link(true));
      expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('');
    });

    it('clears the open group, replies and composer when membership is revoked', async () => {
      const { NixApiError } = await import('@nix/api-client');
      const earlier = reply(
        'previous',
        { id: eli, name: 'Eli', kind: 'person' },
        'Private reply',
        message.createdAt,
      );
      open([], [earlier], groupWithPeople, onChat);
      expect(await screen.findByText('Private reply')).toBeVisible();
      expect(screen.getByRole('textbox', { name: 'Message' })).toBeVisible();
      query.mockRejectedValue(NixApiError.fromStatus(404));
      fireEvent(document, new Event('visibilitychange'));
      expect(
        await screen.findByRole('heading', { name: 'This chat is unavailable' }),
      ).toBeVisible();
      expect(screen.queryByText('Private reply')).toBeNull();
      expect(screen.queryByText('Planning')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    });

    it('posts to the human group without inviting a disconnected companion', async () => {
      const user = userEvent.setup();
      const view = open([], [], groupWithPeople, (path) => {
        if (path.endsWith('/thread'))
          return { ...snapshot([], [], groupWithPeople), groupCreatorId: ME };
        return onChat(path);
      });
      view.rerender(
        <MemoryRouter>
          <MessageView itemId={ITEM} connectedPetIds={[]} />
        </MemoryRouter>,
      );
      expect(await screen.findByText('You, Eli, Pip (offline)')).toBeVisible();
      expect(screen.queryByRole('button', { name: "Don't send to Pip" })).toBeNull();
      const composer = screen.getByRole('textbox', { name: 'Message' });
      expect(composer).toHaveAttribute('placeholder', 'Message Planning…');
      execute.mockResolvedValue({
        message: reply('new', { id: ME, kind: 'person', name: 'Ada' }, 'sent', message.createdAt),
        pets: [],
        budget: null,
      });
      await user.type(composer, 'Ready to review');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(execute).toHaveBeenCalled();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        path: `/api/v1/items/${CHAT}/messages`,
        body: { text: 'Ready to review', to: [] },
      });
    });

    it('does not offer another person’s companions or participant editing to a teammate', async () => {
      const user = userEvent.setup();
      open([], [], groupWithPeople, (path) => {
        if (path.endsWith('/thread'))
          return { ...snapshot([], [], groupWithPeople), groupCreatorId: eli };
        return onChat(path);
      });
      await screen.findByText('You, Eli, Pip');
      expect(screen.queryByRole('button', { name: "Don't send to Pip" })).toBeNull();
      expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled();
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      await user.click(await screen.findByRole('button', { name: 'Edit group chat' }));
      expect(await screen.findByText(/Only the group owner/)).toBeVisible();
      expect(screen.queryByRole('searchbox', { name: 'Find a workspace member' })).toBeNull();
      expect(screen.getByRole('textbox', { name: 'Chat name' })).toBeEnabled();
    });

    it('waits until returning to the latest group reply before clearing unread notifications', async () => {
      const user = userEvent.setup();
      const prior = reply(
        ME,
        { id: ME, name: 'Ada', kind: 'person' },
        'Earlier',
        message.createdAt,
      );
      const incoming = reply(
        eli,
        { id: eli, name: 'Eli', kind: 'person' },
        'New reply',
        message.createdAt,
      );
      Element.prototype.scrollIntoView = function (this: Element) {
        const log = this.closest('[role="log"]');
        if (!log) return;
        Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1200 });
        log.scrollTop = 100;
      };
      open(
        [],
        [prior, incoming],
        groupWithPeople,
        (path) =>
          path.endsWith('/notifications')
            ? { items: [{ kind: 'message', itemId: eli, id: 'later-reply' }], nextCursor: null }
            : onChat(path),
        ME,
      );
      const jump = await screen.findByRole('button', { name: 'Jump to latest message' });
      expect(execute).not.toHaveBeenCalled();
      await user.click(jump);
      await waitFor(() => {
        expect(execute.mock.calls[0]?.[0]).toMatchObject({
          operation: 'notifications.markRead',
          path: '/api/v1/me/notifications/later-reply/read',
        });
      });
    });

    it('marks just this group’s displayed messages read when opened from Chats', async () => {
      const incoming = reply(
        eli,
        { id: eli, name: 'Eli', kind: 'person' },
        'A reply',
        message.createdAt,
      );
      open([], [incoming], groupWithPeople, (path) =>
        path.endsWith('/notifications')
          ? {
              items: [
                { kind: 'message', itemId: eli, id: 'this-reply' },
                { kind: 'message', itemId: 'another-item', id: 'unrelated' },
                { kind: 'comment', itemId: eli, id: 'comment' },
              ],
              nextCursor: null,
            }
          : onChat(path),
      );
      await screen.findByText('A reply');
      await waitFor(() => {
        expect(execute).toHaveBeenCalledTimes(1);
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        operation: 'notifications.markRead',
        path: '/api/v1/me/notifications/this-reply/read',
      });
    });

    it('shows an empty chat with the composer focused and its companions already addressed', async () => {
      open([], [], chat, onChat);
      expect(
        (await screen.findAllByText('No messages yet. Write the first one below.')).length,
      ).toBeGreaterThan(0);
      const composer = await screen.findByRole('textbox', { name: 'Message' });
      expect(composer).toHaveFocus();
      expect(await screen.findByRole('button', { name: "Don't send to Pip" })).toBeTruthy();
    });

    it('links to a new group chat only while AI is configured', async () => {
      open([], [], chat, onChat);
      expect(await screen.findByRole('link', { name: /New group chat/ })).toBeVisible();
    });

    it('leaves the new group chat link out while AI is not configured', async () => {
      ai.configured = false;
      open([], [], chat, onChat);
      await screen.findByRole('textbox', { name: 'Message' });
      expect(screen.queryByRole('link', { name: /New group chat/ })).toBeNull();
    });

    it('says a chat that could not be read failed, with a retry, and does not call it empty', async () => {
      const user = userEvent.setup();
      let refused = false;
      open([], [], chat, (path) => {
        if (!refused && path.endsWith('/thread')) {
          refused = true;
          return Promise.reject(new Error('Disconnected'));
        }
        return onChat(path);
      });
      expect(await screen.findByText('Messages could not be loaded.')).toBeVisible();
      expect(screen.queryByText('No messages yet. Write the first one below.')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('No messages yet. Write the first one below.')).toBeVisible();
    });

    it('keeps the chat item as the holder: skills are read from it and the first message posts under it', async () => {
      const user = userEvent.setup();
      open([], [], chat, onChat);
      execute.mockResolvedValue({
        // The posted message is shown at once, so it is a whole item, as Core returns it.
        message: reply('new', { id: ME, kind: 'person', name: 'Ada' }, 'sent', message.createdAt),
        pets: [],
        budget: null,
      });
      await waitFor(() => {
        expect(
          query.mock.calls.some(
            ([e]) => (e as { path?: string }).path === `/api/v1/items/${CHAT}/skills`,
          ),
        ).toBe(true);
      });
      await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'hello');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(execute).toHaveBeenCalled();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        path: `/api/v1/items/${CHAT}/messages`,
        body: { to: [{ id: PET, kind: 'pet' }] },
      });
    });

    it('posts later messages under the first one so a companion reads the whole chat', async () => {
      const user = userEvent.setup();
      const FIRST = '55555555-5555-4555-8555-555555555555';
      open(
        [],
        [
          reply(
            FIRST,
            { id: ME, kind: 'person', name: 'Ada' },
            'first',
            '2026-11-27T00:00:00.000Z',
          ),
        ],
        chat,
        onChat,
      );
      execute.mockResolvedValue({
        // The posted message is shown at once, so it is a whole item, as Core returns it.
        message: reply('new', { id: ME, kind: 'person', name: 'Ada' }, 'sent', message.createdAt),
        pets: [],
        budget: null,
      });
      expect(await screen.findByText('first')).toBeTruthy();
      await user.type(screen.getByRole('textbox', { name: 'Message' }), 'again');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(execute).toHaveBeenCalled();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({ path: `/api/v1/items/${FIRST}/messages` });
    });

    it('renames the chat and changes its companions from the header', async () => {
      const user = userEvent.setup();
      open([], [], chat, onChat);
      execute.mockResolvedValue({ ...chat, title: 'Roadmap' });
      await user.click(await screen.findByRole('button', { name: 'Group details' }));
      await user.click(await screen.findByRole('button', { name: 'Edit group chat' }));
      const name = await screen.findByRole('textbox', { name: 'Chat name' });
      await user.clear(name);
      await user.type(name, 'Roadmap');
      await expect(flushPendingWork()).rejects.toThrow('unsaved');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(execute).toHaveBeenCalled();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PUT',
        path: `/api/v1/items/${CHAT}/group-chat`,
        body: { title: 'Roadmap' },
      });
      await expect(flushPendingWork()).resolves.toBeUndefined();
      // Only a changed selection is sent, so a rename never asks to change the pets.
      expect(
        (execute.mock.calls[0]?.[0] as { body: { petIds?: unknown } }).body.petIds ?? null,
      ).toBeNull();
    });
  });

  it('keeps the newest 300 messages of a long chat', async () => {
    const thread = Array.from({ length: 350 }, (_, n) =>
      reply(
        `r${String(n).padStart(3, '0')}`,
        { id: ME, kind: 'person', name: 'Ada' },
        `msg-${String(n)}`,
        new Date(Date.UTC(2026, 10, 28, 0, n)).toISOString(),
      ),
    );
    open([], thread);
    expect(await screen.findByText('msg-349')).toBeTruthy();
    expect(screen.queryByText('msg-0')).toBeNull();
    expect(screen.getByText('Only the newest 300 messages are shown.')).toBeVisible();
  });

  describe('polling', () => {
    const turn = (status: string) => [
      { petId: PET, name: 'Pip', status, reason: null, expiresAt: null },
    ];
    const turnReads = () =>
      query.mock.calls.filter(([e]) => (e as { path?: string }).path?.endsWith('/thread')).length;

    it('re-reads a working turn and the thread, even with no recent post', async () => {
      open(turn('working'), []);
      await screen.findByRole('status', { name: 'Pip is answering' });
      const reads = turnReads();
      expect(reads).toBe(1);
      await waitFor(
        () => {
          expect(turnReads()).toBeGreaterThan(reads);
          expect(paginate).not.toHaveBeenCalled();
        },
        { timeout: 6000 },
      );
    });

    it('reads a settled turn once', async () => {
      open(turn('answered'), []);
      await screen.findByText(/Pip answered/);
      const reads = turnReads();
      expect(reads).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 3500));
      expect(turnReads()).toBe(reads);
      expect(paginate).not.toHaveBeenCalled();
    });
  });
});

describe('a working companion that asked to change something', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/thread'))
        return Promise.resolve(
          snapshot([{ petId: PET, name: 'Pip', status: 'working', reason: null, expiresAt: null }]),
        );
      if (endpoint.path?.endsWith('/notifications')) return Promise.resolve({ items: [] });
      return Promise.resolve(message);
    });
    execute.mockResolvedValue({
      provider: 'anthropic',
      status: 'connected',
      state: 'thinking',
      tools: [{ id: 'tool-1', arguments: '{}', status: 'pending', result: '', claimId: '' }],
    });
  });

  it("reads the turn's own conversation and shows the companion chat's approval cards under its bubble", async () => {
    render(<MessageView itemId={ITEM} />);
    expect(await screen.findByTestId('pet-work-tools')).toHaveTextContent(`${PET} ${ITEM} tool-1`);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/v1/me/pets/runtime',
      body: { operation: 'read', petId: PET, messageId: ITEM },
    });
  });
});
