import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { App } from '../../app';
import {
  STUB_AI_ON,
  STUB_WORKSPACE,
  item,
  stubCoreApi,
} from '@nix/web-foundation/testing/api-stub';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';
import { dateText, shiftedDay, todayInTimezone } from '@nix/web-views/habit-tracker/habit-days';
import { recordRecentItem } from '@nix/web-foundation/lib/recent-items';
import { WIDGET_CATALOG, WIDGET_NAMES } from '../../productivity/use-my-day-widgets';
import { notifyItemChildrenChanged } from '@nix/web-foundation/lib/item-children-changed';

const READ = item({ id: 'a1111111-1111-4111-8111-111111111111', title: 'Read' });
const WALK = item({ id: 'b2222222-2222-4222-8222-222222222222', title: 'Walk' });
const HOME = `/w/${STUB_WORKSPACE.id}`;

function dayList(
  url: URL,
  widget: 'tasks' | 'habits' | 'upcoming',
  results: readonly unknown[],
  truncated = false,
): Response {
  const date = url.searchParams.get('date');
  return Response.json({
    workspaceId: STUB_WORKSPACE.id,
    date,
    timeZone: url.searchParams.get('timeZone'),
    schedule: null,
    tasks: null,
    upcoming: null,
    habits: null,
    unavailable: [],
    [widget]: {
      workspaceId: STUB_WORKSPACE.id,
      today: date,
      limit: 500,
      truncated,
      groupBy: null,
      groups: [],
      results,
    },
  });
}

function habitsStub({
  truncated = false,
  fail = false,
  timezone = 'UTC',
  initiallyChecked = false,
} = {}) {
  stubCoreApi({ items: [READ, WALK], uiSettings: { 'myDay.widgets': ['habits'] } });
  const fallback = globalThis.fetch;
  const checked = new Map<string, boolean>();
  if (initiallyChecked) checked.set(READ.id, true);
  const writes: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
    const url = new URL(address, 'http://localhost');
    const method =
      init?.method ?? (typeof input !== 'string' && 'method' in input ? input.method : 'GET');
    if (url.pathname.endsWith('/my-day') && method === 'GET') {
      if (fail)
        return Response.json(
          { code: 'query.unavailable', detail: 'Core is unavailable.' },
          { status: 503 },
        );
      return dayList(
        url,
        'habits',
        [READ, WALK].map((habit, index) => ({
          id: habit.id,
          title: habit.title,
          type: 'note',
          workspaceId: STUB_WORKSPACE.id,
          containerId: index === 0 ? 'c3333333-3333-4333-8333-333333333333' : null,
          containerTitle: index === 0 ? 'Learning' : null,
          properties: {},
          group: null,
        })),
        truncated,
      );
    }
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';
    const tracker = (id: string) => ({
      habitId: id,
      frequency: 'daily',
      weekdays: [],
      timezone,
      startDate: '2026-01-01',
      target: 1,
      unit: 'times',
      reminderTime: null,
      status: 'active',
      weeks: [],
      occurrences: Array.from(
        { length: 1 + (Date.parse(to) - Date.parse(from)) / 86_400_000 },
        (_, i) => {
          const date = shiftedDay(from, i);
          const completed = checked.get(id) === true && date === todayInTimezone(timezone);
          return {
            date,
            completed,
            scheduled: true,
            state: completed ? 'done' : 'pending',
            target: 1,
            unit: 'times',
            quantity: null,
          };
        },
      ),
      progress: null,
      months: null,
      checkIns:
        checked.has(id) && todayInTimezone(timezone) >= from && todayInTimezone(timezone) <= to
          ? [
              {
                id: READ.id,
                occurredOn: todayInTimezone(timezone),
                completed: checked.get(id),
                quantity: null,
              },
            ]
          : [],
    });
    if (url.pathname.endsWith('/habits') && method === 'GET') {
      return Response.json({
        entries: url.searchParams
          .get('ids')
          ?.split(',')
          .map((habitId) => ({
            habitId,
            tracker: tracker(habitId),
            error: null,
          })),
      });
    }
    const match = /^\/api\/v1\/items\/([^/]+)\/habit(?:\/check-ins\/([^/]+))?$/.exec(url.pathname);
    const id = match?.[1];
    const day = match?.[2];
    if (id !== undefined) {
      if (day !== undefined) {
        writes.push(`${method}:${id}:${day}`);
        if (method === 'DELETE') {
          checked.delete(id);
          return new Response(null, { status: 204 });
        }
        const body = z
          .object({ completed: z.boolean() })
          .parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
        checked.set(id, body.completed);
        return Response.json({
          id: READ.id,
          occurredOn: day,
          completed: body.completed,
          quantity: null,
        });
      }
      return Response.json(tracker(id));
    }
    return fallback(input, init);
  });
  return writes;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  signedIn();
});

