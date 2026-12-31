import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPetDrafts, usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
import { dateText } from '@nix/web-views/habit-tracker/habit-days';
import { DayFreeTime, DayNextMeeting, DayWeek } from '../../productivity/day-calendar-widgets';
import { DayAssigned, DayDueWeek, DayOverdue } from '../../productivity/day-task-lists';
import {
  DayComments,
  DayMessages,
  DayNotifications,
  DayReminders,
} from '../../productivity/day-inbox-widgets';
import {
  DayAskPet,
  DayPetActivity,
  DayPetApprovals,
  DayPetSpend,
} from '../../productivity/day-pet-widgets';
import {
  DayCountdown,
  DayHabitStreaks,
  DayRecentFiles,
  DaySavedView,
} from '../../productivity/day-more-widgets';
import { DayReadsContext, useWorkspaceDay } from '../../productivity/day-reads';
import { clockOf } from '../../productivity/day-widget-parts';

const W = '00000000-0000-4000-8000-000000000001';
const ITEM = 'a1111111-1111-4111-8111-111111111111';
const PET = '44444444-4444-4444-8444-444444444444';

const answers = vi.hoisted((): { byOperation: Record<string, unknown> } => ({ byOperation: {} }));
const hidden = vi.hoisted(() => new Set<string>());
const open = vi.hoisted(() => ({ openPreview: vi.fn() }));
const petSettings = vi.hoisted(() => ({ enabled: true }));
const client = vi.hoisted(() => {
  const answer = (endpoint: { operation: string }): Promise<unknown> => {
    const value = answers.byOperation[endpoint.operation];
    if (value instanceof Error) return Promise.reject(value);
    return Promise.resolve(value);
  };
  return { query: vi.fn(answer), execute: vi.fn(answer) };
});
vi.mock('@nix/web-platform/api/api-client-provider', () => ({ useApiClient: () => client }));
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({ workspaceId: W }),
}));
vi.mock('../../tabs/use-open-item', () => ({ useOpenItem: () => open }));
vi.mock('@nix/web-collections/items/use-hidden-items', () => ({
  useHiddenItems: () => ({ hiddenSet: hidden }),
}));
vi.mock('@nix/web-platform/api/use-pet-settings', () => ({
  usePetSettings: () => ({
    loading: false,
    saved: { settings: { enabled: petSettings.enabled, activePetId: PET } },
  }),
}));

function row(title: string, properties: Record<string, unknown> = {}, id = ITEM) {
  return {
    id,
    workspaceId: W,
    containerId: null,
    containerTitle: 'Home',
    title,
    type: 'note',
    properties,
    group: null,
  };
}
const query = (...rows: ReturnType<typeof row>[]) => ({
  workspaceId: W,
  today: null,
  results: rows,
  limit: 50,
  truncated: false,
  groupBy: null,
  groups: [],
});
const notice = (kind: string, title: string, readAt: string | null = null) => ({
  id: `${kind}-${title}`,
  kind,
  title,
  body: `${title} body`,
  itemId: ITEM,
  workspaceId: W,
  createdAt: '2026-11-30T09:00:00Z',
  readAt,
});
const page = (...items: ReturnType<typeof notice>[]) => ({
  items,
  nextCursor: null,
  unread: items.length,
  revision: 1,
});
const run = (status: string) => ({
  enabled: true,
  abilities: [],
  runs: [
    {
      id: 'run-1',
      itemId: ITEM,
      brief: 'Tidy the inbox',
      status,
      updatedAt: '2026-11-30T09:00:00Z',
    },
  ],
});
const soon = `${new Date(Date.now() + 3_600_000).toISOString().slice(0, 19)}+00:00[UTC]`;
const slot = {
  start: '2026-11-30T10:00:00+00:00[UTC]',
  end: '2026-11-30T11:00:00+00:00[UTC]',
};
const config = { 'saved-view': { itemId: ITEM } };
const daysAhead = (count: number) => {
  const day = new Date();
  day.setDate(day.getDate() + count);
  return dateText(day);
};

interface Case {
  readonly name: string;
  readonly widget: () => ReactNode;
  /** The error title, which is the widget's data label. */
  readonly label: string;
  readonly rows: Record<string, unknown>;
  readonly shows: string;
  readonly empty: Record<string, unknown>;
  readonly emptyText: string;
  /** Clicking this button must open the item. */
  readonly opens?: string;
}
const noop = () => Promise.resolve(true);

