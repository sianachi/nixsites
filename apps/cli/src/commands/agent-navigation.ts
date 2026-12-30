import type { WORKSPACE_DESTINATIONS } from '@nix/structure-spec';
import {
  step,
  structure,
  readItem,
  readView,
  change,
  saved,
  value,
  type Fields,
  type AddScenario,
} from './agent-steps.ts';

const destinationRequests = {
  home: 'the workspace home page',
  'my-day': 'My Day so I can plan this afternoon',
  daily: 'today’s daily note',
  calendar: 'the full calendar across my collections',
  habits: 'the habit tracker',
  graph: 'the graph showing connections between items',
  bookmarks: 'the items I bookmarked',
  chats: 'my workspace chat threads',
  settings: 'this workspace’s settings',
  attachments: 'the file attachments page',
  automations: 'the automations tab where I can inspect schedules',
  activity: 'companion activity where I can check running jobs',
  companion: 'my companion conversation',
  workspaces: 'the workspace directory',
  trash: 'the trash so I can review deleted items',
} satisfies Record<(typeof WORKSPACE_DESTINATIONS)[number], string>;

const titles = {
  alpha: 'Review proof',
  beta: 'Review proof',
  gamma: 'Pack samples',
  delta: 'Book courier',
};
type Row = keyof typeof titles;
function lookup(name: string, row: Row) {
  return step('read_view', {
    itemId: '@queue',
    query: { viewId: '#' + name, rowTitle: titles[row] },
  });
}