it('brings habits from different sources together and writes check-ins to the original habit', async () => {
  const writes = habitsStub({ truncated: true });
  renderAt(<App />, `${HOME}/habits`);
  expect(await screen.findByRole('button', { name: 'Open Read' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Open Walk' })).toBeVisible();
  expect(
    within(await screen.findByRole('table', { name: 'Today habit check-ins' })).getByText(
      'Learning',
    ),
  ).toBeVisible();
  expect(screen.getByText(/Some habits have not been loaded/)).toBeVisible();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'root');
  expect(screen.queryByRole('button', { name: 'Open Read' })).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'all');
  await userEvent.type(screen.getByRole('searchbox', { name: 'Find a habit' }), 'Read');
  expect(screen.queryByRole('button', { name: 'Open Walk' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /^Check in Read,/ }));
  await waitFor(() => {
    expect(writes).toContain(`PUT:${READ.id}:${dateText(new Date())}`);
  });
  expect(
    await screen.findByRole('button', { name: /^Done: undo check-in for Read,/ }),
  ).toBeVisible();
});

it('keeps a failed aggregate read distinct from an empty tracker', async () => {
  habitsStub({ fail: true });
  renderAt(<App />, `${HOME}/habits`);
  expect(await screen.findByRole('heading', { name: 'Habits could not be loaded' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(screen.queryByText('No habits yet')).not.toBeInTheDocument();
});

it.each([
  { reader: 'Etc/GMT+12', habit: 'Pacific/Kiritimati', instant: '2026-11-30T11:00:00Z' },
  { reader: 'Pacific/Kiritimati', habit: 'Etc/GMT+12', instant: '2026-11-29T10:00:00Z' },
])(
  'includes saved progress on the habit day when $reader and $habit are 26 hours apart',
  async ({ reader, habit, instant }) => {
    const previous = process.env.TZ;
    process.env.TZ = reader;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(instant));
    try {
      habitsStub({ timezone: habit, initiallyChecked: true });
      renderAt(<App />, `${HOME}/habits`);
      expect(
        await screen.findByRole('button', { name: /^Done: undo check-in for Read,/ }),
      ).toBeVisible();
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
      vi.useRealTimers();
    }
  },
);

it('shows a task as incomplete again when another edit restores it after completion', async () => {
  const writes = stubCoreApi({ items: [READ], uiSettings: { 'myDay.widgets': ['tasks'] } });
  const fallback = globalThis.fetch;
  let externallyReset = false;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const address = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
    if (
      new URL(address, 'http://localhost').pathname.endsWith('/properties') &&
      init?.method === 'PATCH'
    ) {
      return fallback(input, init).then(() => Response.json(READ));
    }
    const url = new URL(address, 'http://localhost');
    if (url.pathname.endsWith('/my-day')) {
      const complete = !externallyReset && writes.properties.at(-1)?.properties.completion === true;
      return Promise.resolve(
        dayList(
          url,
          'tasks',
          complete
            ? []
            : [
                {
                  id: READ.id,
                  title: READ.title,
                  workspaceId: STUB_WORKSPACE.id,
                  type: 'note',
                  containerId: null,
                  containerTitle: null,
                  properties: { completion: false },
                  group: null,
                },
              ],
        ),
      );
    }
    return fallback(input, init);
  });
  renderAt(<App />, `${HOME}/my-day`);
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Complete Read' }));
  await waitFor(() => {
    expect(screen.queryByRole('checkbox', { name: 'Complete Read' })).not.toBeInTheDocument();
  });
  externallyReset = true;
  notifyItemChildrenChanged(STUB_WORKSPACE.id, null);
  expect(await screen.findByRole('checkbox', { name: 'Complete Read' })).not.toBeChecked();
});

it('adds, reorders and removes personal widgets with undo, and reloads the saved layout', async () => {
  stubCoreApi({ uiSettings: { 'myDay.widgets': ['daily-note'] } });
  const mounted = renderAt(<App />, `${HOME}/my-day`);
  const user = userEvent.setup();
  expect(await screen.findByRole('region', { name: "Today's note" })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Add widget' }));
  await user.click(screen.getByRole('menuitem', { name: 'Schedule' }));
  expect(await screen.findByRole('region', { name: 'Schedule' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Move Schedule up' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Move Schedule up' })).toBeDisabled();
  });
  await user.click(screen.getByRole('button', { name: "Remove Today's note widget" }));
  await waitFor(() => {
    expect(screen.queryByRole('region', { name: "Today's note" })).not.toBeInTheDocument();
  });
  const message = await screen.findByText("Removed Today's note widget");
  const notice = message.closest<HTMLElement>('[role="status"]');
  if (notice === null) throw new Error('Undo notice missing');
  await user.click(within(notice).getByRole('button', { name: /^Undo/ }));
  expect(await screen.findByRole('region', { name: "Today's note" })).toBeVisible();
  mounted.unmount();
  renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByRole('region', { name: 'Schedule' })).toBeVisible();
  expect(screen.getByRole('region', { name: "Today's note" })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Move Schedule up' })).toBeDisabled();
  expect(screen.queryByRole('region', { name: 'Tasks' })).not.toBeInTheDocument();
});