const cases: Case[] = [
  {
    name: 'Next meeting',
    widget: DayNextMeeting,
    label: 'Next meeting',
    rows: {
      'navigation.myDay': {
        unavailable: [],
        schedule: {
          entries: [{ itemId: ITEM, title: 'Standup', kind: 'timestamp', value: soon }],
        },
      },
      'items.get': { properties: { meeting_url: 'https://meet.example/standup' } },
    },
    shows: 'Standup',
    empty: { 'navigation.myDay': { unavailable: [], schedule: { entries: [] } } },
    emptyText: 'No more meetings today.',
    opens: 'Standup',
  },
  {
    name: 'Free time today',
    widget: DayFreeTime,
    label: 'Free time today',
    rows: { 'workspaceCalendar.freeSlots': { slots: [slot], entriesTruncated: false } },
    shows: `${clockOf(slot.start)} to ${clockOf(slot.end)}`,
    empty: { 'workspaceCalendar.freeSlots': { slots: [], entriesTruncated: false } },
    emptyText: 'No free time left in your working day.',
  },
  {
    name: 'Week at a glance',
    widget: DayWeek,
    label: 'Week at a glance',
    rows: {
      'workspaceCalendar.get': {
        entries: [{ itemId: ITEM, title: 'Dentist', kind: 'date', value: dateText(new Date()) }],
      },
      'workspaceQuery.run': query(),
    },
    shows: 'Dentist',
    empty: { 'workspaceCalendar.get': { entries: [] }, 'workspaceQuery.run': query() },
    emptyText: 'Nothing planned this week.',
  },
  {
    name: 'Overdue tasks',
    widget: DayOverdue,
    label: 'Overdue tasks',
    rows: { 'workspaceQuery.run': query(row('Pay rent', { due_date: '2026-11-01' })) },
    shows: 'Pay rent',
    empty: { 'workspaceQuery.run': query() },
    emptyText: 'Nothing is overdue.',
    opens: 'Pay rent',
  },
  {
    name: 'Assigned to me',
    widget: DayAssigned,
    label: 'Assigned tasks',
    rows: { 'workspaceQuery.run': query(row('Review the draft')) },
    shows: 'Review the draft',
    empty: { 'workspaceQuery.run': query() },
    emptyText: 'Nothing is assigned to you.',
    opens: 'Review the draft',
  },
  {
    name: 'Due this week',
    widget: DayDueWeek,
    label: 'Due this week',
    rows: { 'workspaceQuery.run': query(row('Send invoice')) },
    shows: 'Send invoice',
    empty: { 'workspaceQuery.run': query() },
    emptyText: 'Nothing else is due this week.',
    opens: 'Send invoice',
  },
  {
    name: 'Reminders',
    widget: DayReminders,
    label: 'Reminders',
    rows: { 'notifications.list': page(notice('reminder', 'Call the bank')) },
    shows: 'Call the bank',
    empty: { 'notifications.list': page(notice('comment', 'Someone commented')) },
    emptyText: 'No reminders are waiting.',
    opens: 'Call the bank',
  },
  {
    name: 'Habit streaks',
    widget: DayHabitStreaks,
    label: 'Habit streaks',
    rows: {
      'navigation.myDay': { unavailable: [], habits: query(row('Read')) },
      'navigation.habitTrackers': {
        entries: [
          {
            habitId: ITEM,
            tracker: { progress: { currentStreak: 4, bestStreak: 9 } },
            error: null,
          },
        ],
      },
    },
    shows: '4 days in a row · best 9',
    empty: { 'navigation.myDay': { unavailable: [], habits: query() } },
    emptyText: 'No habits yet.',
    opens: 'Read',
  },
  {
    name: 'Unread messages',
    widget: DayMessages,
    label: 'Unread messages',
    rows: { 'notifications.list': page(notice('message', 'Jo wrote to you')) },
    shows: 'Jo wrote to you',
    empty: { 'notifications.list': page() },
    emptyText: 'No unread messages.',
    opens: 'Jo wrote to you',
  },
  {
    name: 'Comments waiting for my reply',
    widget: DayComments,
    label: 'Comments waiting for my reply',
    rows: { 'notifications.list': page(notice('comment', 'Sam asked a question')) },
    shows: 'Sam asked a question',
    empty: { 'notifications.list': page(notice('message', 'A message')) },
    emptyText: 'No comments are waiting for you.',
    opens: 'Sam asked a question',
  },
  {
    name: 'Notifications',
    widget: DayNotifications,
    label: 'Notifications',
    rows: { 'notifications.list': page(notice('system', 'Backup done')) },
    shows: 'Backup done',
    empty: { 'notifications.list': page() },
    emptyText: 'You are all caught up.',
    opens: 'Backup done',
  },
  {
    name: 'Companion approvals waiting',
    widget: DayPetApprovals,
    label: 'Companion approvals',
    rows: {
      'petRuns.listWorkspace': run('waiting_for_approval'),
      'petPlans.list': { runs: [] },
    },
    shows: 'Tidy the inbox',
    empty: { 'petRuns.listWorkspace': run('completed'), 'petPlans.list': { runs: [] } },
    emptyText: 'No companion changes are waiting for you.',
    opens: 'Tidy the inbox',
  },
  {
    name: 'Recent companion activity',
    widget: DayPetActivity,
    label: 'Companion activity',
    rows: { 'petRuns.listWorkspace': run('completed'), 'petPlans.list': { runs: [] } },
    shows: 'Tidy the inbox',
    empty: { 'petRuns.listWorkspace': { runs: [] }, 'petPlans.list': { runs: [] } },
    emptyText: 'Your companion has not done anything yet.',
    opens: 'Tidy the inbox',
  },
  {
    name: 'Companion spend this month',
    widget: DayPetSpend,
    label: 'Companion spend',
    rows: {
      'pets.usage': {
        budget: { spentUsd: 1.5, limitUsd: 10, remainingUsd: 8.5 },
        total: { turns: 3 },
      },
    },
    shows: 'of $10.00 this month, $8.50 left',
    empty: {
      'pets.usage': {
        budget: { spentUsd: 0, limitUsd: null, remainingUsd: null },
        total: { turns: 0 },
      },
    },
    emptyText: '0 turns this month, no monthly limit',
  },
  {
    name: 'Recent files',
    widget: DayRecentFiles,
    label: 'Recent files',
    rows: {
      'attachments.list': {
        items: [{ itemId: ITEM, title: 'Plan.pdf', mediaType: 'application/pdf' }],
        nextCursor: null,
      },
    },
    shows: 'application/pdf',
    empty: { 'attachments.list': { items: [], nextCursor: null } },
    emptyText: 'No files in this workspace yet.',
    opens: 'Plan.pdf',
  },
  {
    name: 'Item shortcut',
    widget: () => <DaySavedView config={config} saveConfig={noop} />,
    label: 'Item shortcut',
    rows: { 'items.get': { id: ITEM, workspaceId: W, title: 'Weekly review' } },
    shows: 'Weekly review',
    empty: {},
    emptyText: '',
    opens: 'Weekly review',
  },
];

