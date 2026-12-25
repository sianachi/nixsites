import 'fake-indexeddb/auto';
import {
  companionBodies,
  conversations,
  createNixClient,
  habits,
  items,
  navigation,
  pets,
  search,
  structure,
  views,
  workspaces,
} from '@nix/api-client';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDemoFetch, DEMO_WORKSPACE, PRODUCT_LAUNCH } from '../../demo/demo-core';
import { DemoPage, prepareDemo } from '../../demo/demo-page';

const client = () =>
  createNixClient({
    baseUrl: 'https://demo.test',
    tokens: {
      getAccessToken: () => Promise.resolve('demo'),
      refreshAccessToken: () => Promise.resolve('demo'),
    },
    fetch: createDemoFetch(),
  });

const titlesUnder = async (
  nix: ReturnType<typeof client>,
  parentId?: string,
): Promise<string[]> => {
  const titles: string[] = [];
  for await (const item of nix.paginate(items.listItems(DEMO_WORKSPACE, { parentId })))
    titles.push(item.title);
  return titles;
};

const rootId = async (
  nix: ReturnType<typeof client>,
  title: string,
): Promise<string | undefined> => {
  for await (const item of nix.paginate(items.listItems(DEMO_WORKSPACE, {})))
    if (item.title === title) return item.id;
  return undefined;
};

