import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageView } from '../../messages/message-view';

const PET = '33333333-3333-4333-8333-333333333333';
const ITEM = '11111111-1111-4111-8111-111111111111';
const execute = vi.fn();
const query = vi.fn();
const paginate = vi.fn();
const client = { execute, query, paginate };

vi.mock('@nix/web-pets/pets/pet-avatar', () => ({
  PetAvatar: ({ label }: { label: string }) => <span data-testid="pet-avatar">{label}</span>,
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

describe('a message that addressed a pet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    paginate.mockImplementation(() => ({
      // eslint-disable-next-line @typescript-eslint/require-await
      async *[Symbol.asyncIterator]() {
        yield* [];
      },
    }));
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/pet-turns'))
        return Promise.resolve({
          pets: [{ petId: PET, name: 'Pip', status: 'pending', reason: null, expiresAt: null }],
        });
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

  it('shows the waiting pet to its owner with Approve and Dismiss', async () => {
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
      if (endpoint.path?.endsWith('/pet-turns')) return Promise.resolve({ pets: [] });
      if (endpoint.path?.endsWith('/notifications')) return Promise.resolve({ items: [] });
      if (endpoint.path?.endsWith('/skills')) return Promise.resolve([]);
      if (endpoint.path?.endsWith(HOLDER)) return Promise.resolve({ id: HOLDER, type: 'note' });
      return Promise.resolve({ ...message, parentId: HOLDER });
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
      if (endpoint.path.endsWith('/pet-turns')) {
        if (firstRead) {
          firstRead = false;
          return Promise.reject(new Error('Disconnected'));
        }
        return Promise.resolve({ pets: [{ petId: PET, name: 'Pip', status: 'answered' }] });
      }
      return Promise.resolve(endpoint.path.endsWith('/notifications') ? { items: [] } : message);
    });
    const user = userEvent.setup();
    render(<MessageView itemId={ITEM} />);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Pip answered')).toBeVisible();
    expect(execute).not.toHaveBeenCalled();
  });

  it('offers a fact the pet wants to remember with Remember and Dismiss', async () => {
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/pet-turns'))
        return Promise.resolve({
          pets: [
            {
              petId: PET,
              name: 'Pip',
              status: 'answered',
              reason: null,
              expiresAt: null,
              memory: 'Prefers metric units',
            },
          ],
        });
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
  function open(turns: object[], thread: object[], onQuery?: (path: string) => unknown) {
    paginate.mockImplementation(() => ({
      // eslint-disable-next-line @typescript-eslint/require-await
      async *[Symbol.asyncIterator]() {
        yield* thread;
      },
    }));
    query.mockImplementation((endpoint: { path?: string }) => {
      const path = endpoint.path ?? '';
      const custom = onQuery?.(path);
      if (custom !== undefined) return Promise.resolve(custom);
      if (path.endsWith('/pet-turns')) return Promise.resolve({ pets: turns });
      if (path.endsWith('/notifications')) return Promise.resolve({ items: [] });
      if (path.endsWith('/me')) return Promise.resolve({ id: ME });
      return Promise.resolve(message);
    });
    return render(
      <MemoryRouter>
        <MessageView itemId={ITEM} />
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    execute.mockResolvedValue({ question: null });
  });

  it('puts the viewer on the right, groups an author and gives pets their avatar', async () => {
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
    expect(articles[1]?.className).toContain('flex-row-reverse');
    expect(articles[2]?.className).toContain('flex-row-reverse');
    expect(articles[0]?.className).not.toContain('flex-row-reverse');
    expect(screen.getByTestId('pet-avatar')).toHaveTextContent('Pip');
    expect(screen.getByRole('log', { name: 'Conversation' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
  });

  it('shows a typing indicator while a pet works', async () => {
    open([{ petId: PET, name: 'Pip', status: 'working', reason: null, expiresAt: null }], []);
    expect(await screen.findByRole('status', { name: 'Pip is answering' })).toBeTruthy();
  });

  it('points to Settings when the pet has no provider key', async () => {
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
    const opened = { ...message, id: REPLY, parentId: ITEM };
    const first = { ...message, id: ITEM, parentId: null };
    open([], [], (path) => {
      if (path === `/api/v1/items/${REPLY}`) return opened;
      if (path === `/api/v1/items/${ITEM}`) return first;
      return undefined;
    });
    // Opened by the reply's id, the chat still starts at ITEM: the composer posts under it.
    render(<MessageView itemId={REPLY} />);
    await waitFor(() => {
      expect(
        query.mock.calls.some(([e]) => (e as { path?: string }).path?.endsWith(`/${ITEM}`)),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(JSON.stringify(paginate.mock.calls)).toContain(ITEM);
    });
    expect(JSON.stringify(paginate.mock.calls)).not.toContain(REPLY);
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
      path === `/api/v1/items/${CHAT}`
        ? chat
        : path.endsWith('/pets/settings')
          ? pets
          : path.endsWith('/skills')
            ? []
            : undefined;

    it('shows an empty chat with the composer focused and its pets already addressed', async () => {
      open([], [], onChat);
      expect(
        (await screen.findAllByText('No messages yet. Write the first one below.')).length,
      ).toBeGreaterThan(0);
      const composer = await screen.findByRole('textbox', { name: 'Message' });
      expect(composer).toHaveFocus();
      expect(await screen.findByRole('button', { name: "Don't send to Pip" })).toBeTruthy();
    });

    it('says a chat that could not be read failed, with a retry, and does not call it empty', async () => {
      const user = userEvent.setup();
      open([], [], onChat);
      paginate.mockImplementationOnce(() => {
        throw new Error('Disconnected');
      });
      expect(await screen.findByText('Messages could not be loaded.')).toBeVisible();
      expect(screen.queryByText('No messages yet. Write the first one below.')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('No messages yet. Write the first one below.')).toBeVisible();
    });

    it('shows a sent message at once: the text while it travels, then the message', async () => {
      const user = userEvent.setup();
      open([], [], onChat);
      let arrive: (value: unknown) => void = () => undefined;
      execute.mockReturnValue(
        new Promise((resolve) => {
          arrive = resolve;
        }),
      );
      const box = await screen.findByRole('textbox', { name: 'Message' });
      await user.type(box, 'on its way');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      expect(box).toHaveValue('');
      expect(screen.getByText('on its way')).toBeVisible();
      expect(screen.getByText('Sending…')).toBeVisible();
      arrive({
        message: reply(
          '55555555-5555-4555-8555-555555555555',
          { id: ME, kind: 'person', name: 'Ada' },
          'on its way',
          '2026-11-27T00:00:00.000Z',
        ),
        pets: [],
        budget: null,
      });
      await waitFor(() => {
        expect(screen.queryByText('Sending…')).toBeNull();
      });
      expect(screen.getByRole('article', { name: 'Message from Ada' })).toHaveTextContent(
        'on its way',
      );
    });

    it('keeps the chat item as the holder: skills are read from it and the first message posts under it', async () => {
      const user = userEvent.setup();
      open([], [], onChat);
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

    it('posts later messages under the first one so a pet reads the whole chat', async () => {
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

    it('starts with Discuss on when it has two pets', async () => {
      const second = '77777777-7777-4777-8777-777777777777';
      const two = {
        ...chat,
        properties: {
          $chat: JSON.stringify({
            pets: [
              { id: PET, name: 'Pip' },
              { id: second, name: 'Moss' },
            ],
          }),
        },
      };
      open([], [], (path) =>
        path === `/api/v1/items/${CHAT}`
          ? two
          : path.endsWith('/pets/settings')
            ? {
                settings: {
                  profiles: [
                    { id: PET, name: 'Pip', appearance: {} },
                    { id: second, name: 'Moss', appearance: {} },
                  ],
                },
              }
            : path.endsWith('/skills')
              ? []
              : undefined,
      );
      expect(await screen.findByRole('checkbox', { name: 'Discuss' })).toBeChecked();
    });

    it('renames the chat and changes its pets from the header', async () => {
      const user = userEvent.setup();
      open([], [], onChat);
      execute.mockResolvedValue({ ...chat, title: 'Roadmap' });
      await user.click(await screen.findByRole('button', { name: 'Edit group chat' }));
      const name = await screen.findByRole('textbox', { name: 'Name' });
      await user.clear(name);
      await user.type(name, 'Roadmap');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(execute).toHaveBeenCalled();
      });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        method: 'PUT',
        path: `/api/v1/items/${CHAT}/group-chat`,
        body: { title: 'Roadmap' },
      });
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
      query.mock.calls.filter(([e]) => (e as { path?: string }).path?.endsWith('/pet-turns'))
        .length;

    it('re-reads a working turn and the thread, even with no recent post', async () => {
      open(turn('working'), []);
      await screen.findByRole('status', { name: 'Pip is answering' });
      const reads = turnReads();
      const lists = paginate.mock.calls.length;
      await waitFor(
        () => {
          expect(turnReads()).toBeGreaterThan(reads);
          expect(paginate.mock.calls.length).toBeGreaterThan(lists);
        },
        { timeout: 6000 },
      );
    });

    it('reads a settled turn once', async () => {
      open(turn('answered'), []);
      await screen.findByText(/Pip answered/);
      const reads = turnReads();
      const lists = paginate.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 3500));
      expect(turnReads()).toBe(reads);
      expect(paginate.mock.calls.length).toBe(lists);
    });
  });
});

describe('a working pet that asked to change something', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    paginate.mockImplementation(() => ({
      // eslint-disable-next-line @typescript-eslint/require-await
      async *[Symbol.asyncIterator]() {
        yield* [];
      },
    }));
    query.mockImplementation((endpoint: { path?: string }) => {
      if (endpoint.path?.endsWith('/pet-turns'))
        return Promise.resolve({
          pets: [{ petId: PET, name: 'Pip', status: 'working', reason: null, expiresAt: null }],
        });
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

  it("reads the turn's own conversation and shows the pet chat's approval cards under its bubble", async () => {
    render(<MessageView itemId={ITEM} />);
    expect(await screen.findByTestId('pet-work-tools')).toHaveTextContent(`${PET} ${ITEM} tool-1`);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      path: '/api/v1/me/pets/runtime',
      body: { operation: 'read', petId: PET, messageId: ITEM },
    });
  });
});