function mount(Widget: () => ReactNode) {
  function Page(): ReactNode {
    const { reads } = useWorkspaceDay(W);
    return (
      <DayReadsContext value={reads}>
        <Widget />
      </DayReadsContext>
    );
  }
  return render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  answers.byOperation = {};
  hidden.clear();
  client.query.mockClear();
  open.openPreview.mockClear();
  clearPetDrafts();
  petSettings.enabled = true;
});

describe.each(cases)('$name widget', (entry) => {
  it('shows its rows and opens the item a row names', async () => {
    answers.byOperation = entry.rows;
    mount(entry.widget);
    expect((await screen.findAllByText(entry.shows, { exact: false }))[0]).toBeVisible();
    if (entry.opens !== undefined) {
      await userEvent.setup().click(screen.getByRole('button', { name: entry.opens }));
      expect(open.openPreview).toHaveBeenCalledWith(ITEM);
    }
  });

  it('says so when there is nothing to show', async () => {
    if (entry.emptyText === '') return;
    answers.byOperation = entry.empty;
    mount(entry.widget);
    expect(await screen.findByText(entry.emptyText)).toBeVisible();
  });

  it('reports a failed load and retries', async () => {
    answers.byOperation = {
      'navigation.myDay': new Error('Core is down.'),
      'workspaceCalendar.get': new Error('Core is down.'),
      'workspaceCalendar.freeSlots': new Error('Core is down.'),
      'workspaceQuery.run': new Error('Core is down.'),
      'notifications.list': new Error('Core is down.'),
      'petRuns.listWorkspace': new Error('Core is down.'),
      'pets.usage': new Error('Core is down.'),
      'attachments.list': new Error('Core is down.'),
      'items.get': new Error('Core is down.'),
    };
    mount(entry.widget);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(`${entry.label} could not be loaded`)).toBeVisible();
    const calls = client.query.mock.calls.length + client.execute.mock.calls.length;
    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(client.query.mock.calls.length + client.execute.mock.calls.length).toBeGreaterThan(
        calls,
      );
    });
  });
});