it('skips the saved AI widgets and does not offer them while AI is not configured', async () => {
  stubCoreApi({ uiSettings: { 'myDay.widgets': ['daily-note', 'ask-pet', 'pet-spend'] } });
  renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByRole('region', { name: "Today's note" })).toBeVisible();
  expect(screen.queryByRole('region', { name: WIDGET_NAMES['ask-pet'] })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: WIDGET_NAMES['pet-spend'] })).not.toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Add widget' }));
  expect(screen.queryByRole('menuitem', { name: WIDGET_NAMES['pet-approvals'] })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: WIDGET_NAMES['pet-activity'] })).toBeNull();
  expect(screen.getByRole('menuitem', { name: WIDGET_NAMES.tasks })).toBeVisible();
});

it('shows the saved AI widgets once AI is configured', async () => {
  stubCoreApi({
    petSettings: STUB_AI_ON,
    uiSettings: { 'myDay.widgets': ['daily-note', 'ask-pet'] },
  });
  renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByRole('region', { name: WIDGET_NAMES['ask-pet'] })).toBeVisible();
});

it('offers every catalog widget and keeps the expanded layout after reopening My Day', async () => {
  stubCoreApi({ petSettings: STUB_AI_ON, uiSettings: { 'myDay.widgets': [] } });
  const mounted = renderAt(<App />, `${HOME}/my-day`);
  const user = userEvent.setup();
  for (const widget of WIDGET_CATALOG) {
    await user.click(await screen.findByRole('button', { name: 'Add widget' }));
    await user.click(screen.getByRole('menuitem', { name: WIDGET_NAMES[widget] }));
    expect(await screen.findByRole('region', { name: WIDGET_NAMES[widget] })).toBeVisible();
    await waitFor(() => expect(screen.queryByText('Saving layout…')).not.toBeInTheDocument());
  }
  expect(screen.getByRole('button', { name: 'Add widget' })).toBeDisabled();
  mounted.unmount();
  renderAt(<App />, `${HOME}/my-day`);
  for (const widget of WIDGET_CATALOG)
    expect(await screen.findByRole('region', { name: WIDGET_NAMES[widget] })).toBeVisible();
});