/** The demo's Core answers the real API client from memory, and the app never reaches a server. */
describe('the demo', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('serves the default navigation and change reads entirely from the sample workspace', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const nix = client();
    const bootstrap = await nix.query(navigation.bootstrap(DEMO_WORKSPACE));
    const workspace = await nix.query(navigation.openWorkspace(DEMO_WORKSPACE));
    expect(bootstrap.initialWorkspace).toEqual(workspace);
    const board = await nix.query(navigation.openItem(PRODUCT_LAUNCH));
    const child = board.children?.items.find((row) => row.title === 'Press kit');
    if (!child) throw new Error('Missing sample task.');
    await nix.execute(
      items.setItemSettings(DEMO_WORKSPACE, PRODUCT_LAUNCH, { hideChildren: true }),
    );
    const path = await nix.query(navigation.itemPath(DEMO_WORKSPACE, child.id));
    expect(path.path[0]?.hideChildren).toBe(true);
    expect(path.path.map((node) => node.id)).toEqual([PRODUCT_LAUNCH, child.id]);
    const hidden = await nix.query(navigation.hiddenItemTitles(DEMO_WORKSPACE, [child.id]));
    expect(hidden.entries[0]?.title).toBe(child.title);
    const message = workspace.roots.items.find((item) => item.type === 'message');
    if (!message) throw new Error('Missing sample thread.');
    const thread = await nix.query(navigation.messageThread(message.id));
    expect(thread.replies).toHaveLength(3);
    const last = thread.replies.at(-1);
    if (!last) throw new Error('Missing sample reply.');
    expect((await nix.query(navigation.messageThread(last.id))).root.id).toBe(message.id);
    const date = new Date().toISOString().slice(0, 10);
    const day = await nix.query(
      navigation.myDay(DEMO_WORKSPACE, date, 'UTC', ['habits', 'tasks', 'schedule', 'upcoming']),
    );
    const habits = day.habits?.results.map((habit) => habit.id) ?? [];
    expect(habits).toHaveLength(4);
    const trackers = await nix.query(navigation.habitTrackers(DEMO_WORKSPACE, habits, date, date));
    expect(trackers.entries.map((entry) => entry.tracker?.habitId)).toEqual(habits);
    const controller = new AbortController();
    try {
      const changes = navigation.changeFrames(
        nix,
        { inbox: 0, unread: 0, comments: [] },
        controller.signal,
      );
      expect((await changes.next()).value).toMatchObject({ state: 'ok' });
      await changes.return();
    } finally {
      controller.abort();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('serves a workspace whose writes stick until the tab reloads', async () => {
    const nix = client();

    expect((await nix.query(workspaces.workspaceById(DEMO_WORKSPACE))).name).toBe(
      'Northwind Studio',
    );
    expect(await titlesUnder(nix)).toEqual([
      'Product launch',
      'Priorities',
      'Launch brief',
      'Plan launch week with Pip',
      'Habits',
      'Launch budget',
      'Hosting decision',
    ]);

    const created = await nix.execute(
      items.createItem(DEMO_WORKSPACE, {
        type: 'note',
        title: 'QA pass',
        parentId: PRODUCT_LAUNCH,
        properties: { status: 'To do' },
      }),
    );
    expect(created.properties).toEqual({ status: 'To do' });
    expect(await titlesUnder(nix, PRODUCT_LAUNCH)).toContain('QA pass');

    await nix.execute(items.deleteItem(DEMO_WORKSPACE, created.id));
    expect(await titlesUnder(nix, PRODUCT_LAUNCH)).not.toContain('QA pass');
    await nix.execute(items.restoreItem(DEMO_WORKSPACE, created.id));
    expect(await titlesUnder(nix, PRODUCT_LAUNCH)).toContain('QA pass');

    const board = await nix.execute(
      items.createStructuredItem(DEMO_WORKSPACE, {
        type: 'note',
        title: 'Reading list',
        parentId: null,
        schema: {
          properties: [
            {
              key: 'stage',
              label: 'Stage',
              type: 'select',
              options: ['Next', 'Done'],
              required: false,
            },
            // The wizard sends null choices for a field without any; Core stores an empty list.
            { key: 'notes', label: 'Notes', type: 'text', options: null, required: false },
          ],
          inherit: true,
        },
        views: {
          views: [{ id: 'board', name: 'Board', kind: 'board', groupBy: 'stage' }],
          default: 'board',
        },
        publishInteractiveFormViewId: null,
      } as Parameters<typeof items.createStructuredItem>[1]),
    );
    expect(await titlesUnder(nix)).toContain('Reading list');
    expect((await nix.query(views.containerViews(board.item.id))).default).toBe('board');
    const schema = await nix.query(structure.effectiveSchema(board.item.id));
    expect(schema.properties.map((property) => property.options)).toEqual([['Next', 'Done'], []]);

    // A fresh Core is a reload: the sample data again, without the visitor's edits.
    expect(await titlesUnder(client(), PRODUCT_LAUNCH)).not.toContain('QA pass');
  });

  it('can end the demo walkthrough early and records the first successful task change once', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);

    expect(await screen.findByRole('button', { name: 'Move Press kit to column' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Make Nix yours' })).not.toBeInTheDocument();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/demo/events/start']);

    const user = userEvent.setup();
    const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
    expect(screen.queryByRole('button', { name: 'Challenges' })).toBeNull();
    expect(within(welcome).getByText('Step 1 of 3')).toBeVisible();
    await user.click(within(welcome).getByRole('button', { name: 'Next' }));
    const tour = await screen.findByRole('region', { name: 'Demo walkthrough' });
    expect(within(tour).getByText('Step 2 of 3')).toBeVisible();
    await user.click(within(tour).getByRole('button', { name: 'End tour' }));
    expect(tour).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Full project' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Move Press kit to column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Move to In progress' }));
    await user.click(screen.getByRole('button', { name: 'Move Press kit to column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Move to Done' }));

    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      '/demo/events/start',
      '/demo/events/first-task-change',
    ]);
    for (const [, options] of fetch.mock.calls) {
      expect(options).toEqual({
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: true,
      });
    }
  });

  it('finishes the tour on the same tasks and reveals project tools only on request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    const guide = await screen.findByRole('region', { name: 'Demo walkthrough' });
    expect(within(guide).getByText(/circle next to “Press kit”/)).toBeVisible();
    expect(guide).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Full project' })).toBeNull();

    const progress = await screen.findByRole('progressbar', { name: 'Tasks done' });
    expect(progress).toHaveAttribute('aria-valuemax', '8');
    expect(progress).toHaveAttribute('aria-valuenow', '2');
    expect(screen.queryByRole('navigation', { name: 'Views' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add view' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Unset' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Quick filters' })).toBeNull();
    const pressKit = () => screen.getByRole('button', { name: 'Mark Press kit done' });
    await user.click(pressKit());
    await waitFor(() => {
      expect(progress).toHaveAttribute('aria-valuenow', '3');
    });
    expect(screen.getByRole('region', { name: 'Done' })).toContainElement(pressKit());
    expect(await within(guide).findByText('“Press kit” moved to Done')).toBeVisible();
    expect(within(guide).getByRole('button', { name: 'See in list' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Step 3 of 3')).toBeVisible();
    expect(screen.getByText(/“Press kit” is done here too/)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: /priority/i })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /due/i })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Views' })).toBeNull();
    expect(await screen.findByRole('combobox', { name: 'Status for Press kit' })).toHaveValue(
      'Done',
    );
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.queryByRole('region', { name: 'Demo walkthrough' })).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Full project' })).toHaveFocus();
    });
    expect(await screen.findByText('3 of 8 done')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Done' })).toContainElement(pressKit());
    await user.click(screen.getByRole('button', { name: 'Add an item to To do' }));
    const draft = () => screen.getByRole('textbox', { name: 'Add an item to To do' });
    await user.type(draft(), 'Review copy');
    const more = screen.getByRole('button', { name: 'Full project' });
    await user.click(more);
    expect(screen.getByRole('navigation', { name: 'Views' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add view' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Unset' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Quick filters' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Done' })).toContainElement(pressKit());
    expect(draft()).toHaveValue('Review copy');
    const less = screen.getByRole('button', { name: 'Simple board' });
    expect(less).toHaveFocus();
    await user.click(less);
    expect(screen.getByRole('button', { name: 'Full project' })).toHaveFocus();
    expect(draft()).toHaveValue('Review copy');
    expect(screen.queryByRole('button', { name: 'Add view' })).toBeNull();
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'To do' })).toContainElement(pressKit());
    });
    expect(screen.getByRole('progressbar', { name: 'Tasks done' })).toHaveAttribute(
      'aria-valuenow',
      '2',
    );
  });

  it('restarts the walkthrough and restores sample tasks on reset, even after a previous visit', async () => {
    const seen = 'nix.layout.demo-visitor.preferences-seen';
    const layout = 'nix.layout.demo-visitor';
    const account = 'nix.layout.other-account.preferences-seen';
    localStorage.setItem(seen, '1');
    localStorage.setItem(account, '1');
    localStorage.setItem(layout, JSON.stringify({ preset: 'full', overrides: {} }));
    const mockFetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', mockFetch);
    const user = userEvent.setup();
    try {
      await prepareDemo();
      const demo = render(<DemoPage />);
      await user.click(await screen.findByRole('button', { name: 'Next' }));
      await user.click(await screen.findByRole('button', { name: 'Mark Press kit done' }));
      await screen.findByText('“Press kit” moved to Done');
      const reset = async () => {
        await user.click(screen.getByRole('button', { name: 'Reset demo' }));
        return within(await screen.findByRole('dialog', { name: 'Reset the demo?' }));
      };
      const cancel = await reset();
      expect(cancel.getByText(/restart the walkthrough/)).toBeVisible();
      await user.click(cancel.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByText('Step 2 of 3')).toBeVisible();
      expect(screen.getByText('3 of 8 done')).toBeVisible();
      const confirm = await reset();
      const reload = vi.fn();
      vi.stubGlobal('location', { origin: window.location.origin, reload });
      await user.click(confirm.getByRole('button', { name: 'Discard edits' }));
      expect(reload).toHaveBeenCalledOnce();
      demo.unmount();
      vi.unstubAllGlobals();
      vi.stubGlobal('fetch', mockFetch);
      await prepareDemo();
      render(<DemoPage />);
      const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
      expect(within(welcome).getByText('Step 1 of 3')).toBeVisible();
      await user.click(within(welcome).getByRole('button', { name: 'Next' }));
      expect(await screen.findByText('2 of 8 done')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Mark Press kit done' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      expect(localStorage.getItem(account)).toBe('1');
    } finally {
      for (const key of [seen, layout, account]) localStorage.removeItem(key);
    }
  });

  it('lets a visitor skip the task or replay the walkthrough without resetting edits', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'Mark Press kit done' }));
    await screen.findByText('3 of 8 done');
    await user.click(screen.getByRole('button', { name: 'Ada Demo' }));
    await user.click(await screen.findByRole('button', { name: 'Take a tour' }));
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/circle next to “Email announcement”/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Skip step' }));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByText('3 of 8 done')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mark Press kit done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('starts a new walkthrough from the current tasks when replayed mid-tour', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Mark Press kit done' }));
    await screen.findByText('“Press kit” moved to Done');
    await user.click(screen.getByRole('button', { name: 'Ada Demo' }));
    await user.click(await screen.findByRole('button', { name: 'Take a tour' }));
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/circle next to “Email announcement”/)).toBeVisible();
    expect(screen.getByText('3 of 8 done')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Demo walkthrough' })).toHaveFocus();
  });

  it('offers a direct way back from a different project view with the same progress', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'Mark Press kit done' }));
    await screen.findByText('3 of 8 done');
    await user.click(screen.getByRole('button', { name: 'Full project' }));
    const list = within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', {
      name: /^list$/i,
    });
    await user.click(list);
    await waitFor(() => {
      expect(list).toHaveAttribute('aria-current', 'page');
    });
    await user.click(screen.getByRole('button', { name: 'Simple board' }));
    expect(await screen.findByText('3 of 8 done')).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Views' })).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByText('Press kit'),
    ).toBeVisible();
  });

  it('checks the impact of a choice rename, restores the draft on reopen and undoes the saved change', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
    await user.click(within(welcome).getByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'Full project' }));
    const settings = async () => {
      await user.click(await screen.findByRole('button', { name: 'Item settings' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Item settings' }));
      await user.click(dialog.getByRole('button', { name: 'Fields' }));
      await user.click(await dialog.findByRole('button', { name: /^Status/ }));
      return dialog;
    };
    const panel = await settings();
    const input = panel.getByLabelText('Choice 2');
    await user.clear(input);
    await user.type(input, 'Working');
    await panel.findAllByText('4 values will change', {}, { timeout: 5000 });
    await user.click(panel.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Item settings' })).toBeNull();
    });
    const restored = await settings();
    expect(restored.getByLabelText('Choice 2')).toHaveValue('Working');
    const apply = restored.getByRole('button', { name: 'Apply changes' });
    await waitFor(
      () => {
        expect(apply).toBeEnabled();
      },
      { timeout: 5000 },
    );
    await user.click(apply);
    await waitFor(() => {
      expect(apply).not.toBeInTheDocument();
    });
    expect(await screen.findByText('Working')).toBeVisible();
    await user.keyboard('{Control>}z{/Control}');
    expect(await screen.findByText('In progress', {}, { timeout: 5000 })).toBeVisible();
    expect(screen.queryByText('Working')).toBeNull();
  });

  it('keeps appearance and scripted AI accessible in Preferences', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    const warnings = vi.spyOn(console, 'warn');
    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'Ada Demo' }));
    await user.click(await screen.findByRole('button', { name: 'Preferences' }));
    const wizard = within(await screen.findByRole('dialog', { name: 'Preferences' }));
    await user.click(wizard.getByRole('button', { name: 'AI' }));
    expect(await wizard.findByText(/scripted replies/)).toBeVisible();
    expect(wizard.getByRole('radio', { name: 'Pip' })).toBeChecked();
    await user.click(wizard.getByRole('radio', { name: 'Fox' }));
    await user.click(wizard.getByRole('radio', { name: 'OpenRouter' }));
    expect(wizard.getByRole('radio', { name: 'Fox' })).toBeChecked();
    expect(wizard.getByRole('radio', { name: 'OpenRouter' })).toBeChecked();
    expect(wizard.queryByLabelText(/API key/i)).toBeNull();
    await wizard.findByRole('option', { name: 'GPT-4o' });
    const model = wizard.getByRole('combobox', { name: 'Chat model' });
    await user.selectOptions(model, 'openai/gpt-4o');
    expect(model).toHaveValue('openai/gpt-4o');
    expect(warnings).not.toHaveBeenCalledWith(
      '[demo] unhandled',
      expect.anything(),
      expect.anything(),
    );
  });

  it('shows a connected pet and a conversation that already happened', async () => {
    const nix = client();
    const { settings } = await nix.query(pets.settings());
    expect(settings.enabled).toBe(true);
    expect(settings.profiles[0]?.provider).toBe('anthropic');

    const chat = (await titlesUnder(nix)).includes('Plan launch week with Pip');
    expect(chat).toBe(true);
    const root = [];
    for await (const item of nix.paginate(items.listItems(DEMO_WORKSPACE, {}))) root.push(item);
    const itemId = root.find((item) => item.title === 'Plan launch week with Pip')?.id ?? '';
    const { items: messages } = await nix.query(conversations.messages(itemId));
    expect(messages).toHaveLength(6);
    expect(messages[1]?.text).toContain('Beta tester outreach](/w/');
    expect(messages[3]?.text).toContain('```openui-lang');
    expect(messages[5]?.text).toContain('Friday launches');
  });

  it('answers a new message with the scripted reply', async () => {
    vi.useFakeTimers();
    const nix = client();
    const root = [];
    for await (const item of nix.paginate(items.listItems(DEMO_WORKSPACE, {}))) root.push(item);
    const itemId = root.find((item) => item.title === 'Plan launch week with Pip')?.id ?? '';

    const sent = await nix.execute(
      conversations.send(itemId, { requestId: crypto.randomUUID(), text: 'Hello?' }),
    );
    expect(sent.turn?.status).toBe('running');
    await vi.advanceTimersByTimeAsync(1000);
    const { items: messages } = await nix.query(conversations.messages(itemId), {
      forceRefresh: true,
    });
    expect(messages.at(-2)?.text).toBe('Hello?');
    expect(messages.at(-1)?.text).toContain('my replies are scripted');
    vi.useRealTimers();
  });

  it('searches titles and note bodies for real matches', async () => {
    const nix = client();
    const titles = async (query: string) =>
      (await nix.query(search.searchItems(query, 20))).results.map((hit) => hit.title);

    const launch = await titles('launch');
    expect(launch).toEqual(
      expect.arrayContaining(['Product launch', 'Launch brief', 'Launch budget', 'Launch video']),
    );
    expect(await titles('beta sign-ups')).toContain('Launch brief');
    expect(await titles('zzzz')).toEqual([]);
    expect(await titles('la')).toEqual([]);
  });

  it('keeps habits with check-ins that can be changed', async () => {
    const nix = client();
    const habitItems = await titlesUnder(nix, (await rootId(nix, 'Habits')) ?? '');
    expect(habitItems).toEqual([
      'Morning run',
      'Read 20 pages',
      'Drink water',
      'Stretch before bed',
    ]);

    const id = await rootId(nix, 'Habits').then(async (habitsId) => {
      for await (const item of nix.paginate(
        items.listItems(DEMO_WORKSPACE, { parentId: habitsId }),
      ))
        if (item.title === 'Read 20 pages') return item.id;
      return '';
    });
    const range = [new Date(Date.now() - 6 * 86_400_000), new Date()].map((date) =>
      date.toISOString().slice(0, 10),
    );
    const before = await nix.query(habits.readHabit(id, range[0] ?? '', range[1] ?? ''), {
      forceRefresh: true,
    });
    expect(before.checkIns.length).toBeGreaterThan(3);
    expect(before.progress?.bestStreak).toBeGreaterThan(3);

    await nix.execute(habits.checkIn(id, range[1] ?? '', { completed: true, quantity: null }));
    const after = await nix.query(habits.readHabit(id, range[0] ?? '', range[1] ?? ''), {
      forceRefresh: true,
    });
    expect(after.checkIns.find((entry) => entry.occurredOn === range[1])?.completed).toBe(true);
    const today = range[1] ?? '';
    const { entries } = await nix.query(
      navigation.habitTrackers(DEMO_WORKSPACE, [id], today, today),
    );
    expect(entries[0]?.tracker?.occurrences).toMatchObject([
      { date: today, scheduled: true, state: 'completed', completed: true },
    ]);
    expect(entries[0]?.tracker?.progress).toMatchObject({
      planned: 1,
      completed: 1,
      completionRate: 1,
    });
  });

  it('holds an artifact whose body is an OpenUI program', async () => {
    const nix = client();
    const id = (await rootId(nix, 'Launch budget')) ?? '';
    expect((await nix.query(items.itemById(id))).type).toBe('artifact');

    const { updates } = await nix.query(companionBodies.bodyUpdates(id, '0'));
    expect(updates).toHaveLength(1);
    expect(
      (await nix.query(companionBodies.bodyUpdates('0199a000-0000-7000-8000-00000000ffff', '0')))
        .updates,
    ).toEqual([]);
  });
});
