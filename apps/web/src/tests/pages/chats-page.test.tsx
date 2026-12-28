import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusLine, UndoProvider } from '@nix/ui';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatsPage } from '../../pages/chats-page';

const WS = '11111111-1111-4111-8111-111111111111';
const PET = '44444444-4444-4444-8444-444444444444';
const JANE = '44444444-4444-4444-8444-444444444445';
const SCOPE = '55555555-5555-4555-8555-555555555555';
const RULE = '66666666-6666-4666-8666-666666666666';
const ITEM = '77777777-7777-4777-8777-777777777777';
const NOTE = 'a0000000-0000-4000-8000-000000000001';
const DIRECT = 'a0000000-0000-4000-8000-000000000004';
const GROUP = 'a0000000-0000-4000-8000-000000000002';
const THREAD = 'a0000000-0000-4000-8000-000000000003';
const WAITING = 'b0000000-0000-4000-8000-000000000001';
const ROUTINE_JOB = 'b0000000-0000-4000-8000-000000000002';

const mock = vi.hoisted(() => ({
  query: vi.fn(),
  execute: vi.fn(),
  cache: { subscribeInvalidation: () => () => undefined },
  pets: { enabled: true, activePetId: '', profiles: [] as { id: string; name: string }[] },
}));
vi.mock('@nix/web-platform/api/api-client-provider', () => ({
  useApiClient: () => mock,
  useOptionalApiClient: () => mock,
}));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: WS }),
}));
vi.mock('@nix/web-platform/api/use-pet-settings', () => ({
  usePetSettings: () => ({
    saved: { settings: { ...mock.pets } },
  }),
}));
vi.mock('../../pages/pet-page', () => ({
  PetConversationPane: () => <div>Current Pet chat</div>,
}));
vi.mock('../../panel/use-pet-plan-feed', () => ({
  usePetPlanFeed: () => ({
    feed: {
      status: 'ready',
      data: {
        enabled: true,
        runs: [
          {
            id: 'c0000000-0000-4000-8000-000000000001',
            brief: 'Plan the launch',
            status: 'completed',
            updatedAt: '2026-12-01T08:00:00Z',
          },
        ],
      },
    },
    retry: vi.fn(),
  }),
}));
vi.mock('@nix/web-pets/pets/chat/new-chat-note', () => ({
  NewChatNote: () => <div role="dialog" aria-label="New chat note" />,
}));

function run(id: string, brief: string, status: string, updatedAt: string, extra = {}) {
  return {
    id,
    itemId: ITEM,
    workspaceId: WS,
    brief,
    status,
    abilities: [],
    sourceItemIds: [],
    workspaceScope: false,
    revision: 1,
    results: [],
    proposals: [],
    createdAt: updatedAt,
    updatedAt,
    ...extra,
  };
}