it('captures consecutive notes in the workspace and undoes only the most recent capture', async () => {
  stubCoreApi({ uiSettings: { 'myDay.widgets': ['capture'] } });
  const core = globalThis.fetch;
  const creates: unknown[] = [];
  const removals: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const address = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
    const url = new URL(address, 'http://localhost');
    if (url.pathname.endsWith('/items') && init?.method === 'POST' && typeof init.body === 'string')
      creates.push(JSON.parse(init.body));
    if (init?.method === 'DELETE') removals.push(url.pathname);
    return core(input, init);
  });
  renderAt(<App />, `${HOME}/my-day`);
  const user = userEvent.setup();
  const input = await screen.findByRole('textbox', { name: 'Quick note' });
  await user.type(input, 'First thought');
  await user.click(screen.getByRole('button', { name: 'Save note' }));
  expect(await screen.findByText('Saved First thought')).toBeVisible();
  expect(input).toHaveValue('');
  await user.type(input, 'Second thought');
  await user.keyboard('{Enter}');
  expect(await screen.findByText('Saved Second thought')).toBeVisible();
  expect(creates).toEqual([
    expect.objectContaining({ title: 'First thought' }),
    expect.objectContaining({ title: 'Second thought' }),
  ]);
  const message = screen.getByText('Captured Second thought');
  const notice = message.closest<HTMLElement>('[role="status"]');
  if (notice === null) throw new Error('Undo notice missing');
  await user.click(within(notice).getByRole('button', { name: /^Undo/ }));
  await waitFor(() => expect(screen.queryByText('Saved Second thought')).not.toBeInTheDocument());
});

it('keeps a focus deadline through reopening, pauses it and restores the previous timer with Undo', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    stubCoreApi({ uiSettings: { 'myDay.widgets': ['focus'] } });
    const mounted = renderAt(<App />, `${HOME}/my-day`);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Start focus' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('24:58');
    mounted.unmount();
    renderAt(<App />, `${HOME}/my-day`);
    expect(await screen.findByRole('timer')).toHaveTextContent('24:58');
    await user.click(screen.getByRole('button', { name: 'Pause focus' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('24:58');
    await user.click(screen.getByRole('button', { name: 'Reset timer' }));
    expect(screen.getByRole('timer')).toHaveTextContent('25:00');
    const notice = screen.getByText('Reset focus session').closest<HTMLElement>('[role="status"]');
    if (notice === null) throw new Error('Undo notice missing');
    await user.click(within(notice).getByRole('button', { name: /^Undo/ }));
    expect(screen.getByRole('timer')).toHaveTextContent('24:58');
  } finally {
    vi.useRealTimers();
  }
});

it('shows bookmarks and recent items only from the current workspace', async () => {
  stubCoreApi({
    items: [READ, WALK],
    uiSettings: { 'myDay.widgets': ['bookmarks', 'recent'] },
    bookmarks: [
      {
        itemId: READ.id,
        title: 'Saved Read',
        type: 'note',
        workspaceId: STUB_WORKSPACE.id,
        keptAt: '2026-11-29T00:00:00Z',
      },
      {
        itemId: WALK.id,
        title: 'Other workspace bookmark',
        type: 'note',
        workspaceId: 'c3333333-3333-4333-8333-333333333333',
        keptAt: '2026-11-29T00:00:00Z',
      },
    ],
  });
  const mounted = renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByRole('button', { name: 'Saved Read' })).toBeVisible();
  mounted.unmount();
  recordRecentItem(STUB_WORKSPACE.id, WALK.id, 'Recent Walk');
  recordRecentItem('c3333333-3333-4333-8333-333333333333', READ.id, 'Other workspace recent');
  renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByRole('button', { name: 'Saved Read' })).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Recent Walk' })).toBeVisible();
  expect(screen.queryByText('Other workspace bookmark')).not.toBeInTheDocument();
  expect(screen.queryByText('Other workspace recent')).not.toBeInTheDocument();
});