describe('Next meeting link', () => {
  it('skips a hidden earlier meeting before fetching the next visible event', async () => {
    hidden.add(ITEM);
    const later = `${new Date(Date.now() + 7_200_000).toISOString().slice(0, 19)}+00:00[UTC]`;
    const visibleId = 'b2222222-2222-4222-8222-222222222222';
    answers.byOperation = {
      'navigation.myDay': {
        unavailable: [],
        schedule: {
          entries: [
            { itemId: ITEM, title: 'Private appointment', kind: 'timestamp', value: soon },
            { itemId: visibleId, title: 'Design review', kind: 'timestamp', value: later },
          ],
        },
      },
      'items.get': { properties: { meeting_url: 'https://meet.example/design' } },
    };
    mount(DayNextMeeting);
    expect(await screen.findByText('Design review')).toBeVisible();
    expect(screen.queryByText('Private appointment')).toBeNull();
    expect(screen.getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
      'href',
      'https://meet.example/design',
    );
    expect(
      client.query.mock.calls.filter(([q]) => q.operation === 'items.get').map(([q]) => q),
    ).toEqual([expect.objectContaining({ path: `/api/v1/items/${visibleId}` })]);
  });

  it('offers the meeting address when the event has one', async () => {
    answers.byOperation = cases[0]?.rows ?? {};
    mount(DayNextMeeting);
    const join = await screen.findByRole('link', { name: 'Join meeting' });
    expect(join).toHaveAttribute('href', 'https://meet.example/standup');
  });
});

describe('Item shortcut', () => {
  it('offers only workspace matches and saves the selected item id', async () => {
    answers.byOperation = {
      'search.run': {
        results: [
          { id: ITEM, title: 'Planning', workspaceId: W },
          { id: PET, title: 'Other planning', workspaceId: 'elsewhere' },
        ],
        truncated: false,
      },
    };
    const user = userEvent.setup();
    const saved = vi.fn();
    mount(() => (
      <DaySavedView
        config={{}}
        saveConfig={(change) => {
          saved(change({}));
          return Promise.resolve(true);
        }}
      />
    ));
    await user.type(screen.getByRole('searchbox', { name: 'Find an item' }), 'plan');
    const choice = await screen.findByRole('option', { name: 'Planning' });
    expect(screen.queryByRole('option', { name: 'Other planning' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item to open' }), choice);
    expect(saved).toHaveBeenCalledWith({ 'saved-view': { itemId: ITEM } });
  });

  it('does not render a title for a shortcut to an item that moved outside the workspace', async () => {
    answers.byOperation = {
      'items.get': { id: ITEM, workspaceId: 'elsewhere', title: 'Private plan' },
    };
    mount(() => <DaySavedView config={config} saveConfig={noop} />);
    expect(await screen.findByText('This shortcut is outside this workspace.')).toBeVisible();
    expect(screen.queryByText('Private plan')).not.toBeInTheDocument();
  });

  it('lets a person search for an item with no previous visits', async () => {
    mount(() => <DaySavedView config={{}} saveConfig={noop} />);
    expect(await screen.findByRole('searchbox', { name: 'Find an item' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Item to open' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Choose an item' })).toBeInTheDocument();
  });
});

describe('Countdown to a date', () => {
  it('counts the days to the saved date', () => {
    mount(() => (
      <DayCountdown
        config={{ countdown: { title: 'Launch', date: daysAhead(5) } }}
        saveConfig={noop}
      />
    ));
    expect(screen.getByText('5 days')).toBeVisible();
    expect(screen.getByText(/until Launch/)).toBeVisible();
  });

  it('asks for a title and a date, then saves them', async () => {
    const saveConfig = vi.fn<(change: (value: object) => object) => Promise<boolean>>(() =>
      Promise.resolve(true),
    );
    mount(() => <DayCountdown config={{}} saveConfig={saveConfig} />);
    const user = userEvent.setup();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(screen.getByLabelText('What are you counting down to?'), 'Launch');
    await user.type(screen.getByLabelText('Date'), '2027-01-31');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(saveConfig).toHaveBeenCalledOnce();
    const change = saveConfig.mock.calls[0]?.[0];
    expect(change?.({})).toEqual({ countdown: { title: 'Launch', date: '2027-01-31' } });
  });
});

function Probe(): ReactNode {
  const location = useLocation();
  const [draft] = usePetDraft(W, PET);
  return (
    <p>
      {location.pathname} draft:{draft}
    </p>
  );
}

describe('Ask my companion widget', () => {
  it('opens the companion chat with the typed line as its draft', async () => {
    render(
      <MemoryRouter>
        <DayAskPet />
        <Probe />
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
    await user.type(screen.getByLabelText('Ask your companion'), 'Plan my morning');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(`/w/${W}/pet draft:Plan my morning`)).toBeVisible();
  });

  it('says when the companion is off', () => {
    petSettings.enabled = false;
    mount(DayAskPet);
    expect(
      screen.getByText('Turn your companion on in Settings to ask it things here.'),
    ).toBeVisible();
  });
});