function rule(overrides: Record<string, unknown>) {
  return {
    id: RULE,
    workspaceId: WS,
    name: 'Rule',
    enabled: true,
    scopeItemId: null,
    trigger: { type: 'item_created' },
    conditions: [],
    actions: [{ type: 'notify', title: 'Hello' }],
    revision: 1,
    consecutiveFailures: 0,
    disabledReason: null,
    lastRunAt: null,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

const directConversation = {
  id: DIRECT,
  otherId: JANE,
  otherName: 'Maya Chen',
  preview: 'The checklist is ready',
  updatedAt: '2026-12-04T09:00:00Z',
  readPosition: 0,
  unread: 1,
};

const state = {
  direct: [] as (typeof directConversation)[],
  rules: [] as ReturnType<typeof rule>[],
  runs: { items: [] as unknown[], nextCursor: null as string | null },
  moreRuns: { items: [] as unknown[], nextCursor: null as string | null },
};

function Where() {
  const location = useLocation();
  return <output aria-label="address">{location.pathname + location.search}</output>;
}

function open(search = '') {
  render(
    <MemoryRouter initialEntries={[`/w/${WS}/chats${search}`]}>
      {/* One undo history above the routes, as the shell has. */}
      <UndoProvider>
        <StatusLine />
        <Routes>
          <Route
            path="/w/:workspaceId/chats"
            element={
              <>
                <ChatsPage />
                <Where />
              </>
            }
          />
          <Route path="*" element={<Where />} />
        </Routes>
      </UndoProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  state.direct = [];
  vi.resetAllMocks();
  mock.pets.enabled = true;
  mock.pets.activePetId = PET;
  mock.pets.profiles = [{ id: PET, name: 'Pip' }];
  state.rules = [];
  state.runs = { items: [], nextCursor: null };
  state.moreRuns = { items: [], nextCursor: null };
  mock.query.mockImplementation((endpoint: { operation: string; query?: { cursor?: string } }) => {
    switch (endpoint.operation) {
      case 'conversations.chats':
        return Promise.resolve({
          items: [
            {
              itemId: NOTE,
              kind: 'chat_note',
              title: 'Trip ideas',
              updatedAt: '2026-12-03T10:00:00Z',
            },
            {
              itemId: GROUP,
              kind: 'group_chat',
              title: 'Launch crew',
              participants: {
                people: [
                  { id: ITEM, name: 'Ada Admin' },
                  { id: 'aaaaaaaa-0000-4000-8000-00000000c222', name: 'Eli Editor' },
                ],
                pets: [{ id: PET, name: 'Pip' }],
              },
              updatedAt: '2026-12-02T10:00:00Z',
            },
            {
              itemId: THREAD,
              kind: 'thread',
              title: 'Can you review?',
              updatedAt: '2026-11-30T10:00:00Z',
              // Core's word: the unread notification names a reply, never this root.
              unread: true,
            },
          ],
          nextCursor: null,
        });
      case 'pets.settings':
        return Promise.resolve({ revision: 7, settings: { ...mock.pets } });
      case 'petRuns.listWorkspace':
        return Promise.resolve({
          enabled: true,
          abilities: [],
          runs: [
            run(WAITING, 'Draft the memo', 'waiting_for_input', '2026-12-03T09:00:00Z', {
              question: { id: 'd0000000-0000-4000-8000-000000000001', text: 'Which one?' },
            }),
            run(ROUTINE_JOB, 'Morning check', 'completed', '2026-12-02T07:00:00Z', {
              routineRuleId: RULE,
            }),
          ],
        });
      case 'principal.current':
        return Promise.resolve({ id: ITEM });
      case 'workspaces.principals.list.page':
        return Promise.resolve({
          items: [
            { kind: 'user', principalId: ITEM, displayName: 'My name' },
            { kind: 'user', principalId: JANE, displayName: 'Maya Chen' },
            { kind: 'group', principalId: GROUP, displayName: 'Everyone' },
          ],
        });
      case 'directMessages.attachmentStatus':
        return Promise.resolve({ status: 'ready' });
      case 'directMessages.list':
        return Promise.resolve({ items: state.direct, before: null, beforeId: null });
      case 'directMessages.read':
        return Promise.resolve({
          conversation: directConversation,
          items: [
            {
              id: THREAD,
              position: 1,
              mine: false,
              createdAt: directConversation.updatedAt,
              text: 'See https://example.test/checklist.',
            },
          ],
          attachments: [
            {
              id: ITEM,
              messageId: THREAD,
              name: 'Checklist.pdf',
              bytes: 100,
              mediaType: 'application/pdf',
              thumbnail: false,
            },
          ],
          before: null,
        });
      case 'automations.list':
        return Promise.resolve({ items: state.rules });
      case 'automations.runs':
        return Promise.resolve(endpoint.query?.cursor ? state.moreRuns : state.runs);
      case 'items.get':
        return Promise.resolve({ id: SCOPE, title: 'Weekly review' });
      default:
        return Promise.reject(new Error(`unexpected ${endpoint.operation}`));
    }
  });
  mock.execute.mockImplementation(
    (endpoint: { operation: string; body: { petId?: string; settings?: typeof mock.pets } }) => {
      if (endpoint.operation === 'directMessages.startAttachment')
        return Promise.resolve({ id: NOTE, url: 'https://example.test/file' });
      if (endpoint.operation === 'directMessages.open') return Promise.resolve({ id: DIRECT });
      if (endpoint.operation === 'pets.saveSettings' && endpoint.body.settings) {
        mock.pets.activePetId = endpoint.body.settings.activePetId;
      }
      if (endpoint.operation === 'pets.runtime') {
        return Promise.resolve({
          status: 'connected',
          history:
            endpoint.body.petId === JANE
              ? [
                  {
                    id: 'e0000000-0000-4000-8000-000000000002',
                    title: 'Recipes with Jane',
                    createdAt: '2026-11-02T10:00:00Z',
                  },
                ]
              : [
                  {
                    id: 'e0000000-0000-4000-8000-000000000001',
                    title: 'Old chat',
                    createdAt: '2026-11-01T10:00:00Z',
                  },
                ],
        });
      }
      return Promise.resolve({});
    },
  );
});

function executed(operation: string) {
  return mock.execute.mock.calls
    .map(([endpoint]) => endpoint as { operation: string; body: Record<string, unknown> })
    .filter((endpoint) =>
      endpoint.operation === 'pets.runtime'
        ? endpoint.body.operation === operation
        : endpoint.operation === operation,
    );
}

describe('the Conversations tab', () => {
  it('merges every kind, newest first, with what needs you on top', async () => {
    state.rules = [rule({ name: 'Morning prep' })];
    open();

    const needs = within(await screen.findByRole('region', { name: 'Needs you' }));
    expect(needs.getAllByRole('link').map((link) => link.textContent)).toEqual([
      expect.stringContaining('Draft the memo'),
      expect.stringContaining('Can you review?'),
    ]);

    const titles = (name: string) =>
      within(screen.getByRole('region', { name }))
        .getAllByRole('listitem')
        .map((row) => row.textContent);
    expect(titles('Recent')).toEqual([
      expect.stringContaining('Trip ideas'),
      expect.stringContaining('Launch crew'),
      expect.stringContaining('Old chat'),
    ]);
    expect(titles('Pets')).toEqual([expect.stringContaining('Pip')]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Threads and jobs/ }));
    expect(titles('Threads and jobs')).toEqual([
      expect.stringContaining('Morning check'),
      expect.stringContaining('Plan the launch'),
    ]);
  });

  it('says a job came from a routine, by name', async () => {
    state.rules = [rule({ name: 'Morning prep' })];
    open();
    await userEvent.setup().click(await screen.findByRole('button', { name: /Threads and jobs/ }));
    const job = (await screen.findByText(/Morning check/)).closest('li');
    expect(job).toHaveTextContent('Started by routine Morning prep');
  });

  it('opens a direct conversation and renders its link and private file', async () => {
    state.direct = [directConversation];
    const user = userEvent.setup();
    open();
    const row = await screen.findByRole('link', { name: /Maya Chen/ });
    expect(row).toHaveTextContent('1 unread');
    await user.click(row);
    expect(await screen.findByRole('heading', { name: 'Maya Chen' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://example.test/checklist' })).toHaveAttribute(
      'href',
      'https://example.test/checklist',
    );
    expect(screen.getByRole('button', { name: 'Download Checklist.pdf' })).toBeInTheDocument();
    expect(screen.getByText('New messages')).toBeInTheDocument();
    await waitFor(() => {
      expect(executed('directMessages.markRead')).toHaveLength(1);
    });
    expect(executed('directMessages.markRead')[0]?.body).toEqual({ through: 1 });
  });

  it('resolves workspace previews for each reader and never trusts the text of an unavailable item', async () => {
    const { NixApiError } = await import('@nix/api-client');
    const query: ((endpoint: unknown) => unknown) | undefined = mock.query.getMockImplementation();
    const prefix = `${window.location.origin}/w/${WS}?item=`;
    mock.query.mockImplementation((endpoint: { operation: string; path: string }) => {
      if (endpoint.operation === 'directMessages.read')
        return Promise.resolve({
          conversation: directConversation,
          items: [
            {
              id: THREAD,
              position: 1,
              mine: false,
              createdAt: directConversation.updatedAt,
              text: `Review\n${prefix}${SCOPE}\n${prefix}${NOTE}`,
            },
          ],
          attachments: [],
          before: null,
        });
      if (endpoint.operation === 'items.get') {
        if (endpoint.path.endsWith(SCOPE))
          return Promise.resolve({
            id: SCOPE,
            workspaceId: WS,
            lifecycleState: 'active',
            title: 'Current title',
          });
        return Promise.reject(NixApiError.fromStatus(404));
      }
      return query?.(endpoint);
    });
    open('?direct=' + DIRECT);
    expect(await screen.findByRole('link', { name: /Current title/ })).toHaveAttribute(
      'href',
      `/w/${WS}?item=${SCOPE}`,
    );
    expect(
      await screen.findByRole('link', { name: /Workspace item.*Unavailable/ }),
    ).toHaveAttribute('href', `/w/${WS}?item=${NOTE}`);
  });

  it('keeps the composer focused and the last conversation visible during a disconnect', async () => {
    const { NixApiError } = await import('@nix/api-client');
    const user = userEvent.setup();
    state.direct = [directConversation];
    open(`?direct=${DIRECT}`);
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await user.type(input, 'Still typing');
    const baseQuery = mock.query.getMockImplementation();
    if (!baseQuery) throw new Error('Missing test client');
    mock.query.mockRejectedValue(NixApiError.network(new Error('Offline')));
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('Reconnecting…')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Maya Chen/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download Checklist.pdf' })).toBeInTheDocument();
    expect(input).toHaveFocus();
    await user.keyboard(' here');
    mock.query.mockImplementation(baseQuery);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => {
      expect(screen.queryByText('Reconnecting…')).toBeNull();
    });
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Still typing here');
    expect(input).toHaveFocus();
  });

  it('withdraws a private group from an older page when membership is revoked', async () => {
    const user = userEvent.setup();
    const base: ((request: { operation: string }) => unknown) | undefined =
      mock.query.getMockImplementation();
    let member = true;
    mock.query.mockImplementation((request: { operation: string; query?: { cursor?: string } }) => {
      if (request.operation !== 'conversations.chats') return base?.(request);
      const older = request.query?.cursor === 'next';
      const group = { itemId: GROUP, kind: 'group_chat', title: 'Private plans' };
      const note = { itemId: NOTE, kind: 'chat_note', title: 'Trip ideas' };
      return Promise.resolve({
        items: older ? (member ? [group] : []) : [note],
        nextCursor: older ? null : 'next',
      });
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Show older chats' }));
    expect(await screen.findByText('Private plans')).toBeVisible();
    member = false;
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => {
      expect(screen.queryByText('Private plans')).toBeNull();
    });
    expect(screen.getByText('Trip ideas')).toBeVisible();
  });

  it('removes private messages and attachments when a refresh reports loss of access', async () => {
    const { NixApiError } = await import('@nix/api-client');
    state.direct = [directConversation];
    open(`?direct=${DIRECT}`);
    await screen.findByRole('button', { name: 'Download Checklist.pdf' });
    mock.query.mockRejectedValue(NixApiError.fromStatus(403));
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('This conversation could not be opened.');
    expect(screen.queryByRole('link', { name: /Maya Chen/ })).toBeNull();
    expect(screen.queryByRole('log', { name: 'Messages' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download Checklist.pdf' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  });

  it('keeps older messages and their files while a new reply arrives during scrollback', async () => {
    const user = userEvent.setup();
    const baseQuery: ((request: { operation: string }) => unknown) | undefined =
      mock.query.getMockImplementation();
    let latest = 3;
    const message = (position: number) => ({
      id: String(position),
      position,
      text: `Message ${String(position)}`,
      mine: false,
      createdAt: directConversation.updatedAt,
    });
    const file = {
      id: ITEM,
      messageId: '2',
      name: 'Earlier.pdf',
      bytes: 100,
      mediaType: 'application/pdf',
      thumbnail: false,
    };
    mock.query.mockImplementation((request: { operation: string; query?: { before?: number } }) => {
      if (request.operation !== 'directMessages.read') return baseQuery?.(request);
      const older = request.query?.before === 2;
      return Promise.resolve({
        conversation: { ...directConversation, readPosition: 3, unread: latest - 3 },
        items: older ? [message(1)] : [message(latest - 1), message(latest)],
        attachments: !older && latest === 3 ? [file] : [],
        before: older ? null : latest - 1,
      });
    });
    open(`?direct=${DIRECT}`);
    const log = await screen.findByRole('log', { name: 'Messages' });
    await user.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    expect(await screen.findByText('Message 1')).toBeInTheDocument();
    Object.defineProperty(log, 'scrollHeight', { value: 500 });
    fireEvent.scroll(log);
    latest = 4;
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('Message 4');
    expect(
      within(log)
        .getAllByText(/^Message \d$/)
        .map((item) => item.textContent),
    ).toEqual(['Message 1', 'Message 2', 'Message 3', 'Message 4']);
    expect(within(log).getByRole('button', { name: 'Download Earlier.pdf' })).toBeInTheDocument();
    expect(executed('directMessages.markRead')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Jump to latest message' }));
    await waitFor(() => {
      expect(executed('directMessages.markRead')[0]?.body).toEqual({ through: 4 });
    });
  });

  it('keeps surrounding punctuation out of links while preserving parentheses inside the URL', async () => {
    const baseQuery: ((request: { operation: string }) => unknown) | undefined =
      mock.query.getMockImplementation();
    const href = 'https://example.test/wiki/Release_(mobile)';
    mock.query.mockImplementation((request: { operation: string }) => {
      if (request.operation !== 'directMessages.read') return baseQuery?.(request);
      return Promise.resolve({
        conversation: directConversation,
        items: [
          {
            id: THREAD,
            position: 1,
            mine: false,
            createdAt: directConversation.updatedAt,
            text: `Read (${href}). See “https://example.test/qa”. javascript:alert(1)`,
          },
        ],
        attachments: [],
        before: null,
      });
    });
    open(`?direct=${DIRECT}`);
    const log = within(await screen.findByRole('log', { name: 'Messages' }));
    expect(log.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      href,
      'https://example.test/qa',
    ]);
  });

  it('keeps the search and an unsent draft while navigating back to the list', async () => {
    state.direct = [directConversation];
    const user = userEvent.setup();
    open('?kind=direct&q=Maya');
    const link = await screen.findByRole('link', { name: /Maya Chen/ });
    expect(link).toHaveAttribute('href', `/w/${WS}/chats?direct=${DIRECT}&kind=direct&q=Maya`);
    await user.click(link);
    const input = await screen.findByRole('textbox', { name: 'Message' });
    await user.type(input, 'Checking now');
    await user.click(screen.getByRole('button', { name: 'Back to chats' }));
    expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/chats?kind=direct&q=Maya`);
    expect(screen.getByRole('searchbox', { name: 'Search chats' })).toHaveValue('Maya');
    await expect(flushPendingWork()).rejects.toThrow('unsaved');
    await user.click(screen.getByRole('link', { name: /Draft ·\s*Checking now/ }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Checking now');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(executed('directMessages.send')[0]?.body).toMatchObject({
      text: 'Checking now',
      attachments: [],
    });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(''));
    await expect(flushPendingWork()).resolves.toBeUndefined();
  });

  it('keeps a file in its own conversation while it is prepared in the background', async () => {
    state.direct = [directConversation];
    const user = userEvent.setup();
    let completeUpload: (response: Response) => void = () => undefined;
    const put = new Promise<Response>((resolve) => {
      completeUpload = resolve;
    });
    const upload = vi.spyOn(globalThis, 'fetch').mockReturnValue(put);
    try {
      open(`?direct=${DIRECT}`);
      await screen.findByRole('heading', { name: 'Maya Chen' });
      await waitFor(() => {
        expect(executed('directMessages.markRead')).toHaveLength(1);
      });
      const picker = screen
        .getByRole('button', { name: 'Attach files' })
        .closest('form')
        ?.querySelector('input[type=file]');
      if (!(picker instanceof HTMLInputElement)) throw new Error('Attachment input missing');
      await user.upload(picker, new File(['hello'], 'Notes.txt', { type: 'text/plain' }));
      expect(await screen.findByText(/Preparing…/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Back to chats' }));
      const row = await screen.findByRole('link', { name: /Draft ·\s*Notes.txt/ });
      expect(upload).toHaveBeenCalledTimes(1);
      await expect(flushPendingWork()).rejects.toThrow('unsaved');
      completeUpload(new Response('', { status: 200 }));
      await user.click(row);
      expect(await screen.findByText(/Ready/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove Notes.txt' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Send' }));
      expect(executed('directMessages.send')[0]?.body).toMatchObject({
        text: '',
        attachments: [NOTE],
      });
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Remove Notes.txt' })).toBeNull();
      });
      expect(upload).toHaveBeenCalledTimes(1);
      await expect(flushPendingWork()).resolves.toBeUndefined();
    } finally {
      upload.mockRestore();
    }
  });

  it('stages a drop anywhere on the thread without sending the file automatically', async () => {
    state.direct = [directConversation];
    const user = userEvent.setup();
    const upload = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));
    try {
      open(`?direct=${DIRECT}`);
      const log = await screen.findByRole('log', { name: 'Messages' });
      const dataTransfer = {
        types: ['Files'],
        files: [new File(['note'], 'Draft.txt', { type: 'text/plain' })],
      };
      fireEvent.dragOver(log, { dataTransfer });
      expect(screen.getByText('Drop files to attach')).toBeInTheDocument();
      fireEvent.drop(log, { dataTransfer });
      expect(screen.queryByText('Drop files to attach')).toBeNull();
      expect(await screen.findByText(/Ready/)).toBeInTheDocument();
      expect(executed('directMessages.send')).toHaveLength(0);
      await expect(flushPendingWork()).rejects.toThrow('unsaved');
      await user.click(screen.getByRole('button', { name: 'Remove Draft.txt' }));
      await expect(flushPendingWork()).resolves.toBeUndefined();
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    } finally {
      upload.mockRestore();
    }
  });

  it('shows unread chats and threads separately from jobs awaiting input', async () => {
    state.direct = [directConversation];
    const user = userEvent.setup();
    open();
    await screen.findByText(/Draft the memo/);
    await user.click(screen.getByRole('button', { name: 'Unread' }));
    expect(screen.queryByText(/Draft the memo/)).toBeNull();
    expect(screen.getByRole('link', { name: /Can you review/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Maya Chen/ })).toHaveTextContent('1 unread');
    expect(executed('directMessages.markRead')).toHaveLength(0);
  });

  it('focuses member search and only offers other people for a new conversation', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'New chat' }));
    await user.click(await screen.findByRole('menuitem', { name: 'New message' }));
    const picker = within(await screen.findByRole('dialog', { name: 'New message' }));
    const member = await picker.findByRole('button', { name: /Maya Chen/ });
    await waitFor(() => expect(picker.getByRole('searchbox')).toHaveFocus());
    expect(picker.queryByText('My name')).toBeNull();
    expect(picker.queryByText('Everyone')).toBeNull();
    await user.click(member);
    expect(executed('directMessages.open')[0]?.body).toEqual({ personId: JANE });
    expect(await screen.findByRole('heading', { name: 'Maya Chen' })).toBeInTheDocument();
  });

  it('opens each thing where it already lives', async () => {
    open();
    expect(await screen.findByRole('link', { name: /Trip ideas/ })).toHaveAttribute(
      'href',
      `/w/${WS}?item=${NOTE}`,
    );
    expect(screen.getByRole('link', { name: /Draft the memo/ })).toHaveAttribute(
      'href',
      expect.stringContaining('petRun=' + WAITING),
    );
    expect(screen.getByRole('link', { name: /Current conversation/ })).toHaveAttribute(
      'href',
      `/w/${WS}/chats?pet=1`,
    );
  });

  it('resumes an archived AI conversation in the Chats pane', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Old chat/ }));
    const resumed = mock.execute.mock.calls
      .map(([endpoint]) => endpoint as { body: Record<string, unknown> })
      .find(({ body }) => body.operation === 'resume_history');
    expect(resumed?.body).toMatchObject({
      workspaceId: WS,
      petId: PET,
      historyId: 'e0000000-0000-4000-8000-000000000001',
    });
    await waitFor(() =>
      expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/chats?pet=1`),
    );
  });

  it('leaves the active pet alone when its own conversation is resumed', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Old chat/ }));
    expect(await screen.findByText('Current Pet chat')).toBeInTheDocument();
    expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/chats?pet=1`);
    expect(executed('pets.saveSettings')).toEqual([]);
    expect(screen.queryByText(/Switched to/)).toBeNull();
  });

  it('highlights the linked Pet without changing the active one or resuming an archive', async () => {
    mock.pets.profiles = [
      { id: PET, name: 'Pip' },
      { id: JANE, name: 'Jane' },
    ];
    open(`?pet=1&profile=${JANE}&at=turn-7`);
    expect(await screen.findByText('Current Pet chat')).toBeVisible();
    const target = await screen.findByRole('button', { name: /Jane.*Current conversation/ });
    expect(target).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /Current conversation/ })).not.toHaveAttribute(
      'aria-current',
    );
    expect(executed('pets.saveSettings')).toEqual([]);
    expect(executed('resume_history')).toEqual([]);
  });

  it('lists every pet’s conversations by name, not only the active pet’s', async () => {
    mock.pets.profiles = [
      { id: PET, name: 'Pip' },
      { id: JANE, name: 'Jane' },
    ];
    open();
    expect((await screen.findByText(/Recipes with Jane/)).closest('li')).toHaveTextContent(
      'With Jane',
    );
    expect(screen.getByText(/Old chat/).closest('li')).toHaveTextContent('With Pip');
    // Each pet has a current conversation; only the active pet's is a plain link into its pane.
    expect(screen.getAllByText(/Current conversation/)).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: /Current conversation/ })).toHaveLength(1);
  });

  it('opening another pet’s conversation switches to that pet, says so, and Undo switches back', async () => {
    const user = userEvent.setup();
    mock.pets.profiles = [
      { id: PET, name: 'Pip' },
      { id: JANE, name: 'Jane' },
    ];
    open();
    await user.click(await screen.findByRole('button', { name: /Recipes with Jane/ }));

    await waitFor(() => {
      expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/chats?pet=1`);
    });
    expect(executed('resume_history')[0]?.body).toMatchObject({
      petId: JANE,
      historyId: 'e0000000-0000-4000-8000-000000000002',
    });
    expect(executed('pets.saveSettings')[0]?.body).toMatchObject({
      expectedRevision: 7,
      settings: { activePetId: JANE },
    });
    expect(screen.getByText('Switched to Jane')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /undo/i }));
    await waitFor(() => {
      expect(executed('pets.saveSettings')).toHaveLength(2);
    });
    expect(executed('pets.saveSettings')[1]?.body).toMatchObject({
      settings: { activePetId: PET },
    });
  });

  it('one pet’s conversations failing leaves the others listed and names the pet', async () => {
    mock.pets.profiles = [
      { id: PET, name: 'Pip' },
      { id: JANE, name: 'Jane' },
    ];
    const answer = mock.execute.getMockImplementation();
    mock.execute.mockImplementation((endpoint: { body: { petId?: string } }) =>
      endpoint.body.petId === JANE
        ? Promise.reject(new Error('down'))
        : (answer?.(endpoint) as Promise<unknown>),
    );
    open();
    expect(await screen.findByText(/Old chat/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pet history unavailable' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load conversations with Jane');
  });

  it('marks a thread as needing you from Core’s unread flag alone', async () => {
    open();
    await screen.findByRole('region', { name: 'Needs you' });
    expect(
      mock.query.mock.calls.some(
        ([endpoint]) => (endpoint as { operation: string }).operation === 'notifications.list',
      ),
    ).toBe(false);
  });

  it.each([
    ['Threads', 'thread', ['Can you review?']],
    ['Group chats', 'group_chat', ['Launch crew']],
    ['Chat notes', 'chat_note', ['Trip ideas']],
    ['Jobs', 'job', ['Draft the memo', 'Morning check', 'Plan the launch']],
    ['AI', 'companion', ['Current conversation', 'Old chat']],
  ])('filters to %s and keeps it in the address', async (label, kind, expected) => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Filter by type' }));
    await user.click(await screen.findByRole('menuitemradio', { name: label }));
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toHaveLength(expected.length);
    for (const title of expected) expect(rows.some((text) => text.includes(title))).toBe(true);
    expect(screen.getByLabelText('address')).toHaveTextContent(`kind=${kind}`);
  });

  it('keeps group creation in the Chats flow', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'New chat' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Group chat' }));
    expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/pet/group/new?from=chats`);
  });

  it('finds the group by a member and shows its people and pets together', async () => {
    open('?q=eli+editor');
    const group = await screen.findByRole('link', { name: /Launch crew/ });
    expect(group).toHaveTextContent('Ada Admin, Eli Editor, Pip');
    expect(group).toHaveAttribute('href', `/w/${WS}/chats?group=${GROUP}&q=eli+editor`);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('filters by title and says plainly when nothing matches', async () => {
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByRole('searchbox', { name: 'Search chats' }), 'crew');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.type(screen.getByRole('searchbox', { name: 'Search chats' }), 'zzz');
    expect(screen.getByText('Nothing matches')).toBeInTheDocument();
  });

  it('reads the filters from the address', async () => {
    open('?kind=thread&q=review');
    expect(await screen.findByRole('link', { name: /Can you review/ })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});

describe('the Conversations tab with AI not configured', () => {
  it('hides the AI filter and the controls that start new AI work, and keeps what exists', async () => {
    mock.pets.activePetId = '';
    mock.pets.profiles = [];
    open();
    expect(await screen.findByRole('link', { name: /Can you review/ })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Filter by type' }));
    expect(screen.queryByRole('menuitemradio', { name: 'AI' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Threads' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.queryByRole('menuitem', { name: 'Chat note' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'AI conversation' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Group chat' })).toBeInTheDocument();
  });

  it('does not check or offer new AI work with saved profiles when the switch is off', async () => {
    mock.pets.enabled = false;
    open();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'New chat' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'New message',
      'Group chat',
    ]);
    expect(executed('history')).toHaveLength(0);
  });

  it.each(['disconnected', 'connecting', 'error', 'unavailable'])(
    'keeps human chat actions available when the active pet is %s',
    async (status) => {
      const user = userEvent.setup();
      mock.pets.profiles = [
        { id: PET, name: 'Pip' },
        { id: JANE, name: 'Jane' },
      ];
      mock.execute.mockImplementation((endpoint: { body: { petId?: string } }) =>
        Promise.resolve({
          status: endpoint.body.petId === PET ? status : 'connected',
          history: [],
        }),
      );
      open();
      await screen.findByText('Jane');
      await user.click(screen.getByRole('button', { name: 'New chat' }));
      expect(screen.getByRole('menuitem', { name: 'New message' })).toBeEnabled();
      expect(screen.getByRole('menuitem', { name: 'Group chat' })).toBeEnabled();
      expect(screen.queryByRole('menuitem', { name: 'AI conversation' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Chat note' })).toBeNull();
    },
  );

  it('offers the AI filter, Chat note and AI conversation once it is configured', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Filter by type' }));
    expect(await screen.findByRole('menuitemradio', { name: 'AI' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.getByRole('menuitem', { name: 'Chat note' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'AI conversation' })).toBeInTheDocument();
  });
});

describe('the Automations tab explanation', () => {
  it('points at the pet dialog only while AI is configured', async () => {
    state.rules = [rule({ name: 'Morning prep' })];
    open('?tab=automations');
    expect(await screen.findByText(/Create or change a pet routine/)).toBeInTheDocument();
  });

  it('leaves the pet out of it while AI is not configured', async () => {
    mock.pets.activePetId = '';
    mock.pets.profiles = [];
    state.rules = [rule({ name: 'Morning prep' })];
    open('?tab=automations');
    expect(await screen.findByRole('heading', { name: 'Morning prep' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Find a task' })).toBeNull();
    expect(screen.queryByText(/pet routine/)).not.toBeInTheDocument();
  });
});

describe('the Automations tab', () => {
  it('keeps the chat list, search and current draft while managing automations', async () => {
    const user = userEvent.setup();
    state.direct = [directConversation];
    open(`?direct=${DIRECT}&q=Maya`);
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'Meet at noon');
    await user.click(screen.getByRole('button', { name: 'Automations' }));
    await screen.findByRole('heading', { name: 'No automations yet' });
    expect(screen.getByRole('button', { name: 'Automations', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search chats' })).toHaveValue('Maya');
    expect(screen.getByRole('button', { name: 'Find a task' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to chats' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Meet at noon');
    expect(screen.getByLabelText('address')).toHaveTextContent(`/chats?direct=${DIRECT}&q=Maya`);
  });

  it('filters automation names, triggers and actions independently of chat search', async () => {
    const user = userEvent.setup();
    state.rules = [
      rule({ name: 'Daily review', trigger: { type: 'schedule', freq: 'daily', time: '09:00' } }),
      rule({
        id: 'off',
        name: 'Uploads',
        enabled: false,
        trigger: { type: 'file_uploaded' },
        actions: [{ type: 'notify', title: 'New document' }],
      }),
    ];
    open('?tab=automations&q=launch');
    const search = await screen.findByRole('searchbox', { name: 'Search automations' });
    expect(screen.getByText('1 of 2 active')).toBeInTheDocument();
    await user.type(search, 'document');
    expect(screen.queryByRole('heading', { name: 'Daily review' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Uploads' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Active' }));
    expect(screen.getByText('No matching automations')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(search).toHaveValue('');
    await user.type(search, '09:00');
    expect(screen.getByRole('heading', { name: 'Daily review' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Uploads' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search chats' })).toHaveValue('launch');
  });

  it('does not offer a manual run for an event-triggered pet or a rule that needs an item', async () => {
    state.rules = [
      rule({
        name: 'Ask when uploaded',
        trigger: { type: 'file_uploaded' },
        actions: [{ type: 'start_pet_run', brief: 'Read it' }],
      }),
      rule({ id: 'item', name: 'For each item', conditions: [{ key: 'type', value: 'note' }] }),
    ];
    open('?tab=automations');
    await screen.findByRole('heading', { name: 'Ask when uploaded' });
    expect(screen.queryByRole('button', { name: /Run .* now/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Show runs/ })).toHaveLength(2);
  });

  it('refreshes run history after a manual run without keeping stale older pages', async () => {
    const user = userEvent.setup();
    state.rules = [rule({ name: 'Morning prep' })];
    const run = {
      id: 'entry',
      createdAt: '2026-12-04T08:30:00Z',
      status: 'succeeded',
      origin: 'manual',
      reason: null,
    };
    state.runs = { items: [{ ...run, id: 'first', origin: 'schedule' }], nextCursor: 'older' };
    state.moreRuns = { items: [{ ...run, id: 'earlier', origin: 'date' }], nextCursor: null };
    open('?tab=automations');
    await user.click(await screen.findByRole('button', { name: /Show runs/ }));
    await user.click(await screen.findByRole('button', { name: 'Show more' }));
    await screen.findByText(/A date arrived/);
    state.runs = { items: [run], nextCursor: 'first' };
    mock.execute.mockResolvedValue(run);
    await user.click(screen.getByRole('button', { name: 'Run Morning prep now' }));
    await screen.findByText(/You ran it/);
    expect(screen.queryByText(/A date arrived/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument();
    expect(executed('automations.run')).toHaveLength(1);
    state.runs = { items: [{ ...run, id: 'latest', origin: 'date' }], nextCursor: null };
    await user.click(screen.getByRole('button', { name: 'Refresh automations' }));
    expect(await screen.findByText(/A date arrived/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('words every trigger and action in plain language', async () => {
    state.rules = [
      rule({
        id: RULE,
        name: 'A',
        trigger: {
          type: 'schedule',
          freq: 'weekly',
          interval: 1,
          weekdays: ['mo', 'tu', 'we', 'th', 'fr'],
          time: '07:30',
        },
        actions: [{ type: 'start_pet_run', brief: 'x' }],
        scopeItemId: SCOPE,
      }),
      rule({
        id: 'a1',
        name: 'B',
        trigger: { type: 'date_arrives', key: 'due_date', offsetMinutes: 0 },
      }),
      rule({
        id: 'a2',
        name: 'C',
        trigger: { type: 'property_changed', key: 'status', to: { value: 'done' } },
        actions: [
          { type: 'set_property', target: 'triggering_item', key: 'archived', value: true },
        ],
      }),
      rule({
        id: 'a3',
        name: 'D',
        trigger: { type: 'item_created' },
        scopeItemId: SCOPE,
        actions: [
          {
            type: 'create_item',
            parent: 'triggering_item',
            itemType: 'note',
            title: 'Follow up',
          },
        ],
      }),
      rule({ id: 'a4', name: 'E', trigger: { type: 'comment_added' } }),
      rule({ id: 'a5', name: 'F', trigger: { type: 'file_uploaded' } }),
      rule({ id: 'a6', name: 'G', trigger: { type: 'message_received' } }),
      rule({
        id: 'a7',
        name: 'H',
        trigger: { type: 'schedule', freq: 'daily', interval: 1, time: '09:00' },
      }),
    ];
    open('?tab=automations');
    const list = within(await screen.findByRole('list', { name: 'Automations' }));
    await list.findAllByRole('link', { name: 'Weekly review' });
    const text = (await screen.findAllByRole('heading', { level: 3 })).map(
      (h) => h.closest('li')?.textContent ?? '',
    );
    expect(list.getByRole('button', { name: 'Run A now' })).toBeEnabled();
    expect(list.queryByRole('button', { name: 'Run C now' })).toBeNull();
    expect(list.queryByRole('button', { name: 'Run D now' })).toBeNull();
    expect(text[0]).toContain('Every weekday at 07:30');
    expect(text[0]).toContain('Starts Pip on Weekly review');
    expect(list.getAllByRole('link', { name: 'Weekly review' })[0]).toHaveAttribute(
      'href',
      `/w/${WS}?item=${SCOPE}`,
    );
    expect(text[1]).toContain('When the due date arrives');
    expect(text[2]).toContain('When status changes to done');
    expect(text[2]).toContain('Sets archived to true');
    expect(text[3]).toContain('When an item is created under Weekly review');
    expect(text[3]).toContain('Creates an item called Follow up');
    expect(text[4]).toContain('When a comment is added in this workspace');
    expect(text[5]).toContain('When a file is uploaded in this workspace');
    expect(text[6]).toContain('When you receive a message in this workspace');
    expect(text[7]).toContain('Every day at 09:00');
    expect(text[7]).toContain('Sends a notification: Hello');
  });

  it('shows a paused and a failing rule plainly', async () => {
    state.rules = [
      rule({ disabledReason: 'repeated_failures', enabled: false, consecutiveFailures: 3 }),
      rule({ id: 'failing', name: 'Report', consecutiveFailures: 2 }),
    ];
    open('?tab=automations');
    expect(
      await screen.findByText('Paused by Nix after 3 consecutive failures.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Failed 2 times in a row.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run Rule now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Report now' })).toBeEnabled();
  });

  it('shows recent runs with the reason in words and pages them', async () => {
    const user = userEvent.setup();
    state.rules = [rule({ name: 'Nightly' })];
    state.runs = {
      items: [
        {
          id: 'r1',
          ruleId: RULE,
          itemId: null,
          origin: 'schedule',
          depth: 0,
          status: 'throttled',
          reason: 'pet_runs_daily_cap',
          createdAt: '2026-12-03T07:00:00Z',
        },
        {
          id: 'r2',
          ruleId: RULE,
          itemId: null,
          origin: 'manual',
          depth: 0,
          status: 'failed',
          reason: 'set_property.target_locked',
          createdAt: '2026-12-02T07:00:00Z',
        },
      ],
      nextCursor: 'next',
    };
    state.moreRuns = {
      items: [
        {
          id: 'r3',
          ruleId: RULE,
          itemId: null,
          origin: 'mystery',
          depth: 0,
          status: 'skipped',
          reason: 'brand_new_code',
          createdAt: '2026-12-01T07:00:00Z',
        },
      ],
      nextCursor: null,
    };
    open('?tab=automations');
    await user.click(await screen.findByRole('button', { name: /Show runs/ }));
    const runs = within(await screen.findByRole('list', { name: 'Recent runs' }));
    expect(runs.getByText(/Held back/)).toBeInTheDocument();
    expect(runs.getByText(/The pet reached its daily limit/)).toBeInTheDocument();
    expect(runs.getByText(/You ran it/)).toBeInTheDocument();
    expect(runs.getByText(/The item to change is locked/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('brand_new_code')).toBeInTheDocument();
    expect(screen.getByText(/mystery/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('turns a rule off and offers undo, and asks before deleting', async () => {
    const user = userEvent.setup();
    state.rules = [rule({ name: 'Nightly' })];
    mock.execute.mockResolvedValue(rule({ name: 'Nightly', enabled: false, revision: 2 }));
    open('?tab=automations');
    await user.click(await screen.findByRole('button', { name: 'Turn off Nightly' }));
    expect(mock.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'automations.update',
        body: { expectedRevision: 1, rule: expect.any(Object) as object },
      }),
    );
    expect(await screen.findByRole('button', { name: 'Turn on Nightly' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete Nightly' }));
    expect(mock.execute).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'automations.remove' }),
    );
    // The question takes the keyboard to the safe answer, and keeping returns it to Delete.
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Delete Nightly' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Keep it' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Delete Nightly' }));
    await user.keyboard('{Tab}{Escape}');
    expect(screen.getByRole('button', { name: 'Delete Nightly' })).toHaveFocus();
    expect(executed('automations.remove')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Delete Nightly' }));
    await user.click(screen.getByRole('button', { name: 'Delete Nightly' }));
    expect(mock.execute).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'automations.remove' }),
    );
  });

  it('turns read-only when Core refuses a change', async () => {
    const user = userEvent.setup();
    state.rules = [rule({ name: 'Nightly' })];
    const { NixApiError, NixErrorKind } = await import('@nix/api-client');
    mock.execute.mockRejectedValue(
      new NixApiError({
        kind: NixErrorKind.Problem,
        code: 'forbidden',
        status: 403,
        message: 'no',
      }),
    );
    open('?tab=automations');
    await user.click(await screen.findByRole('button', { name: 'Turn off Nightly' }));
    expect(
      await screen.findByText(/You can see these automations but not change them/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn off Nightly' })).toBeNull();
    expect(screen.getByRole('button', { name: /Show runs/ })).toBeInTheDocument();
  });

  it('says plainly when the person may not see automations', async () => {
    const { NixApiError, NixErrorKind } = await import('@nix/api-client');
    mock.query.mockImplementation((endpoint: { operation: string }) =>
      endpoint.operation === 'automations.list'
        ? Promise.reject(
            new NixApiError({
              kind: NixErrorKind.Problem,
              code: 'automation.not_found',
              status: 404,
              message: 'no',
            }),
          )
        : Promise.resolve({
            items: [],
            nextCursor: null,
            enabled: false,
            abilities: [],
            runs: [],
            unread: 0,
            revision: 0,
          }),
    );
    open('?tab=automations');
    expect(await screen.findByText('Automations are not available to you')).toBeInTheDocument();
  });
});