it('keeps a refused quick capture editable for retry', async () => {
  stubCoreApi({
    uiSettings: { 'myDay.widgets': ['capture'] },
    createRefusal: 'Notes are unavailable.',
  });
  renderAt(<App />, `${HOME}/my-day`);
  const user = userEvent.setup();
  const input = await screen.findByRole('textbox', { name: 'Quick note' });
  await user.type(input, 'Keep this thought');
  await user.click(screen.getByRole('button', { name: 'Save note' }));
  expect(await screen.findByText('Notes are unavailable.')).toBeVisible();
  expect(input).toHaveValue('Keep this thought');
  expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled();
});

it('loads only the requested upcoming section for the reader’s local day', async () => {
  stubCoreApi({ uiSettings: { 'myDay.widgets': ['upcoming'] } });
  const fallback = globalThis.fetch;
  const requests: URL[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname.endsWith('/my-day')) {
      requests.push(url);
      return Promise.resolve(dayList(url, 'upcoming', []));
    }
    return fallback(input, init);
  });
  renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByText('No tasks due in the next seven days.')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get('widgets')).toBe('upcoming');
  expect(requests[0]?.searchParams.get('date')).toBe(dateText(new Date()));
});

it('drags widgets into order, undoes the move and reloads the saved order', async () => {
  stubCoreApi({ uiSettings: { 'myDay.widgets': ['capture', 'focus', 'daily-note'] } });
  const mounted = renderAt(<App />, `${HOME}/my-day`);
  const handle = await screen.findByRole('button', { name: 'Drag Quick capture widget' });
  const dataTransfer = { setData: vi.fn(), effectAllowed: 'none', dropEffect: 'none' };
  fireEvent.dragStart(handle, { dataTransfer });
  const target = screen.getByRole('region', { name: "Today's note" });
  fireEvent.dragOver(target, { dataTransfer, clientY: 100 });
  fireEvent.drop(target, { dataTransfer });
  expect(await screen.findByText('Moved Quick capture widget')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Move Quick capture down' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: /^Undo/ }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Move Quick capture up' })).toBeDisabled(),
  );
  mounted.unmount();
  renderAt(<App />, `${HOME}/my-day`);
  expect(await screen.findByRole('button', { name: 'Move Quick capture up' })).toBeDisabled();
});

it('saves resized widgets, undoes one size without changing another and reloads the result', async () => {
  stubCoreApi({ uiSettings: { 'myDay.widgets': ['capture', 'focus'] } });
  const mounted = renderAt(<App />, `${HOME}/my-day`);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Resize Quick capture widget' }));
  await user.click(screen.getByRole('menuitem', { name: 'Full width' }));
  expect(await screen.findByText('Resized Quick capture widget')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Quick capture' })).toHaveClass('xl:col-span-2');
  await user.click(screen.getByRole('button', { name: 'Resize Focus timer widget' }));
  await user.click(screen.getByRole('menuitem', { name: 'Full width' }));
  expect(await screen.findByText('Resized Focus timer widget')).toBeVisible();
  await user.click(screen.getByRole('button', { name: /^Undo/ }));
  await waitFor(() =>
    expect(screen.getByRole('region', { name: 'Focus timer' })).not.toHaveClass('xl:col-span-2'),
  );
  expect(screen.getByRole('region', { name: 'Quick capture' })).toHaveClass('xl:col-span-2');
  const handle = screen.getByRole('button', { name: 'Drag to resize Quick capture' });
  handle.focus();
  await user.keyboard('{ArrowDown}');
  await waitFor(() => {
    expect(screen.getByRole('region', { name: 'Quick capture' }).style.height).not.toBe('');
  });
  mounted.unmount();
  renderAt(<App />, `${HOME}/my-day`);
  const reloaded = await screen.findByRole('region', { name: 'Quick capture' });
  expect(reloaded).toHaveClass('xl:col-span-2');
  expect(reloaded.style.height).not.toBe('');
});
