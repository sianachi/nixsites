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
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { saveDemoProject, takeDemoProject } from '../../demo/home-project';
import {
  createDemoWorkspace,
  createDemoFetch,
  DEMO_WORKSPACE,
  PRODUCT_LAUNCH,
} from '../../demo/demo-core';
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
      'Saturday picnic',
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

  it('starts with an editable picnic note and gradually reveals its checklist and board', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
    expect(within(welcome).getByText('Plan a picnic')).toBeVisible();
    await user.click(within(welcome).getByRole('button', { name: 'Start' }));
    const tour = await screen.findByRole('region', { name: 'Demo walkthrough' });
    const guide = within(tour);
    expect(guide.getByText('Step 1 of 3')).toBeVisible();
    expect(tour).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Saturday picnic');
    const note = await screen.findByRole('textbox', { name: 'Note body' });
    await waitFor(() => expect(note).toHaveTextContent('Riverside Park'));
    expect(note).toHaveAttribute('contenteditable', 'true');
    expect(screen.queryByRole('navigation', { name: 'Views' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add view' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Sandwiches' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Full project' })).toBeNull();
    await user.click(guide.getByRole('button', { name: 'Make checklist' }));
    expect(await guide.findByText('Step 2 of 3')).toBeVisible();
    const sandwiches = await screen.findByRole('checkbox', { name: 'Sandwiches' });
    expect(sandwiches).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Remove completed items' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hide done' })).toBeNull();
    expect(screen.getByText('1 of 5 done')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Mark Sandwiches done' })).toBeNull();
    await user.click(sandwiches);
    expect(await guide.findByText('You checked off “Sandwiches”')).toBeVisible();
    expect(guide.getByRole('button', { name: 'Make board' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await guide.findByText('Step 3 of 3')).toBeVisible();
    expect(guide.getByText(/“Sandwiches” checked off under You/)).toBeVisible();
    const card = () => screen.getByRole('button', { name: 'Mark Sandwiches done' });
    expect(await screen.findByRole('region', { name: 'You' })).toContainElement(card());
    expect(card()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('2 of 5 done')).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Views' })).toBeNull();
    await user.click(guide.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('checkbox', { name: 'Sandwiches' })).toBeChecked();
    await user.click(guide.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('textbox', { name: 'Note body' })).toBeVisible();
    await user.click(guide.getByRole('button', { name: 'Make checklist' }));
    await user.click(await guide.findByRole('button', { name: 'Make board' }));
    await user.click(await guide.findByRole('button', { name: 'Finish' }));
    expect(tour).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More tools for this note' })).toHaveFocus();
    expect(card()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Add view' })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Views' })).toBeVisible();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      '/demo/events/start',
      '/demo/events/first-task-change',
    ]);
  });

  it('turns the current note into live cards without sending the words or changing the prose', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    const note = await screen.findByRole('textbox', { name: 'Note body' });
    await waitFor(() => expect(note).toHaveTextContent('Riverside Park'));
    const words = 'Maya will book a studio. Luis will print posters and invite guests.';
    note.focus();
    await user.keyboard('{Control>}a{/Control}');
    await user.paste(words);
    await waitFor(() => expect(note).toHaveTextContent(words));
    expect(note).not.toHaveTextContent('Riverside Park');
    const tour = within(screen.getByRole('region', { name: 'Demo walkthrough' }));
    expect(tour.getByText('Pip · Simulated')).toBeVisible();
    await user.click(tour.getByRole('button', { name: 'Make checklist' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Invite guests' }));
    expect(screen.queryByRole('checkbox', { name: 'Sandwiches' })).toBeNull();
    expect(await screen.findByText('1 of 3 done')).toBeVisible();
    const posters = screen.getByRole('checkbox', { name: 'Print posters' });
    await user.click(posters);
    expect(await screen.findByText('2 of 3 done')).toBeVisible();
    expect(posters).toHaveFocus();
    expect(await tour.findByText('You checked off “Print posters”')).toBeVisible();
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(posters).not.toBeChecked());
    await user.click(tour.getByRole('button', { name: 'Make board' }));
    const luis = within(await screen.findByRole('region', { name: 'Luis' }));
    expect(luis.getByRole('button', { name: 'Mark Invite guests done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(tour.getByRole('button', { name: 'Back' }));
    await user.click(tour.getByRole('button', { name: 'Back' }));
    const sameNote = await screen.findByRole('textbox', { name: 'Note body' });
    await waitFor(() => expect(sameNote).toHaveTextContent(words));
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      '/demo/events/start',
      '/demo/events/first-task-change',
    ]);
    for (const [, request] of fetch.mock.calls) expect(request?.body).toBeUndefined();
  });

  it('uses native note headings as sections and carries checked tasks onto the board', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    const note = await screen.findByRole('textbox', { name: 'Note body' });
    await waitFor(() => expect(note).toHaveTextContent('Riverside Park'));
    note.focus();
    await user.keyboard('{Control>}a{/Control}');
    const markup = [
      '<h2>Workshop</h2>',
      '<ul data-type="taskList">',
      '<li data-type="taskItem" data-checked="true"><p>Find venue</p></li>',
      '<li data-type="taskItem" data-checked="false"><p>Print badges</p></li>',
      '</ul>',
      '<h2>Tickets</h2><p>Email guests</p>',
    ].join('');
    fireEvent.paste(note, {
      clipboardData: {
        types: ['text/html'],
        files: [],
        getData: (type: string) => (type === 'text/html' ? markup : ''),
      },
    });
    expect(await within(note).findByRole('heading', { name: 'Workshop' })).toBeVisible();
    expect(within(note).getByRole('checkbox', { name: /Find venue/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Make checklist' }));
    expect(await screen.findByRole('checkbox', { name: 'Find venue' })).toBeChecked();
    expect(screen.getByText('1 of 3 done')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Make board' }));
    const workshop = within(await screen.findByRole('region', { name: 'Workshop' }));
    expect(workshop.getByRole('button', { name: 'Mark Find venue done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const tickets = within(screen.getByRole('region', { name: 'Tickets' }));
    expect(tickets.getByRole('button', { name: 'Mark Email guests done' })).toBeVisible();
  });

  it('keeps an empty note open and lets the visitor try again without using the picnic data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    const note = await screen.findByRole('textbox', { name: 'Note body' });
    await waitFor(() => expect(note).toHaveTextContent('Riverside Park'));
    note.focus();
    await user.keyboard('{Control>}a{/Control}{Backspace}');
    await user.click(screen.getByRole('button', { name: 'Make checklist' }));
    expect(await screen.findByText(/Write a line in the note first/)).toBeVisible();
    expect(screen.getByText('Step 1 of 3')).toBeVisible();
    note.focus();
    await user.paste('Book trains. Reserve seats.');
    await user.click(screen.getByRole('button', { name: 'Make checklist' }));
    expect(await screen.findByRole('checkbox', { name: 'Reserve seats' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Sandwiches' })).toBeNull();
    await user.keyboard('{Control>}z{/Control}');
    expect(await screen.findByRole('checkbox', { name: 'Picnic blanket' })).toBeChecked();
    expect(screen.queryByText('You checked off “Picnic blanket”')).toBeNull();
  });

  it('can explore without making a change and undo a tick across views', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    await user.click(await screen.findByRole('button', { name: 'Make checklist' }));
    const tour = within(screen.getByRole('region', { name: 'Demo walkthrough' }));
    await user.click(await tour.findByRole('button', { name: 'Make board' }));
    const card = await screen.findByRole('button', { name: 'Mark Lemonade done' });
    expect(card).toHaveAttribute('aria-pressed', 'false');
    await user.click(card);
    expect(await screen.findByText('2 of 5 done')).toBeVisible();
    await user.click(tour.getByRole('button', { name: 'Back' }));
    const drink = await screen.findByRole('checkbox', { name: 'Lemonade' });
    expect(drink).toBeChecked();
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(drink).not.toBeChecked());
    expect(screen.getByText('1 of 5 done')).toBeVisible();
    expect(tour.getByText(/Check off “Sandwiches”/)).toBeVisible();
  });

  it('can end the demo walkthrough early and records the first successful task change once', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);

    expect(await screen.findByRole('textbox', { name: 'Note body' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Move Press kit to column' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Make Nix yours' })).not.toBeInTheDocument();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/demo/events/start']);

    const user = userEvent.setup();
    const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
    expect(screen.queryByRole('button', { name: 'Challenges' })).toBeNull();
    expect(within(welcome).getByText('Plan a picnic')).toBeVisible();
    await user.click(within(welcome).getByRole('button', { name: 'Start' }));
    const tour = await screen.findByRole('region', { name: 'Demo walkthrough' });
    expect(within(tour).getByText('Step 1 of 3')).toBeVisible();
    await user.click(within(tour).getByRole('button', { name: 'End tour' }));
    expect(tour).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More tools for this note' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Note body' })).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Product launch' }));
    await user.click(await screen.findByRole('button', { name: 'Move Press kit to column' }));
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

  it('keeps the larger Product launch example simple until its tools are requested', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'Product launch' }));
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
    expect(await screen.findByText('3 of 8 done')).toBeVisible();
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
      await user.click(await screen.findByRole('button', { name: 'Start' }));
      await user.click(await screen.findByRole('button', { name: 'Make checklist' }));
      await user.click(await screen.findByRole('checkbox', { name: 'Sandwiches' }));
      await screen.findByText('You checked off “Sandwiches”');
      const reset = async () => {
        await user.click(screen.getByRole('button', { name: 'Reset demo' }));
        return within(await screen.findByRole('dialog', { name: 'Reset the demo?' }));
      };
      const cancel = await reset();
      expect(
        cancel.getByText(/restart the walkthrough with the original picnic note/),
      ).toBeVisible();
      await user.click(cancel.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByText('Step 2 of 3')).toBeVisible();
      expect(screen.getByText('2 of 5 done')).toBeVisible();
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
      expect(within(welcome).getByText('Plan a picnic')).toBeVisible();
      await user.click(within(welcome).getByRole('button', { name: 'Start' }));
      expect(await screen.findByText('Step 1 of 3')).toBeVisible();
      expect(await screen.findByRole('textbox', { name: 'Note body' })).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Make checklist' }));
      expect(await screen.findByText('1 of 5 done')).toBeVisible();
      expect(screen.getByRole('checkbox', { name: 'Sandwiches' })).not.toBeChecked();
      expect(localStorage.getItem(account)).toBe('1');
    } finally {
      for (const key of [seen, layout, account]) localStorage.removeItem(key);
    }
  });

  it('returns to the demo welcome after cancelling or applying Customize Nix', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    const customize = async () => {
      const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
      expect(within(welcome).getByText('Plan a picnic')).toBeVisible();
      await user.click(within(welcome).getByRole('button', { name: 'Customize Nix' }));
      const preferences = await screen.findByRole('dialog', { name: 'Preferences' });
      expect(welcome).not.toBeInTheDocument();
      return within(preferences);
    };

    const first = await customize();
    await user.click(first.getByRole('radio', { name: 'Pine' }));
    await user.click(first.getByRole('button', { name: 'Cancel' }));
    const again = await customize();
    expect(again.getByRole('radio', { name: 'Pine' })).not.toBeChecked();
    await user.click(again.getByRole('button', { name: 'Sidebar' }));
    await user.click(again.getByRole('checkbox', { name: 'Calendar' }));
    await user.click(again.getByRole('button', { name: 'Apply preferences' }));
    const welcome = await screen.findByRole('dialog', { name: 'Welcome to Nix' });
    expect(within(welcome).getByText('Plan a picnic')).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).toBeNull();
    await user.click(within(welcome).getByRole('button', { name: 'Start' }));
    expect(await screen.findByText('Step 1 of 3')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Calendar' })).toBeVisible();
    expect(await screen.findByRole('textbox', { name: 'Note body' })).toBeVisible();
  });

  it('returns from another example to the picnic note and keeps edits on replay', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    expect(await screen.findByRole('textbox', { name: 'Note body' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Checklist' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Sandwiches' }));
    await screen.findByText('2 of 5 done');
    await user.click(await screen.findByRole('button', { name: 'Product launch' }));
    await screen.findByRole('button', { name: 'Full project' });
    await user.click(screen.getByRole('button', { name: 'Ada Demo' }));
    await user.click(await screen.findByRole('button', { name: 'Take a tour' }));
    await user.click(await screen.findByRole('button', { name: 'Customize Nix' }));
    const preferences = await screen.findByRole('dialog', { name: 'Preferences' });
    await user.click(within(preferences).getByRole('button', { name: 'Close' }));
    expect(await screen.findByText('Plan a picnic')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByText('Step 1 of 3')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Saturday picnic');
    await user.click(screen.getByRole('button', { name: 'Make checklist' }));
    expect(await screen.findByText(/Check off “Lemonade”/)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Make board' }));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByText('2 of 5 done')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mark Sandwiches done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('starts a replay with the note even when the visitor made the board the default', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'More tools for this note' }));
    await user.click(await screen.findByRole('button', { name: 'Board options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Set as default' }));
    const defaultBoard = () =>
      screen.findByRole('button', { name: 'Board', description: 'Opens by default' });
    expect(await defaultBoard()).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Ada Demo' }));
    await user.click(await screen.findByRole('button', { name: 'Take a tour' }));
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByText('Step 1 of 3')).toBeVisible();
    expect(await screen.findByRole('textbox', { name: 'Note body' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'End tour' }));
    expect(await defaultBoard()).toBeVisible();
  });

  it('starts a new walkthrough from the current tasks when replayed mid-tour', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    await user.click(await screen.findByRole('button', { name: 'Make checklist' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Sandwiches' }));
    await screen.findByText('You checked off “Sandwiches”');
    await user.click(await screen.findByRole('button', { name: 'Ada Demo' }));
    await user.click(await screen.findByRole('button', { name: 'Take a tour' }));
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    await user.click(await screen.findByRole('button', { name: 'Make checklist' }));
    expect(await screen.findByText(/Check off “Lemonade”/)).toBeVisible();
    expect(await screen.findByText('2 of 5 done')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Demo walkthrough' })).toHaveFocus();
  });

  it('keeps ticks visible in the simple checklist without changing a saved Hide done choice', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start' }));
    await user.click(await screen.findByRole('button', { name: 'Make checklist' }));
    expect(await screen.findByText('Step 2 of 3')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'End tour' }));
    await user.click(screen.getByRole('button', { name: 'More tools for this note' }));
    expect(await screen.findByRole('button', { name: 'Remove completed items' })).toBeVisible();
    const hide = screen.getByRole('button', { name: 'Hide done' });
    await user.click(hide);
    try {
      expect(screen.queryByRole('checkbox', { name: 'Picnic blanket' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Fewer tools for this note' }));
      expect(await screen.findByRole('checkbox', { name: 'Picnic blanket' })).toBeChecked();
      expect(screen.queryByRole('button', { name: 'Hide done' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'More tools for this note' }));
      expect(screen.getByRole('button', { name: 'Hide done' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(screen.queryByRole('checkbox', { name: 'Picnic blanket' })).toBeNull();
    } finally {
      localStorage.removeItem('nix.view.checklist-hide-done:picnic-checklist');
    }
  });

  it('offers a direct way back from a different project view with the same progress', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    localStorage.removeItem('nix.layout.demo-visitor.preferences-seen');
    await prepareDemo();
    render(<DemoPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Skip' }));
    await user.click(await screen.findByRole('button', { name: 'Product launch' }));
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
    await user.click(await screen.findByRole('button', { name: 'Product launch' }));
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
    expect(wizard.queryByText('You’ll return to the tour.')).toBeNull();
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
    await user.click(wizard.getByRole('radio', { name: 'OpenAI' }));
    await wizard.findByRole('option', { name: 'Default (GPT-6 Luna)' });
    expect(wizard.getByRole('combobox', { name: 'Chat model' })).toHaveValue('');
    expect(wizard.getByText(/Think harder uses GPT-6.2 Sol/)).toBeVisible();
    expect(wizard.queryByLabelText(/API key/i)).toBeNull();
    await user.click(wizard.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Welcome to Nix' })).toBeNull();
    expect(warnings).not.toHaveBeenCalledWith(
      '[demo] unhandled',
      expect.anything(),
      expect.anything(),
    );
  });

  it('rejects a supplied provider key in the demo model lookup', async () => {
    const nix = client();
    await expect(
      nix.execute(pets.providerModels('openai', 'demo-fixture-placeholder', '')),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('shows a connected companion and a conversation that already happened', async () => {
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

describe('a project from the homepage', () => {
  afterEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });
  it('opens each transferred page and the task board only in the requested demo', async () => {
    const project = {
      name: 'Weekend',
      pages: [
        { id: 'one', parent: null, title: 'Festival', body: 'First page' },
        {
          id: 'two',
          parent: 'one',
          title: 'Poster',
          body: 'Try charcoal\n\n![pixel](https://example.invalid/pixel)',
        },
      ],
      tasks: [
        {
          title: 'Book tickets',
          stage: 'Done' as const,
          due: '2027-02-03',
          owner: 'Sam',
          details: 'Pick up before noon.',
        },
      ],
      discussions: [{ pageId: 'one', comments: [{ author: 'Maya', body: 'Which seats?' }] }],
    };
    saveDemoProject(project);
    window.history.replaceState({}, '', '/demo?from=homepage');
    const passed = takeDemoProject();
    expect(passed).toEqual(project);
    expect(takeDemoProject()).toBeUndefined();
    const demo = createDemoWorkspace(undefined, passed);
    const api = createNixClient({
      baseUrl: 'https://demo.test',
      tokens: {
        getAccessToken: () => Promise.resolve('demo'),
        refreshAccessToken: () => Promise.resolve('demo'),
      },
      fetch: demo.fetch,
    });
    const id = new URL(demo.entry, 'https://demo.test').searchParams.get('item') ?? '';
    expect(demo.notes[id]).toBe('First page');
    expect(Object.values(demo.notes)).toContain('Pick up before noon.');
    expect(Object.values(demo.notes).join(' ')).not.toContain('example.invalid/pixel');
    const comments = await demo.fetch('https://demo.test/api/v1/items/' + id + '/comments');
    expect(await comments.text()).toContain('Which seats?');
    const boardDemo = createDemoWorkspace(undefined, { ...project, view: 'Board' });
    expect(boardDemo.entry).toContain('&view=board');
    expect(await titlesUnder(api, id)).toEqual(['Weekend tasks', 'Poster']);
    const results = await api.query(search.searchItems('charcoal', 20));
    expect(results.results.map((hit) => hit.title)).toContain('Poster');
    expect((await api.query(search.searchItems('Book tickets', 20))).results).toHaveLength(1);
    expect(Object.values(createDemoWorkspace().notes)).not.toContain('First page');
  });
});