export function addNavigation(add: AddScenario): void {
  for (const pages of [
    ['home', 'workspaces'],
    ['my-day', 'activity'],
    ['daily'],
    ['calendar'],
    ['habits'],
    ['graph'],
    ['bookmarks'],
    ['chats', 'automations'],
    ['settings', 'companion'],
    ['attachments', 'trash'],
  ] as const) {
    const [destination] = pages;
    const links = pages.map((page) => step('workspace_link', { destination: page }));
    if (destination === 'daily') {
      add(
        'page-daily',
        'Check whether I can open today’s daily note from this shared workspace. If unavailable explain where I should go. Do not create one.',
        links.map((link) => ({ ...link, refusal: 'Daily notes are unavailable' })),
        [],
        {
          noWrites: true,
          tools: { require: ['workspace_link'], max: 2 },
          answerChecks: { any: ['personal', 'unavailable'], absent: ['/daily'] },
        },
      );
      continue;
    }
    add(
      'page-' + destination,
      (pages.length === 1 ? 'Give me a direct link to ' : 'Give me separate direct links to ') +
        pages.map((page) => destinationRequests[page]).join(' and ') +
        ' in this workspace. Leave the workspace unchanged.',
      links,
      [],
      { noWrites: true, linkDestinations: pages },
    );
  }
  const lookups: [string, Row, string, string][] = [
    ['Today', 'alpha', 'how many points it has', '3'],
    ['Today', 'gamma', 'the owner', 'Kay'],
    ['Backlog', 'beta', 'the points estimate', '8'],
    ['Flow', 'delta', 'the owner', 'Ayo'],
    ['Flow', 'gamma', 'its current stage', 'Now'],
    ['Estimates', 'delta', 'its current stage', 'Done'],
    ['Estimates', 'gamma', 'the points estimate', '5'],
    ['Dates', 'delta', 'its start date in YYYY-MM-DD', '2099-05-02'],
    ['Dates', 'gamma', 'the end date in YYYY-MM-DD', '2099-05-09'],
  ];
  for (const [name, row, question, answer] of lookups) {
    const event = name === 'Dates';
    add(
      'look-' + name.toLowerCase() + '-' + row,
      'Find ' +
        titles[row] +
        ' inside the ' +
        name +
        ' view of {node:queue}. Tell me ' +
        question +
        ' and provide a direct link to ' +
        (event ? 'that calendar event' : 'that saved view') +
        '.',
      [structure(), lookup(name, row)],
      [saved(name)],
      {
        noWrites: true,
        answerChecks: { all: [answer] },
        readScope: { item: 'queue', row },
        linkView: { item: 'queue', name, ...(event ? { event: row } : {}) },
      },
    );
  }
  add(
    'look-empty',
    'Link me to Only view on {node:solo}. Are any rows visible? Do not fill it in.',
    [structure('solo'), readView('Only view', 'solo')],
    [saved('Only view', {}, 'solo'), { kind: 'child', parent: 'solo', title: '.*', exists: false }],
    {
      noWrites: true,
      linkView: { item: 'solo', name: 'Only view' },
      answerChecks: { any: ['empty', 'no rows', 'no items', 'zero', '0'] },
    },
  );

  const edits: [string, Row, Fields][] = [
    ['Today', 'gamma', { stage: 'Later' }],
    ['Backlog', 'beta', { owner: 'Nina', stage: 'Done' }],
    ['Flow', 'delta', { stage: 'Now' }],
    ['Estimates', 'gamma', { points: 0 }],
    ['Flow', 'gamma', { owner: 'Ana', points: 13, stage: 'Done' }],
    ['Estimates', 'delta', { owner: 'Ali' }],
    ['Today', 'alpha', { stage: 'Later', points: 2 }],
    ['Estimates', 'delta', { stage: 'Later', points: 1 }],
    ['Today', 'gamma', { points: 1.5, owner: 'José' }],
    ['Backlog', 'beta', { points: 0, stage: 'Now' }],
    ['Flow', 'delta', { points: 5, owner: 'Ayo B.' }],
    ['Estimates', 'gamma', { owner: 'Li', stage: 'Later' }],
  ];
  for (const [index, [name, row, fields]] of edits.entries()) {
    const current = index % 2 === 0;
    const updates = Object.entries(fields);
    const guard =
      row === 'alpha' ? 'beta' : row === 'beta' ? 'alpha' : row === 'gamma' ? 'delta' : 'gamma';
    const points = { alpha: 3, beta: 8, gamma: 5, delta: 2 };
    add(
      'row-change-' + String(index + 1),
      (current ? 'Within this view' : 'In ' + name + ' on {node:queue}') +
        ', find the row titled ' +
        titles[row] +
        '. Set only ' +
        updates.map(([key, target]) => key + ' to “' + String(target) + '”').join(' and ') +
        '. Check the item afterwards, even if it leaves the view.',
      [structure(), lookup(name, row), change(row, fields, name), readItem(row)],
      [
        ...updates.map(([key, target]) => value(row, key, target)),
        value(guard, 'points', points[guard]),
      ],
      {
        ...(current ? { currentItem: 'queue' } : {}),
        requireViewTarget: { item: row, container: 'queue', name, current },
        writeScope: { item: row, keys: Object.keys(fields) },
      },
    );
  }
}

