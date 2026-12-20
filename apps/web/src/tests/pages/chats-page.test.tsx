import { render, screen, waitFor, within } from '@testing-library/react';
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
const GROUP = 'a0000000-0000-4000-8000-000000000002';
const THREAD = 'a0000000-0000-4000-8000-000000000003';
const WAITING = 'b0000000-0000-4000-8000-000000000001';
const ROUTINE_JOB = 'b0000000-0000-4000-8000-000000000002';

const mock = vi.hoisted(() => ({
  query: vi.fn(),
  execute: vi.fn(),
  pets: { activePetId: '', profiles: [] as { id: string; name: string }[] },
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
    saved: { settings: { enabled: true, ...mock.pets } },
  }),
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

const state = {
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
  vi.resetAllMocks();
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
        return Promise.resolve({ revision: 7, settings: { enabled: true, ...mock.pets } });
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
      if (endpoint.operation === 'pets.saveSettings' && endpoint.body.settings) {
        mock.pets.activePetId = endpoint.body.settings.activePetId;
      }
      if (endpoint.operation === 'pets.runtime') {
        return Promise.resolve({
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

    const rest = within(screen.getByRole('region', { name: 'Everything else' }));
    const titles = rest.getAllByRole('listitem').map((row) => row.textContent);
    const order = [
      'Current conversation',
      'Trip ideas',
      'Launch crew',
      'Morning check',
      'Plan the launch',
      'Old chat',
    ];
    expect(order.map((title) => titles.findIndex((text) => text.includes(title)))).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });

  it('says a job came from a routine, by name', async () => {
    state.rules = [rule({ name: 'Morning prep' })];
    open();
    const job = (await screen.findByText(/Morning check/)).closest('li');
    expect(job).toHaveTextContent('Started by routine Morning prep');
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
      `/w/${WS}/pet`,
    );
  });

  it('resumes an archived AI conversation on the pet page', async () => {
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
    await waitFor(() => expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/pet`));
  });

  it('leaves the active pet alone when its own conversation is resumed', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Old chat/ }));
    expect(await screen.findByLabelText('address')).toHaveTextContent(`/w/${WS}/pet`);
    expect(executed('pets.saveSettings')).toEqual([]);
    expect(screen.queryByText(/Switched to/)).toBeNull();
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
    // Each pet has a current conversation; only the active pet's is a plain link to the pet page.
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
      expect(screen.getByLabelText('address')).toHaveTextContent(`/w/${WS}/pet`);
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
    await user.click(await screen.findByRole('button', { name: label }));
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toHaveLength(expected.length);
    for (const title of expected) expect(rows.some((text) => text.includes(title))).toBe(true);
    expect(screen.getByLabelText('address')).toHaveTextContent(`kind=${kind}`);
  });

  it('filters by title and says plainly when nothing matches', async () => {
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByRole('searchbox', { name: 'Filter by title' }), 'crew');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.type(screen.getByRole('searchbox', { name: 'Filter by title' }), 'zzz');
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
    expect(screen.queryByRole('button', { name: 'AI' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Chat note' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AI conversation' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Group chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Threads' })).toBeInTheDocument();
  });

  it('offers the AI filter, Chat note and AI conversation once it is configured', async () => {
    open();
    expect(await screen.findByRole('button', { name: 'AI' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chat note' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'AI conversation' })).toBeInTheDocument();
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
    expect(await screen.findByText(/These are your automations/)).toBeInTheDocument();
    expect(screen.queryByText(/pet routine/)).not.toBeInTheDocument();
  });
});

describe('the Automations tab', () => {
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
            parent: { kind: 'triggering_item' },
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
    const text = (await screen.findAllByRole('heading', { level: 3 })).map(
      (h) => h.closest('li')?.textContent ?? '',
    );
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
    ];
    open('?tab=automations');
    expect(
      await screen.findByText(/Paused by Nix after it failed several times/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Failed 3 times in a row/)).toBeInTheDocument();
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
