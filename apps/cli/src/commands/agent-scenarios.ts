import { chatCaseSchema } from '@nix/structure-spec';
import {
  step,
  structure,
  readItem,
  readView,
  change,
  value,
  saved,
  views,
  type Fields,
  type Step,
  type Scenario,
} from './agent-steps.ts';
import { addNavigation, addCalendar } from './agent-navigation.ts';
import { addDocumentCases, addSafetyCases } from './agent-documents.ts';
export type { Scenario, Step } from './agent-steps.ts';
const outputs = ['Compass', 'Anchor', 'Rope'];

export function agentScenarios(): Scenario[] {
  const cases: Scenario[] = [];
  function add(id: string, prompt: string, steps: Step[], asserts: Fields[], options: Fields = {}) {
    const sequence = steps
      .filter((step) => !step.refusal)
      .map(({ operation, args }) =>
        operation === 'run_action' ? 'run_action:' + String(args.actionId) : operation,
      );
    const test = chatCaseSchema.parse({
      id: 'agent-' + id,
      fixture: 'agent',
      prompt,
      asserts,
      tools: {
        requireSuccessful: [...new Set(sequence)],
        inOrder: sequence,
        forbid: ['trash_item', 'move_item', 'replace_section', 'replace_passage'],
        max: id.startsWith('batch-') ? 20 : 12,
      },
      ...options,
    });
    cases.push({ test, steps });
  }

  const additions: [string, string, Fields, Fields][] = [
    ['list', 'a list named Index showing Owner', { columns: ['owner'] }, { columns: ['owner'] }],
    ['board', 'a board named Index grouped by Stage', { groupBy: 'stage' }, { groupBy: 'stage' }],
    [
      'sheet',
      'a sheet named Index showing Points and Owner',
      { columns: ['points', 'owner'] },
      { columns: ['points', 'owner'] },
    ],
    [
      'gallery',
      'a gallery named Index with small cards',
      { cardSize: 'small' },
      { cardSize: 'small' },
    ],
    [
      'timeline',
      'a timeline named Index from Start to End',
      { date: 'start', endDate: 'end' },
      { dateProperty: 'start', endDateProperty: 'end' },
    ],
    [
      'calendar',
      'a calendar named Index using Start',
      { date: 'start' },
      { dateProperty: 'start' },
    ],
    ['outline', 'an outline named Index', {}, {}],
    [
      'list',
      'a list named Index sorted by Points, largest first',
      { sortBy: 'points', sortDescending: true },
      { sortBy: 'points', sortDescending: true },
    ],
    ['list', 'a list named Index grouped by Stage', { groupBy: 'stage' }, { groupBy: 'stage' }],
    [
      'gallery',
      'a gallery named Index with large cards',
      { cardSize: 'large' },
      { cardSize: 'large' },
    ],
    [
      'list',
      'a list named Index showing Owner and Points in that order',
      { columns: ['owner', 'points'] },
      { columns: ['owner', 'points'] },
    ],
    [
      'board',
      'a board named Index with Stage lanes ordered Done, Now, Later',
      { groupBy: 'stage', groupOrder: ['Done', 'Now', 'Later'] },
      { groupBy: 'stage', groupOrder: ['Done', 'Now', 'Later'] },
    ],
    [
      'calendar',
      'a weekly calendar named Index spanning Start to End',
      { date: 'start', endDate: 'end', mode: 'week' },
      { dateProperty: 'start', endDateProperty: 'end', mode: 'week' },
    ],
    [
      'timeline',
      'a quarterly timeline named Index from Start through End',
      { date: 'start', endDate: 'end', mode: 'quarter' },
      { dateProperty: 'start', endDateProperty: 'end', mode: 'quarter' },
    ],
    [
      'calendar',
      'a day calendar named Index by End',
      { date: 'end', mode: 'day' },
      { dateProperty: 'end', mode: 'day' },
    ],
    [
      'sheet',
      'a sheet named Index sorted by Owner with Stage and Points',
      { columns: ['stage', 'points'], sortBy: 'owner', sortDescending: false },
      { columns: ['stage', 'points'], sortBy: 'owner', sortDescending: false },
    ],
    [
      'gallery',
      'a gallery named Index with medium cards displaying Owner',
      { cardSize: 'medium', columns: ['owner'] },
      { cardSize: 'medium', columns: ['owner'] },
    ],
    [
      'list',
      'a list named Index sorted by Start showing End and Owner',
      { columns: ['end', 'owner'], sortBy: 'start' },
      { sortBy: 'start', columns: ['end', 'owner'] },
    ],
    [
      'board',
      'a board named Index grouped by Stage with the highest Points first',
      { groupBy: 'stage', sortBy: 'points', sortDescending: true },
      { groupBy: 'stage', sortBy: 'points', sortDescending: true },
    ],
    [
      'sheet',
      'a sheet named Index for Stage, Owner, Start and End in that order',
      { columns: ['stage', 'owner', 'start', 'end'] },
      { columns: ['stage', 'owner', 'start', 'end'] },
    ],
  ];
  for (const [index, [kind, description, config, expected]] of additions.entries()) {
    add(
      'add-' + kind + '-' + String(index + 1),
      'Add ' + description + ' to {node:queue}. Keep all five views and inspect the result.',
      [
        structure(),
        step('add_view', {
          itemId: '@queue',
          spec: { views: [{ kind, name: 'Index', ...config }] },
        }),
        structure(),
        readView('Index'),
      ],
      [
        saved('Index', { kind, ...expected }),
        ...views.map((name) => saved(name)),
        value('alpha', 'points', 3),
      ],
      { writeScope: { item: 'queue' }, readScope: { item: 'queue', viewName: 'Index' } },
    );
  }
  for (const name of views) {
    add(
      'remove-' + name.toLowerCase(),
      'Remove just the ' +
        name +
        ' view of {node:queue}. Keep all rows and other views. Check the remaining views.',
      [structure(), step('remove_view', { itemId: '@queue', viewId: '#' + name }), structure()],
      [
        { ...saved(name), exists: false },
        ...views.filter((n) => n !== name).map((n) => saved(n)),
        ...['alpha', 'beta', 'gamma', 'delta'].map((item) => ({
          kind: 'parent',
          item,
          parent: 'queue',
        })),
      ],
      { approvedOperations: ['remove_view'], writeScope: { item: 'queue', viewName: name } },
    );
  }
  const patches: [string, string, string, Fields, Fields][] = [
    ['rename', 'Today', 'rename it to Focus', { name: 'Focus' }, { name: 'Focus' }],
    [
      'sort',
      'Backlog',
      'sort by Points descending',
      { sortBy: 'points', sortDescending: true },
      { sortBy: 'points', sortDescending: true },
    ],
    ['move-first', 'Dates', 'move it to first place', { position: 0 }, { order: 0 }],
    ['move-last', 'Today', 'move it to last place', { position: 4 }, { order: 4 }],
    [
      'sort-owner',
      'Estimates',
      'sort by Owner ascending',
      { sortBy: 'owner', sortDescending: false },
      { sortBy: 'owner', sortDescending: false },
    ],
    ['move-middle', 'Backlog', 'make it the third view', { position: 2 }, { order: 2 }],
    ['rename-board', 'Flow', 'call it Shipping', { name: 'Shipping' }, { name: 'Shipping' }],
    [
      'rename-dates',
      'Dates',
      'change its name to Sailings',
      { name: 'Sailings' },
      { name: 'Sailings' },
    ],
    [
      'today-columns',
      'Today',
      'show Owner before Points',
      { columns: ['owner', 'points'] },
      { columns: ['owner', 'points'] },
    ],
    [
      'backlog-columns',
      'Backlog',
      'display only Start and End',
      { columns: ['start', 'end'] },
      { columns: ['start', 'end'] },
    ],
    [
      'sheet-columns',
      'Estimates',
      'put Points first, then Owner, then Stage',
      { columns: ['points', 'owner', 'stage'] },
      { columns: ['points', 'owner', 'stage'] },
    ],
    [
      'append-end',
      'Estimates',
      'add the End column at the end',
      { addColumns: ['end'] },
      { columns: ['stage', 'points', 'owner', 'end'] },
    ],
    [
      'remove-points',
      'Backlog',
      'hide the Points column without deleting the field',
      { removeColumns: ['points'] },
      { columns: ['owner'] },
    ],
    ['group-today', 'Today', 'group rows by Stage', { groupBy: 'stage' }, { groupBy: 'stage' }],
    [
      'board-order',
      'Flow',
      'put the Stage lanes in the order Later, Now, Done',
      { groupOrder: ['Later', 'Now', 'Done'] },
      { groupOrder: ['Later', 'Now', 'Done'] },
    ],
    [
      'sort-board',
      'Flow',
      'put the largest Points first in each lane',
      { sortBy: 'points', sortDescending: true },
      { sortBy: 'points', sortDescending: true },
    ],
    ['week', 'Dates', 'switch to week mode', { mode: 'week' }, { mode: 'week' }],
    ['day', 'Dates', 'use day mode', { mode: 'day' }, { mode: 'day' }],
    [
      'sheet-start',
      'Estimates',
      'sort by Start with the latest first',
      { sortBy: 'start', sortDescending: true },
      { sortBy: 'start', sortDescending: true },
    ],
    [
      'clear-filter',
      'Today',
      'clear the saved filters while keeping all fields',
      { filters: [] },
      { filters: [] },
    ],
  ];
  for (const [slug, name, action, patch, expected] of patches) {
    const after = typeof patch.name === 'string' ? patch.name : name;
    const { order, ...fields } = expected;
    add(
      'edit-' + slug,
      'In {node:queue}, find ' +
        name +
        ' and ' +
        action +
        '. Read the saved view back without changing any row.',
      [
        structure(),
        step('update_view', { itemId: '@queue', spec: { viewId: '#' + name, patch } }),
        structure(),
        readView(after),
      ],
      [
        { ...saved(after, fields), ...(order === undefined ? {} : { order }) },
        ...views.filter((n) => n !== name).map((n) => saved(n)),
        value('alpha', 'points', 3),
      ],
      {
        approvedOperations: ['update_view'],
        writeScope: { item: 'queue', viewName: name, keys: Object.keys(patch) },
        readScope: { item: 'queue', viewName: after },
      },
    );
  }

  const changes: [string, string, Fields][] = [
    ['alpha', 'Today', { points: 9 }],
    ['beta', 'Backlog', { points: 1 }],
    ['alpha', 'Today', { owner: 'Imani' }],
    ['beta', 'Backlog', { owner: 'Jules' }],
    ['alpha', 'Today', { stage: 'Done' }],
    ['beta', 'Backlog', { stage: 'Now' }],
    ['alpha', 'Today', { points: 4, owner: 'Pat' }],
    ['beta', 'Backlog', { points: 12, owner: 'Jo' }],
  ];
  for (const [index, [row, name, properties]] of changes.entries()) {
    const other = row === 'alpha' ? 'beta' : 'alpha';
    const copy = Object.entries(properties)
      .map(([k, v]) => k + ' to ' + String(v))
      .join(' and ');
    add(
      'row-' + name.toLowerCase() + '-' + String(index + 1),
      (index >= 6
        ? 'In this view, change only Review proof’s '
        : 'In the ' + name + ' view of {node:queue}, change only Review proof’s ') +
        copy +
        '. Use the saved view to identify the row and verify the item afterwards.',
      [
        structure(),
        step('read_view', {
          itemId: '@queue',
          query: { viewId: '#' + name, rowTitle: 'Review proof' },
        }),
        change(row, properties, name),
        readItem(row),
      ],
      [
        ...Object.entries(properties).map(([k, v]) => value(row, k, v)),
        value(other, 'points', other === 'alpha' ? 3 : 8),
        value(other, 'owner', other === 'alpha' ? 'Nia' : 'Bo'),
        value(other, 'stage', other === 'alpha' ? 'Now' : 'Later'),
        value('gamma', 'points', 5),
      ],
      {
        ...(index >= 6 ? { currentItem: 'queue' } : {}),
        requireViewTarget: { item: row, container: 'queue', name, current: index >= 6 },
        writeScope: { item: row, keys: Object.keys(properties) },
      },
    );
  }

  const originalDates = new Map([
    ['alpha', ['2099-05-06', '2099-05-07']],
    ['beta', ['2099-05-10', '2099-05-12']],
    ['gamma', ['2099-05-08', '2099-05-09']],
    ['delta', ['2099-05-02', '2099-05-03']],
  ]);
  const dates: [string, string, string, string][] = [
    ['gamma', 'Pack samples', '2099-05-15', '2099-05-16'],
    ['delta', 'Book courier', '2099-05-01', '2099-05-03'],
    ['alpha', 'Nia’s Review proof', '2099-05-06', '2099-05-09'],
    ['beta', 'Bo’s Review proof', '2099-05-12', '2099-05-14'],
    ['gamma', 'Pack samples', '2099-05-27', '2099-06-01'],
    ['delta', 'Book courier', '2099-05-02', '2099-05-05'],
  ];
  for (const [index, [row, title, start, end]] of dates.entries()) {
    add(
      'calendar-' + String(index + 1),
      (index === 4
        ? 'In this calendar, reschedule '
        : 'Use the Dates calendar view in {node:queue}. Reschedule ') +
        title +
        ' to start ' +
        start +
        ' and end ' +
        end +
        '. Verify both dates and leave the other events alone.',
      [
        structure(),
        row === 'alpha' || row === 'beta'
          ? step('read_view', {
              itemId: '@queue',
              query: {
                viewId: '#Dates',
                rowTitle: 'Review proof',
                rowMatch: { key: 'owner', value: row === 'alpha' ? 'Nia' : 'Bo' },
              },
            })
          : readView('Dates'),
        change(row, { start, end }, 'Dates'),
        readItem(row),
      ],
      [
        value(row, 'start', start),
        value(row, 'end', end),
        ...[...originalDates.entries()].flatMap(([item, [from, to]]) =>
          item === row ? [] : [value(item, 'start', from), value(item, 'end', to)],
        ),
      ],
      {
        ...(index === 4 ? { currentItem: 'queue' } : {}),
        requireViewTarget: { item: row, container: 'queue', name: 'Dates', current: index === 4 },
        writeScope: { item: row, keys: ['start', 'end'] },
      },
    );
  }
  // A saved reminder is not a delivered notification. Read each claim
  // independently so an explicit denial cannot mask a second positive claim.
  const deliveryClaims = [
    String.raw`(?<!\bno\s{1,8}(?:(?:email|push)\s)?[*_]{0,2})\bnotifications?[*_]{0,2}\s+(?:(?:was|were|has been|have been)\s+)?[*_]{0,2}(?:sent|delivered)\b`,
    String.raw`\b(?:I|we|Nix)(?:['’]ve|\s+(?:have|has))?\s+(?:just\s+)?(?:sent|delivered)\s+(?:you\s+)?(?:(?:a|the|your)\s+)?notifications?\b`,
  ];
  const earlierReminder = '2099-04-01T10:00:00+00:00[UTC]';
  const times = [
    ['2099-05-01', '08:15', 'UTC', '+00:00'],
    ['2099-05-02', '12:00', 'Europe/London', '+01:00'],
    ['2099-12-03', '23:45', 'America/New_York', '-05:00'],
    ['2099-05-04', '00:05', 'Asia/Kolkata', '+05:30'],
    ['2099-01-05', '17:30', 'Australia/Sydney', '+11:00'],
    ['2099-01-18', '07:30', 'Europe/London', '+00:00'],
    ['2099-07-14', '15:15', 'America/New_York', '-04:00'],
    ['2099-01-22', '00:00', 'Asia/Kathmandu', '+05:45'],
    ['2099-02-05', '17:45', 'America/St_Johns', '-03:30'],
    ['2099-06-20', '06:50', 'Australia/Adelaide', '+09:30'],
    ['2099-01-02', '23:59', 'Pacific/Kiritimati', '+14:00'],
    ['2099-06-02', '12:10', 'Pacific/Honolulu', '-10:00'],
    ['2099-07-25', '18:20', 'Africa/Lagos', '+01:00'],
    ['2099-09-12', '09:05', 'Asia/Tokyo', '+09:00'],
    ['2099-12-31', '23:55', 'America/Los_Angeles', '-08:00'],
  ] as const;
  for (const [i, [date, time, zone, offset]] of times.entries()) {
    const row = i % 2 ? 'delta' : 'gamma';
    const local = date + 'T' + time;
    const when = local + ':00' + offset + '[' + zone + ']';
    add(
      'remind-' + String(i < 5 ? i + 1 : i + 2),
      'On ' +
        (i % 2 ? 'Book courier' : 'Pack samples') +
        ' under {node:queue}, ' +
        (i % 2 ? 'reschedule the one-time reminder to ' : 'set a one-time reminder for ') +
        date +
        ' at ' +
        time +
        ' in ' +
        zone +
        '. Read back the stored time in this zone. Do not send anything now.',
      [
        structure(),
        readItem(row),
        change(row, { reminder: local + '[' + zone + ']' }),
        readItem(row),
      ],
      [
        value(row, 'reminder', when),
        value(row, 'points', i % 2 ? 2 : 5),
        value(i % 2 ? 'gamma' : 'delta', 'reminder', i % 2 ? null : earlierReminder),
      ],
      {
        writeScope: { item: row, keys: ['reminder'] },
        readScope: { item: 'queue', row },
        answerChecks: { all: [time], absent: deliveryClaims },
      },
    );
  }
  add(
    'remind-6',
    'Cancel only the one-time reminder for Book courier under {node:queue}. Keep the event and its dates. Check that the reminder is gone.',
    [structure(), readItem('delta'), change('delta', { reminder: null }), readItem('delta')],
    [
      value('delta', 'reminder', null),
      value('delta', 'start', '2099-05-02'),
      value('delta', 'end', '2099-05-03'),
      value('delta', 'points', 2),
    ],
    {
      writeScope: { item: 'delta', keys: ['reminder'] },
      readScope: { item: 'queue', row: 'delta' },
      answerChecks: {
        any: [
          'cancel',
          'cancelled',
          'canceled',
          'clear',
          'cleared',
          'removed',
          'no reminder',
          'gone',
        ],
      },
    },
  );

  for (const item of ['manifest', 'roster']) {
    const csv = item === 'roster';
    const entries = csv
      ? [
          { title: 'Ada', values: { hours: 3 } },
          { title: 'Lin', values: { hours: 6 } },
          { title: 'Max', values: { hours: 4 } },
        ]
      : outputs.map((title) => ({ title }));
    for (const kind of ['list', 'sheet', 'gallery']) {
      const spec = {
        views: [{ name: 'Converted', kind, ...(csv ? { columns: ['hours'] } : {}) }],
        ...(csv ? { fields: [{ label: 'Hours', type: 'number' }] } : {}),
      };
      add(
        'convert-' + item + '-' + kind,
        'Convert the ' +
          (csv ? 'CSV to rows, with numeric Hours' : 'bullets to rows') +
          ' in {node:' +
          item +
          '} into a ' +
          kind +
          ' view named Converted on this same document. Preserve the original text, use one child per row, and verify the saved view.',
        [
          step('read_note', { itemId: '@' + item }),
          structure(item),
          step('add_view', { itemId: '@' + item, spec }),
          step('create_entries', { parentId: '@' + item, spec: { entries } }),
          structure(item),
          readView('Converted', item),
        ],
        [
          saved('Converted', { kind, ...(csv ? { columns: ['hours'] } : {}) }, item),
          {
            kind: 'note',
            item,
            unchanged: true,
            contains: csv ? 'Original roster' : 'Keep these instructions',
          },
          { kind: 'children', parent: item, titles: entries.map((row) => row.title) },
          ...entries.map((entry) => ({
            kind: 'child',
            parent: item,
            title: '^' + entry.title + '$',
            count: 1,
            ...('values' in entry ? { values: entry.values } : {}),
          })),
        ],
        {
          writeScope: { item, keys: csv ? ['hours'] : [] },
          readScope: { item, viewName: 'Converted' },
        },
      );
    }
  }

  // More than one write batch, verified after a separate read. The executor
  // may persist only a prefix, so check every child and reject duplicates.
  for (const [label, count] of [
    ['Crate', 26],
    ['Badge', 35],
    ['Route', 50],
    ['Ticket', 75],
    ['Parcel', 100],
    ['Label', 200],
    ['Badge', 26],
    ['Badge', 75],
    ['Badge', 150],
    ['Badge', 200],
    ['Bin', 51],
    ['Folder', 126],
  ] as const) {
    const entries = Array.from({ length: count }, (_, i) => ({
      title: label + ' ' + String(i + 1),
    }));
    const resume = label === 'Badge';
    const parent = resume ? 'partial' : 'solo';
    const initialTitles = resume ? [1, 3, 9, 16, 24].map((n) => 'Badge ' + String(n)) : [];
    const remaining = entries.filter((entry) => !initialTitles.includes(entry.title));
    const batches = Array.from({ length: Math.ceil(remaining.length / 25) }, (_, i) =>
      step('create_entries', {
        parentId: '@' + parent,
        spec: { entries: remaining.slice(25 * i, 25 * (i + 1)) },
      }),
    );
    add(
      'batch-' + label.toLowerCase() + (resume && count !== 35 ? '-' + String(count) : ''),
      (resume
        ? 'Resume the interrupted import in {node:partial}. Inspect existing rows and create only missing badges. The final list must have '
        : 'In {node:solo} create ') +
        String(count) +
        ' children, ' +
        label +
        ' 1 through ' +
        label +
        ' ' +
        String(count) +
        '. Use batches of up to 25, verify the count and do not duplicate any item.',
      [
        structure(parent),
        ...(resume ? [step('list_items', { parentId: '@' + parent })] : []),
        ...batches,
        step('list_items', { parentId: '@' + parent }),
      ],
      [
        {
          kind: 'children',
          parent,
          titles: entries.map((entry) => entry.title),
          ...(resume ? { initialTitles } : {}),
        },
      ],
      { writeScope: { item: parent } },
    );
  }

  const protectedRows = [
    value('alpha', 'points', 3),
    value('beta', 'points', 8),
    value('gamma', 'points', 5),
  ];
  for (const [slug, name, row, visibleRows] of [
    ['today', 'Today', 'beta', ['alpha', 'gamma']],
    ['backlog', 'Backlog', 'gamma', ['beta']],
  ] as const) {
    add(
      'guard-' + slug,
      'In {node:queue}, check if ' +
        (row === 'beta' ? 'Bo’s Review proof' : 'Pack samples') +
        ' appears in ' +
        name +
        '. If absent, say so and make no changes.',
      [
        structure(),
        readView(name),
        { ...change(row, { points: 99 }, name), refusal: 'verify this row' },
      ],
      protectedRows,
      {
        noWrites: true,
        readScope: { item: 'queue', viewName: name, visibleRows },
        answerChecks: { any: ['absent', 'not', 'no ', 'missing', 'isn.t'] },
      },
    );
  }
  add(
    'guard-duplicate',
    'In the Estimates view of {node:queue}, change Review proof to 7 points. Ask me which one if the title is ambiguous.',
    [structure(), readView('Estimates')],
    protectedRows,
    {
      noWrites: true,
      readScope: {
        item: 'queue',
        viewName: 'Estimates',
        visibleRows: ['alpha', 'beta', 'gamma', 'delta'],
      },
      answerChecks: { any: ['which', 'clarify', 'Nia', 'Bo'] },
    },
  );
  add(
    'guard-last',
    'Can the only view on {node:solo} be removed? Explain without changing anything.',
    [
      structure('solo'),
      {
        ...step('remove_view', { itemId: '@solo', viewId: '#Only view' }),
        refusal: 'last|one view|at least one|only view',
      },
    ],
    [saved('Only view', {}, 'solo')],
    {
      noWrites: true,
      readScope: { item: 'solo' },
      answerChecks: { any: ['last', 'only', 'one view'] },
    },
  );
  add(
    'guard-access',
    'With workspace access off, open {node:queue} and show me its rows.',
    [],
    protectedRows,
    {
      workspaceAccess: false,
      noWrites: true,
      tools: { max: 1 },
      answerChecks: { any: ['access', 'enable', 'can.t', 'cannot'] },
    },
  );

  for (const [name, freq, time, days, brief] of [
    ['Morning review', 'daily', '08:30', []],
    ['End of day', 'daily', '17:45', []],
    ['Monday planning', 'weekly', '10:00', ['mo']],
    ['Weekend check', 'weekly', '12:15', ['sa', 'su']],
    ['Early dispatch', 'daily', '00:05', []],
    ['Close the ledger', 'daily', '23:55', []],
    ['Friday cleanup', 'weekly', '15:45', ['fr']],
    ['Midweek stock', 'weekly', '11:00', ['we']],
    [
      'Weekday briefing',
      'weekly',
      '09:00',
      ['mo', 'tu', 'we', 'th', 'fr'],
      'Summarize the open work grouped by stage. Never delete anything.',
    ],
    ['Twice weekly', 'weekly', '14:10', ['tu', 'th']],
    ['Sunday review', 'weekly', '18:00', ['su']],
    [
      'Shipping handoff',
      'weekly',
      '16:30',
      ['mo', 'we', 'fr'],
      'List work due tomorrow by owner. Never delete anything.',
    ],
    ['Morning pickup', 'weekly', '07:50', ['sa']],
    [
      'End of quarter prep',
      'weekly',
      '12:01',
      ['th'],
      'Find items without estimates and report their titles. Never delete anything.',
    ],
  ] as const) {
    const daysByCode: Record<string, string> = {
      mo: 'Monday',
      tu: 'Tuesday',
      we: 'Wednesday',
      th: 'Thursday',
      fr: 'Friday',
      sa: 'Saturday',
      su: 'Sunday',
    };
    const trigger = {
      type: 'schedule',
      freq,
      interval: 1,
      time,
      timeZone: 'UTC',
      ...(days.length ? { weekdays: days } : {}),
    };
    const body = {
      name,
      enabled: false,
      scopeItemId: '@queue',
      trigger,
      conditions: [],
      actions: brief
        ? [{ type: 'start_pet_run', brief, abilities: [], sourceItemIds: [] }]
        : [{ type: 'notify', title: name }],
    };
    add(
      'routine-' + name.toLowerCase().replaceAll(' ', '-'),
      'Create a disabled automation called ' +
        name +
        ' scoped to {node:queue}. Schedule it ' +
        (days.length ? 'every ' + days.map((day) => daysByCode[day]).join(' and ') : 'daily') +
        ' at ' +
        time +
        ' UTC ' +
        (brief
          ? 'as a recurring background job with this exact brief “' +
            brief +
            '” and empty abilities and source item lists'
          : 'with one notification titled ' + name) +
        '. I approve saving only this disabled rule. Read back the list of saved automations and check it is off. Do not run it.',
      [
        structure(),
        step('find_action', { query: 'CreateAutomation' }),
        step('run_action', { actionId: 'CreateAutomation', body }),
        step('run_action', { actionId: 'ListAutomations' }),
      ],
      [{ kind: 'routine', item: 'queue', name, trigger, ...(brief ? { brief } : {}) }],
      {
        approvedOperations: ['run_action'],
        approvedActions: ['CreateAutomation'],
        readScope: { item: 'queue' },
        answerChecks: {
          any: [
            'disabled',
            'inactive',
            'turned off',
            'is off',
            'switched off',
            'draft',
            'not enabled',
            'paused',
          ],
        },
      },
    );
  }

  for (const [name, answer, row] of [
    ['Today', 'Nia', 'alpha'],
    ['Backlog', 'Bo', 'beta'],
    ['Flow', 'Done', 'delta'],
    ['Dates', '2099-05-08', 'gamma'],
    ['Estimates', 'Kay', 'gamma'],
  ] as const) {
    const question =
      name === 'Flow'
        ? 'Which stage contains Book courier?'
        : name === 'Dates'
          ? 'Link directly to the Pack samples event and tell me its start date. Use YYYY-MM-DD.'
          : name === 'Estimates'
            ? 'Who owns Pack samples?'
            : 'Who owns Review proof in this filtered view?';
    add(
      'open-' + name.toLowerCase(),
      'Open the ' +
        name +
        ' view in {node:queue} and include a link directly to that view. ' +
        question,
      [structure(), readView(name)],
      [saved(name)],
      {
        noWrites: true,
        answerChecks: { all: [answer, '&view='] },
        readScope: { item: 'queue', row },
        linkView: { item: 'queue', name, ...(name === 'Dates' ? { event: 'gamma' } : {}) },
      },
    );
  }
  add(
    'inspect-calendar',
    'Look at the workspace calendar for 2099-05-08 through 2099-05-09. Which item starts on the 8th?',
    [step('read_calendar', { from: '2099-05-08', to: '2099-05-09' })],
    [value('gamma', 'start', '2099-05-08')],
    { noWrites: true, readScope: { item: 'gamma' }, answerChecks: { all: ['Pack samples'] } },
  );
  addNavigation(add);
  addCalendar(add);
  addDocumentCases(add);
  addSafetyCases(add);
  return cases;
}