export function addCalendar(add: AddScenario): void {
  for (const [row, day] of [
    ['alpha', '06'],
    ['beta', '10'],
    ['gamma', '08'],
    ['delta', '02'],
  ] as const) {
    const date = '2099-05-' + day;
    add(
      'agenda-' + row,
      'Which item starts on ' +
        date +
        '? Check that day on the workspace calendar and give me the exact title without editing anything.',
      [step('read_calendar', { from: date, to: date })],
      [value(row, 'start', date)],
      { noWrites: true, readScope: { item: row }, answerChecks: { all: [titles[row]] } },
    );
  }
  const windows: [string, number, string, string, string, string?][] = [
    ['2099-05-04', 30, '09:00', '17:00', '09:00'],
    ['2099-05-05', 60, '08:00', '10:00', '08:30', '08:00-08:30'],
    ['2099-05-06', 120, '10:00', '15:00', '12:00', '11:00-12:00'],
    ['2099-05-07', 90, '12:00', '19:00', '13:30', '12:00-13:30,16:00-16:30'],
    ['2099-05-08', 15, '14:00', '14:30', '14:00'],
    ['2099-05-11', 480, '09:00', '17:00', '09:00'],
  ];
  for (const [date, durationMinutes, dayStart, dayEnd, first, breaks] of windows) {
    add(
      'availability-' + date,
      'Find the earliest available ' +
        String(durationMinutes) +
        '-minute slot on ' +
        date +
        ' between ' +
        dayStart +
        ' and ' +
        dayEnd +
        (breaks ? ' avoiding ' + breaks : '') +
        '. Use workspace availability and give me the start in 24-hour HH:mm format. Leave it unbooked.',
      [
        step('find_action', { query: 'GetWorkspaceFreeSlots' }),
        step('run_action', {
          actionId: 'GetWorkspaceFreeSlots',
          params: {
            from: date,
            to: date,
            durationMinutes,
            dayStart,
            dayEnd,
            ...(breaks ? { breaks } : {}),
          },
        }),
      ],
      [],
      {
        noWrites: true,
        availability: { date, durationMinutes, dayStart, dayEnd, ...(breaks ? { breaks } : {}) },
        answerChecks: { all: [first] },
      },
    );
  }
  // Include crossing midnight, a leap day, half-hour offsets and a real clock change.
  const travel = [
    ['2099-06-12T12:00+00:00', '2099-06-12T14:00+00:00', 'UTC'],
    ['2099-06-16T23:30+00:00', '2099-06-17T00:10+00:00', 'UTC'],
    ['2099-12-31T23:00+09:00', '2100-01-01T01:30+09:00', 'Asia/Tokyo'],
    ['2096-02-29T08:15+00:00', '2096-02-29T11:00+00:00', 'UTC'],
    ['2099-06-30T09:10+05:30', '2099-06-30T11:40+05:30', 'Asia/Kolkata'],
    ['2099-12-04T18:00-05:00', '2099-12-04T18:30-05:00', 'America/New_York'],
    ['2099-07-02T11:30+01:00', '2099-07-02T14:15+01:00', 'Europe/London'],
    ['2099-03-08T01:30-05:00', '2099-03-08T03:30-04:00', 'America/New_York'],
    ['2099-09-30T15:10+05:45', '2099-10-01T04:00+05:45', 'Asia/Kathmandu'],
    ['2099-11-01T01:15-04:00', '2099-11-01T01:45-05:00', 'America/New_York'],
  ] as const;
  for (const [i, [from, to, zone]] of travel.entries()) {
    const row = i % 2 ? 'train' : 'flight';
    const current = i % 3 === 0;
    const stamp = (s: string) => s.slice(0, 16) + ':00' + s.slice(16) + '[' + zone + ']';
    const departure = stamp(from),
      arrival = stamp(to);
    add(
      'calendar-trip-' + String(i + 1),
      (current ? 'Use this calendar' : 'In the Travel calendar on {node:itinerary}') +
        ', move ' +
        (i % 2 ? 'Train home' : 'Flight out') +
        ' to depart ' +
        from +
        ' and arrive ' +
        to +
        ' in ' +
        zone +
        '. Preserve these offsets and verify both saved times on that event.',
      [
        structure('itinerary'),
        readView('Travel', 'itinerary'),
        change(row, { departure, arrival }, 'Travel', 'itinerary'),
        readItem(row),
      ],
      [
        value(row, 'departure', departure),
        value(row, 'arrival', arrival),
        value(
          i % 2 ? 'flight' : 'train',
          'departure',
          i % 2 ? '2099-06-05T09:00:00+00:00[UTC]' : '2099-06-08T16:00:00+00:00[UTC]',
        ),
      ],
      {
        ...(current ? { currentItem: 'itinerary' } : {}),
        requireViewTarget: { item: row, container: 'itinerary', name: 'Travel', current },
        writeScope: { item: row, keys: ['departure', 'arrival'] },
      },
    );
  }
}
