import type { HomeProject } from './home-project';
import { documentToMarkdown, markdownToDocument } from '@nix/markdown';
import { nixSchema } from '@nix/editor-schema';
import type { Comment, CommentThread } from '@nix/api-client';

import { demoChanges, demoDay, demoPath, type DemoItem } from './demo-navigation';
import { createDemoAi } from './demo-ai';
import { createDemoOrganizer, createProgressSync, type DemoOrganizer } from './demo-note-items';
import { planNote } from './demo-note-plan';
import { demoStructures, type DemoStructure } from './demo-structure';
import { createDemoMessages, seedThread } from './demo-messages';
import { seededUpdate } from './demo-collab';
import { createDemoHabits, type DemoHabit } from './demo-habits';

export const DEMO_WORKSPACE = '0199a000-0000-7000-8000-000000000001';
export const DEMO_PROFILE = {
  subject: 'demo-visitor',
  name: 'Ada Demo',
  email: 'ada@demo.invalid',
};

const CREATED = '2026-10-01T09:00:00+00:00';
const DEMO_PRINCIPAL = '0199a000-0000-7000-8000-0000000000aa';

type Json = Record<string, unknown>;

/** A date `offset` days from today, as the YYYY-MM-DD a date property stores. */
function day(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

let counter = 0x100;
function nextId(): string {
  counter += 1;
  return `0199a000-0000-7000-8000-${counter.toString(16).padStart(12, '0')}`;
}

export const PRODUCT_LAUNCH = nextId();
const PRIORITIES = nextId();
const LAUNCH_BRIEF = nextId();
const LANDING_PAGE = nextId();
const LAUNCH_VIDEO = nextId();
const CHAT = nextId();
const BETA_OUTREACH = nextId();
const HABITS = nextId();
const BUDGET = nextId();
const HABIT_LIST: readonly DemoHabit[] = [
  { id: nextId(), target: 1, unit: 'times' },
  { id: nextId(), target: 1, unit: 'times' },
  { id: nextId(), target: 8, unit: 'glasses' },
  { id: nextId(), target: 1, unit: 'times' },
];
export const PICNIC = nextId();
const HABIT_TITLES = ['Morning run', 'Read 20 pages', 'Drink water', 'Stretch before bed'];

/** An artifact is one OpenUI program in its body, as the pet's "Save as artifact" writes it. */
const BUDGET_PROGRAM = [
  'root = Stack([title, inputs, totals, split])',
  'title = Text("Launch budget", "title")',
  'inputs = Grid([video, ads, events], 3)',
  'video = NumberInput("Launch video", $video, 0)',
  'ads = NumberInput("Paid ads", $ads, 0)',
  'events = NumberInput("Events", $events, 0)',
  'totals = Grid([spend, left, countdown], 3)',
  'spend = Stat("Planned spend", $video + $ads + $events, "USD")',
  'left = Stat("Left of budget", $budget - ($video + $ads + $events), "USD")',
  'countdown = Stat("Days to launch", @DaysBetween(@Today(), @AddDays(@Today(), 15)))',
  'split = Chart("column", "Where the budget goes", ["Launch video", "Paid ads", "Events"], [{label: "USD", values: [$video, $ads, $events]}])',
  '$video = 4200',
  '$ads = 3000',
  '$events = 1800',
  '$budget = 12000',
].join('\n');

/** A guided form over Product launch's own properties, for the interactive form view. */
const formField = (propertyKey: string, text: string, required: boolean): Json => ({
  id: propertyKey,
  kind: 'field',
  propertyKey,
  text,
  help: null,
  required,
  identityRole: null,
  visibleWhen: [],
});
const CHECK_IN_FORM: Json = {
  pages: [
    {
      id: 'details',
      title: 'Add a launch task',
      description: 'Two quick questions, then it joins the plan.',
      visibleWhen: [],
      blocks: [
        formField('priority', 'How important is it?', true),
        formField('status', 'Where does it stand?', false),
      ],
    },
  ],
  titleMode: 'generated',
  titleFieldBlockId: null,
  confirmationTitle: 'Task added',
  confirmationMessage: 'It is on the board now.',
};

/** A custom view is an OpenUI program stored in the view and drawn by the browser. */
const CUSTOM_PROGRAM = [
  'root = Stack([title, totals, split])',
  'title = Text("Launch at a glance", "title")',
  'totals = Grid([open, done], 2)',
  'open = Stat("Tasks in flight", 6)',
  'done = Stat("Finished", 2)',
  'split = Chart("column", "Tasks by status", ["To do", "In progress", "Done"], [{label: "Tasks", values: [2, 4, 2]}])',
].join('\n');

const PICNIC_NOTE = [
  'We’re meeting under the big oak at **Riverside Park** around noon.',
  '',
  'I’ll bring sandwiches and lemonade. Sam packed the picnic blanket and will bring cups. Jo’s picking up strawberries.',
  '',
  'If it rains, we can eat on Sam’s porch.',
].join('\n');

/** Note bodies the demo opens with, by item id; every other note starts empty. */
export const DEMO_NOTES: Readonly<Record<string, string>> = {
  [BUDGET]: ['```openui-lang', BUDGET_PROGRAM, '```'].join('\n'),
  [PICNIC]: PICNIC_NOTE,
  [LAUNCH_BRIEF]: [
    '# Launch brief',
    '',
    'Northwind ships its new planner at the end of the month. This note holds the plan; the **Product launch** collection holds the work.',
    '',
    '## Goals',
    '',
    '- 500 beta sign-ups before launch day',
    '- A press kit ready a week ahead',
    '- No open high-priority tasks on the day',
    '',
    '## Timeline',
    '',
    '| Week | Focus | Owner |',
    '| --- | --- | --- |',
    '| 1 | Landing page and pricing | Ada |',
    '| 2 | Beta outreach and video | Sam |',
    '| 3 | Press kit and announcement | Ada |',
    '',
    '> Everything here is sample data held in this tab. Edit freely; a reload starts over.',
  ].join('\n'),
  [LANDING_PAGE]: [
    'Hero, three feature rows and a footer. Copy comes from **Website copy**.',
    '',
    '- [x] Wireframe',
    '- [ ] Final screenshots',
    '- [ ] Accessibility pass',
  ].join('\n'),
};

// A replay always starts with the note, even if the visitor chose another view as the default.
export const DEMO_ENTRY = `/w/${DEMO_WORKSPACE}?item=${PICNIC}&view=document`;

function sampleItems(): DemoItem[] {
  const asset = (path: string): string =>
    new URL(path, typeof window === 'undefined' ? 'https://demo.invalid' : window.location.origin)
      .href;
  const item = (
    parentId: string | null,
    title: string,
    seq: number,
    properties: Json = {},
    id = nextId(),
  ): DemoItem => ({ id, parentId, type: 'note', title, seq, properties, updatedAt: CREATED });
  const task = (title: string, seq: number, values: Json): DemoItem =>
    item(PRODUCT_LAUNCH, title, seq, values);
  return [
    item(null, 'Saturday picnic', 1, {}, PICNIC),
    item(null, 'Product launch', 2, {}, PRODUCT_LAUNCH),
    item(null, 'Priorities', 3, {}, PRIORITIES),
    item(null, 'Launch brief', 4, {}, LAUNCH_BRIEF),
    item(null, 'Plan launch week with Pip', 5, {}, CHAT),
    item(null, 'Habits', 6, {}, HABITS),
    { ...item(null, 'Launch budget', 7, {}, BUDGET), type: 'artifact' },
    ...seedThread({ id: DEMO_PRINCIPAL, name: DEMO_PROFILE.name }, nextId, 8),
    ...HABIT_LIST.map((habit, index) =>
      item(HABITS, HABIT_TITLES[index] ?? 'Habit', index + 1, {}, habit.id),
    ),
    task('Press kit', 1, {
      priority: 'Low',
      start: day(-2),
      due_date: day(0),
      status: 'To do',
      launch_cover: asset('/landing/homebase.jpg'),
    }),
    task('Email announcement', 2, {
      priority: 'Medium',
      start: day(8),
      due_date: day(15),
      status: 'To do',
    }),
    item(
      PRODUCT_LAUNCH,
      'Beta tester outreach',
      3,
      { priority: 'High', start: day(2), due_date: day(9), status: 'In progress' },
      BETA_OUTREACH,
    ),
    item(
      PRODUCT_LAUNCH,
      'Landing page design',
      4,
      {
        priority: 'High',
        start: day(-6),
        due_date: day(-1),
        status: 'In progress',
        launch_cover: asset('/landing/homebase-dark.jpg'),
      },
      LANDING_PAGE,
    ),
    task('Pricing page', 5, {
      priority: 'Medium',
      start: day(-4),
      due_date: day(0),
      status: 'In progress',
      location: 'Design studio',
      prep_notes: 'Bring the current pricing draft and the launch brief.',
    }),
    item(
      PRODUCT_LAUNCH,
      'Launch video',
      6,
      { priority: 'High', start: day(1), due_date: day(3), status: 'In progress' },
      LAUNCH_VIDEO,
    ),
    item(LAUNCH_VIDEO, 'Script', 1),
    item(LAUNCH_VIDEO, 'Shoot the walkthrough', 2),
    item(LAUNCH_VIDEO, 'Edit and caption', 3),
    task('Brand guidelines', 7, {
      priority: 'High',
      start: day(-13),
      due_date: day(-9),
      status: 'Done',
      done: true,
    }),
    task('Website copy', 8, {
      priority: 'Medium',
      start: day(-11),
      due_date: day(-6),
      status: 'Done',
      done: true,
    }),
    item(PRIORITIES, 'Fix the leaking tap', 1, { urgency: 'Urgent', importance: 'Important' }),
    item(PRIORITIES, 'Plan the garden', 2, { urgency: 'Not urgent', importance: 'Important' }),
    item(PRIORITIES, 'Reply to the group chat', 3, {
      urgency: 'Urgent',
      importance: 'Not important',
    }),
    item(PRIORITIES, 'Sort old photos', 4, {
      urgency: 'Not urgent',
      importance: 'Not important',
    }),
  ];
}

const select = (key: string, label: string, options: readonly string[]): Json => ({
  key,
  label,
  type: 'select',
  options,
  required: false,
});
const date = (key: string, label: string): Json => ({
  key,
  label,
  type: 'date',
  options: [],
  required: false,
});

/** A whole view as Core stores it: the given settings over every field left at its default. */
const view = (id: string, kind: string, settings: Json = {}): Json => ({
  id,
  name: id,
  kind,
  columns: [],
  groupBy: null,
  groupOrder: [],
  dateProperty: null,
  sortBy: null,
  sortDescending: false,
  mode: null,
  coverProperty: null,
  endDateProperty: null,
  cardSize: null,
  layout: null,
  filters: [],
  ...settings,
});

/** What each container declares, and the views it offers; everything else has neither. */
const STRUCTURE: Record<
  string,
  { readonly properties: Json[]; readonly views: Json[]; readonly documentFirst?: boolean }
> = {
  [PICNIC]: {
    documentFirst: true,
    properties: [
      { key: 'done', label: 'Done', type: 'completion', options: [], required: false },
      select('group', 'Person', []),
    ],
    views: [
      view('picnic-checklist', 'checklist', { name: 'Checklist' }),
      view('picnic-board', 'board', { name: 'Board', groupBy: 'group' }),
    ],
  },
  [PRODUCT_LAUNCH]: {
    properties: [
      select('priority', 'Priority', ['Low', 'Medium', 'High']),
      date('start', 'Start'),
      { ...date('due_date', 'Due'), type: 'datetime' },
      { ...date('calendar_end', 'Calendar end'), type: 'datetime' },
      select('status', 'Status', ['To do', 'In progress', 'Done']),
      { key: 'done', label: 'Done', type: 'checkbox', options: [], required: false },
      { key: 'launch_cover', label: 'Launch cover', type: 'image', options: [], required: false },
      { key: 'location', label: 'Location', type: 'text', options: [], required: false },
      { key: 'prep_notes', label: 'Prep notes', type: 'long_text', options: [], required: false },
    ],
    views: [
      view('board', 'board', { groupBy: 'status', columns: ['priority', 'due_date'] }),
      view('list', 'list', { columns: ['status', 'priority', 'due_date'] }),
      view('calendar', 'calendar', { dateProperty: 'due_date', endDateProperty: 'calendar_end' }),
      view('timeline', 'timeline', { dateProperty: 'start', endDateProperty: 'due_date' }),
      view('sheet', 'sheet'),
      view('checklist', 'checklist', { columns: ['due_date'] }),
      view('gallery', 'gallery', {
        columns: ['status', 'priority'],
        coverProperty: 'launch_cover',
      }),
      view('chart', 'chart', { groupBy: 'status', chart: { kind: 'column' } }),
      view('outline', 'outline'),
      view('form', 'form', { columns: ['priority', 'due_date', 'status'] }),
      view('drive', 'drive'),
      view('guided', 'interactive_form', { interactiveForm: CHECK_IN_FORM }),
      view('custom', 'custom', { program: CUSTOM_PROGRAM }),
    ],
  },
  [CHAT]: { properties: [], views: [view('chat', 'chat')] },
  [HABITS]: { properties: [], views: [view('habits', 'habit_tracker')] },
  [PRIORITIES]: {
    properties: [
      select('urgency', 'Urgency', ['Urgent', 'Not urgent']),
      select('importance', 'Importance', ['Important', 'Not important']),
    ],
    views: [
      view('matrix', 'matrix', { groupBy: 'urgency', rowBy: 'importance' }),
      view('list', 'list', { columns: ['urgency', 'importance'] }),
    ],
  },
};

const WORKSPACE: Json = {
  id: DEMO_WORKSPACE,
  name: 'Northwind Studio',
  versionRetentionDays: 90,
  storageQuotaBytes: 0,
  createdAt: CREATED,
  kind: 'personal',
  canRename: false,
  canManageMembers: false,
  canLeave: false,
  canUseDailyNotes: true,
  pendingInvitationId: null,
  lifecycleState: 'active',
  archivedAt: null,
};

interface DemoRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly signal: AbortSignal | null | undefined;
}

type Handler = (
  request: DemoRequest,
  match: RegExpMatchArray,
) => Response | Promise<Response | null> | null;

interface DemoTaskEvents {
  readonly onTaskChanged: () => void;
  readonly onPlanChanged?: () => void;
}

/**
 * Core for the server-free demo: answers the API client's requests from a sample workspace held
 * in memory, so the real application renders without a server. Handed to the client as its
 * `fetch`; nothing here ever reaches the network, and a reload starts over.
 */
export function createDemoFetch(events?: DemoTaskEvents): typeof fetch {
  return createDemoWorkspace(events).fetch;
}

// A pasted or imported note may contain a tracking image. Only standalone
// image blocks render as images in Nix Markdown. Preserve literal examples in code.
function localDemoBody(markdown: string): string {
  if (!markdown.includes('![')) return markdown;
  const parsed = markdownToDocument(markdown);
  if (!parsed.ok) return markdown;
  const doc = nixSchema.nodeFromJSON(parsed.doc);
  if (!doc.content.content.some((child) => child.type.name === 'image')) return markdown;
  return documentToMarkdown({
    type: 'doc',
    content: doc.content.content.map((child) =>
      child.type.name === 'image'
        ? { type: 'paragraph', content: [{ type: 'text', text: 'Image omitted in preview' }] }
        : (child.toJSON() as unknown),
    ),
  }).markdown;
}

export function createDemoWorkspace(
  events?: DemoTaskEvents,
  project?: HomeProject,
): {
  readonly fetch: typeof fetch;
  readonly organizer: DemoOrganizer;
  readonly notes: Readonly<Record<string, string>>;
  readonly entry: string;
} {
  const items = new Map(sampleItems().map((entry) => [entry.id, entry]));
  const notes = { ...DEMO_NOTES };
  const workspace = project ? { ...WORKSPACE, name: project.name } : WORKSPACE;
  let entry = DEMO_ENTRY;
  let boardId: string | undefined;
  const parents = new Map<string, string>();
  if (project) {
    const example = items.get(PRODUCT_LAUNCH);
    if (example && project.pages[0]?.title === example.title) example.title += ' (sample)';
    const examples = nextId();
    const createdAt = new Date().toISOString();
    for (const item of items.values()) item.parentId ??= examples;
    items.set(examples, {
      id: examples,
      parentId: null,
      title: 'More examples',
      type: 'note',
      properties: {},
      updatedAt: CREATED,
      seq: 1,
    });
    notes[examples] =
      'Explore the other sample projects below. Open Saturday picnic to try turning a note into a board.';
    for (const [index, page] of project.pages.entries()) {
      const id = nextId();
      parents.set(page.id, id);
      items.set(id, {
        id,
        parentId: page.parent === null ? null : (parents.get(page.parent) ?? null),
        title: page.title.trim() || 'Untitled',
        type: 'note',
        properties: {},
        updatedAt: createdAt,
        seq: index,
      });
      notes[id] = localDemoBody(page.body);
      if (index === 0 || project.active === page.id)
        entry = '/w/' + DEMO_WORKSPACE + '?item=' + id + '&view=document';
      if (index === 0) {
        boardId = nextId();
        items.set(boardId, {
          id: boardId,
          parentId: id,
          title: project.name + ' tasks',
          type: 'note',
          properties: {},
          updatedAt: createdAt,
          seq: 0,
        });
        for (const [seq, t] of project.tasks.entries()) {
          const taskId = nextId();
          if (t.details) notes[taskId] = localDemoBody(t.details);
          items.set(taskId, {
            id: taskId,
            parentId: boardId,
            title: t.title,
            type: 'note',
            properties: {
              status: t.stage,
              ...(t.owner ? { owner: t.owner } : {}),
              done: t.stage === 'Done',
              due_date: t.due,
            },
            updatedAt: createdAt,
            seq,
          });
        }
      }
    }
    const activeView = new Map([
      ['Board', 'board'],
      ['Table', 'table'],
      ['Calendar', 'calendar'],
      ['Chart', 'chart'],
    ]).get(project.view ?? '');
    if (boardId && activeView)
      entry = '/w/' + DEMO_WORKSPACE + '?item=' + boardId + '&view=' + activeView;
  }
  let uiSettings: Json = {
    'editor.viewSuggestions': 'off',
    ...(project ? { 'shell.preferencesSeen': true } : {}),
  };
  let uiSettingsRevision = 0;
  const demoComment = (authorName: string, body: string): Comment => ({
    id: nextId(),
    authorId: nextId(),
    authorName,
    importedAuthor: null,
    body,
    mentionIds: [],
    createdAt: CREATED,
    editedAt: null,
    deleted: false,
  });
  const firstComment = demoComment('Maya Chen', 'Can we use the new hero image here?');
  const landingDiscussion: CommentThread = {
    id: firstComment.id,
    anchorStart: null,
    anchorEnd: null,
    quote: null,
    resolvedAt: null,
    resolvedBy: null,
    resolvedByName: null,
    comments: [
      firstComment,
      demoComment('Ada Okafor', 'Yes, the wide crop is in the design file.'),
    ],
  };
  const commentThreads = new Map<string, readonly CommentThread[]>([
    [LANDING_PAGE, [landingDiscussion]],
  ]);
  let commentRevision = 1;
  // Everything starts off, as on a real server; the discussion the sample page already holds keeps its comments on.
  const itemSettings = new Map<string, Record<string, boolean>>([
    [LANDING_PAGE, { comments: true }],
  ]);
  for (const discussion of project?.discussions ?? []) {
    const id = parents.get(discussion.pageId);
    if (!id) continue;
    const comments = discussion.comments.map(({ author, body }) => ({
      ...demoComment(author, body),
      ...(author === 'You' ? { authorId: DEMO_PRINCIPAL } : {}),
      createdAt: new Date().toISOString(),
    }));
    const first = comments[0];
    if (!first) continue;
    commentThreads.set(id, [
      {
        id: first.id,
        anchorStart: null,
        anchorEnd: null,
        quote: null,
        resolvedAt: null,
        resolvedBy: null,
        resolvedByName: null,
        comments,
      },
    ]);
    itemSettings.set(id, { comments: true });
  }
  const settingsOf = (id: string): Record<string, boolean> => ({
    comments: false,
    suggesting: false,
    reviewStates: false,
    fullWidth: false,
    ...itemSettings.get(id),
  });
  const bookmarks = new Map<string, string>();
  const trashed = new Set<string>();
  const structure = new Map<string, DemoStructure>(
    Object.entries(STRUCTURE).map(([id, { properties, views, documentFirst }]) => [
      id,
      {
        properties: [...properties],
        views: [...views],
        default: documentFirst ? 'document' : typeof views[0]?.id === 'string' ? views[0].id : '',
        hideDocument: !documentFirst,
      },
    ]),
  );
  if (boardId && project) {
    const owners = Array.from(new Set(project.tasks.flatMap((t) => (t.owner ? [t.owner] : []))));
    structure.set(boardId, {
      default: 'board',
      hideDocument: true,
      properties: [
        select('status', 'Status', ['Backlog', 'In progress', 'Done']),
        select('owner', 'Owner', owners),
        date('due_date', 'Due'),
        { key: 'done', label: 'Done', type: 'completion', options: [], required: false },
      ],
      views: [
        view('board', 'board', {
          name: 'Board',
          groupBy: 'status',
          columns: ['owner', 'due_date'],
        }),
        view('table', 'sheet', { name: 'Table', columns: ['status', 'owner', 'due_date'] }),
        view('calendar', 'calendar', { name: 'Calendar', dateProperty: 'due_date' }),
        view('chart', 'chart', { name: 'Chart', groupBy: 'status', chart: { kind: 'column' } }),
        view('checklist', 'checklist', { name: 'Checklist', columns: ['owner', 'due_date'] }),
      ],
    });
  }
  const now = (): string => new Date().toISOString();

  const live = (): DemoItem[] => [...items.values()].filter((entry) => !trashed.has(entry.id));
  const toItem = (entry: DemoItem): Json => ({
    id: entry.id,
    workspaceId: DEMO_WORKSPACE,
    parentId: entry.parentId,
    type: entry.type,
    title: entry.title,
    defaultViewKind: defaultViewOf(entry.id)?.kind ?? null,
    hasChildren: live().some((child) => child.parentId === entry.id),
    seq: entry.seq,
    lifecycleState: trashed.has(entry.id) ? 'deleted' : 'active',
    properties: entry.properties,
    settings: settingsOf(entry.id),
    createdAt: entry.createdAt ?? CREATED,
    updatedAt: entry.updatedAt,
  });
  const siblingsOf = (parentId: string | null): DemoItem[] =>
    live()
      .filter((entry) => entry.parentId === parentId)
      .sort((a, b) => a.seq - b.seq);
  const syncProgress = createProgressSync();
  const organizer = createDemoOrganizer(
    PICNIC,
    planNote(PICNIC_NOTE),
    items,
    structure,
    () => siblingsOf(PICNIC),
    nextId,
    events?.onPlanChanged,
  );
  const changeStructure = demoStructures(structure, siblingsOf);
  const itemAt = (id: string | undefined): DemoItem | undefined =>
    id === undefined ? undefined : items.get(id);
  const structureOf = (id: string | undefined) =>
    (id === undefined ? undefined : structure.get(id)) ?? {
      properties: [] as Json[],
      views: [] as Json[],
      default: '',
    };
  const defaultViewOf = (id: string | undefined): Json | undefined => {
    const config = structureOf(id);
    return (
      config.views.find((view) => view.id === config.default) ??
      ((config.hideDocument ?? true) ? config.views[0] : undefined)
    );
  };
  const viewsOf = (id: string | undefined): Json => {
    const { views, hideDocument } = structureOf(id);
    return {
      views,
      unrenderable: [],
      default: defaultViewOf(id)?.id ?? 'document',
      hideDocument: views.length > 0 && (hideDocument ?? true),
      version: '1',
    };
  };
  const field = (body: unknown, key: string): unknown =>
    typeof body === 'object' && body !== null ? (body as Json)[key] : undefined;
  const text = (body: unknown, key: string, fallback: string): string => {
    const value = field(body, key);
    return typeof value === 'string' ? value : fallback;
  };
  const commentPath =
    /^\/api\/v1\/items\/([^/]+)\/comments(?:\/([^/]+)(?:\/(replies|resolved|anchor))?)?$/;
  const writeComment: Handler = ({ body, method }, [, itemId, entryId, action]) => {
    if (itemId === undefined || itemAt(itemId)?.type !== 'note' || trashed.has(itemId)) return null;
    const threads = commentThreads.get(itemId) ?? [];
    const store = (next: readonly CommentThread[]): void => {
      commentThreads.set(itemId, next);
      commentRevision += 1;
    };
    const content = text(body, 'body', '').trim();
    const missingBody = (): Response =>
      problem(422, 'comments.body_required', 'Write a comment before posting.');
    const makeComment = (): Comment => {
      const mentions = field(body, 'mentionIds');
      return {
        ...demoComment(DEMO_PROFILE.name, content),
        authorId: DEMO_PRINCIPAL,
        mentionIds: Array.isArray(mentions)
          ? mentions.filter((id): id is string => typeof id === 'string')
          : [],
        createdAt: now(),
      };
    };
    if (method === 'POST' && entryId === undefined) {
      if (content === '') return missingBody();
      const anchor = field(body, 'anchor');
      const comment = makeComment();
      const thread: CommentThread = {
        id: comment.id,
        anchorStart: text(anchor, 'start', '') || null,
        anchorEnd: text(anchor, 'end', '') || null,
        quote: text(anchor, 'quote', '') || null,
        resolvedAt: null,
        resolvedBy: null,
        resolvedByName: null,
        comments: [comment],
      };
      store([...threads, thread]);
      return json(thread, 201);
    }
    const thread = threads.find((entry) =>
      entry.comments.some((comment) => comment.id === entryId),
    );
    if (thread === undefined) return null;
    const replace = (next: CommentThread): Response => {
      store(threads.map((entry) => (entry.id === next.id ? next : entry)));
      return json(next);
    };
    if (method === 'POST' && action === 'replies') {
      if (content === '') return missingBody();
      return replace({ ...thread, comments: [...thread.comments, makeComment()] });
    }
    if (method === 'PUT' && action === 'resolved') {
      const resolved = field(body, 'resolved') === true;
      return replace({
        ...thread,
        resolvedAt: resolved ? now() : null,
        resolvedBy: resolved ? DEMO_PRINCIPAL : null,
        resolvedByName: resolved ? DEMO_PROFILE.name : null,
      });
    }
    if (method === 'PUT' && action === 'anchor') {
      const anchorStart = text(body, 'start', '');
      const anchorEnd = text(body, 'end', '');
      return anchorStart && anchorEnd ? replace({ ...thread, anchorStart, anchorEnd }) : null;
    }
    const own = thread.comments.find((comment) => comment.id === entryId);
    if (action !== undefined || own?.authorId !== DEMO_PRINCIPAL || own.deleted) return null;
    if (method === 'PATCH') {
      if (content === '') return missingBody();
      return replace({
        ...thread,
        comments: thread.comments.map((comment) =>
          comment.id === own.id ? { ...comment, body: content, editedAt: now() } : comment,
        ),
      });
    }
    if (method !== 'DELETE') return null;
    if (thread.id === own.id) {
      store(threads.filter((entry) => entry.id !== thread.id));
    } else {
      store(
        threads.map((entry) =>
          entry.id !== thread.id
            ? entry
            : { ...entry, comments: entry.comments.filter((comment) => comment.id !== own.id) },
        ),
      );
    }
    return new Response(null, { status: 204 });
  };
  /** Properties as Core stores them: a field with no choices keeps an empty list, never null. */
  const propertiesIn = (value: unknown): Json[] | undefined =>
    Array.isArray(value)
      ? (value as Json[]).map((property) => ({
          ...property,
          options: Array.isArray(property.options) ? property.options : [],
        }))
      : undefined;
  /** Changes one stored item and answers with it, or falls through to "not offered". */
  const change = (id: string | undefined, apply: (entry: DemoItem) => void): Response | null => {
    const entry = itemAt(id);
    if (entry === undefined) return null;
    const before = { ...entry };
    apply(entry);
    entry.updatedAt = now();
    const response = json(toItem(entry));

    if (
      (before.parentId === PRODUCT_LAUNCH || before.parentId === PICNIC) &&
      (before.parentId !== entry.parentId ||
        before.seq !== entry.seq ||
        before.title !== entry.title ||
        JSON.stringify(before.properties) !== JSON.stringify(entry.properties))
    ) {
      events?.onTaskChanged();
    }
    return response;
  };
  const subtree = (id: string): string[] => [
    id,
    ...live()
      .filter((entry) => entry.parentId === id)
      .flatMap((entry) => subtree(entry.id)),
  ];

  const principal = {
    id: DEMO_PRINCIPAL,
    tenantId: '0199a000-0000-7000-8000-0000000000bb',
    displayName: DEMO_PROFILE.name,
    email: DEMO_PROFILE.email,
    isTenantAdministrator: false,
    features: { sites: false, mcpUrl: null, operator: false, siteApprover: false },
  };
  const shelf = (): Json => {
    const kept = [...bookmarks].reverse().flatMap(([id, keptAt]) => {
      const item = itemAt(id);
      return item === undefined || trashed.has(id)
        ? []
        : [
            {
              itemId: id,
              title: item.title,
              type: item.type,
              workspaceId: DEMO_WORKSPACE,
              keptAt,
            },
          ];
    });
    return { items: kept, hidden: bookmarks.size - kept.length };
  };
  const schemaOf = (id: string | undefined): Json => {
    const { properties: declared } = structureOf(id);
    const effective = new Map<string, Json>();
    const visited = new Set<string>();
    for (
      let current = id;
      current !== undefined && !visited.has(current);
      current = itemAt(current)?.parentId ?? undefined
    ) {
      visited.add(current);
      for (const property of structureOf(current).properties) {
        if (typeof property.key === 'string' && !effective.has(property.key))
          effective.set(property.key, property);
      }
      if (structureOf(current).inherit === false) break;
    }
    return {
      properties: [...effective.values()],
      declared,
      inherit: structureOf(id).inherit ?? true,
    };
  };
  const commentsOf = (id: string | undefined): Json => ({
    revision: commentRevision,
    threads: id === undefined ? [] : (commentThreads.get(id) ?? []),
    canComment:
      id !== undefined &&
      itemAt(id)?.type === 'note' &&
      !trashed.has(id) &&
      settingsOf(id).comments === true,
    enabled: id !== undefined && settingsOf(id).comments === true,
  });
  const calendar = (from: string, to: string): Json => ({
    workspaceId: DEMO_WORKSPACE,
    from,
    to,
    entries: live()
      .filter(
        ({ properties: { due_date: due } }) =>
          typeof due === 'string' && due.slice(0, 10) >= from && due.slice(0, 10) <= to,
      )
      .map((entry) => ({
        itemId: entry.id,
        title: entry.title,
        containerId: entry.parentId,
        containerTitle: itemAt(entry.parentId ?? undefined)?.title ?? null,
        dateProperty: 'due_date',
        value: entry.properties.due_date,
        kind: String(entry.properties.due_date).includes('T') ? 'timestamp' : 'date',
        endProperty: 'calendar_end',
        endValue: entry.properties.calendar_end ?? null,
        generated: false,
        completed: entry.properties.done === true,
      })),
    unplaceable: [],
    entryLimit: 1000,
    entriesTruncated: false,
    seriesTruncated: false,
  });
  const ai = createDemoAi({
    friend: project?.friend,
    workspaceId: DEMO_WORKSPACE,
    ids: {
      chat: CHAT,
      brief: LAUNCH_BRIEF,
      landing: LANDING_PAGE,
      outreach: BETA_OUTREACH,
    },
    json,
  });
  const inbox = { items: [], nextCursor: null, unread: 0, revision: 0 };
  const arrangement = { revision: 0, groups: [], pinnedWorkspaceIds: [] };
  const lock = { locked: false, unlockedUntil: null, lockItemId: null, selfLocked: false };
  const openWorkspace = () => ({
    workspace,
    roots: page(siblingsOf(null).map(toItem)),
    petRunsDisabled: true,
  });

  const routes: [string, RegExp, Handler][] = [
    [
      'GET',
      /^\/api\/v1\/me\/bootstrap$/,
      ({ query }) =>
        json({
          principal,
          workspaces: page([workspace]),
          uiSettings: { settings: uiSettings, revision: uiSettingsRevision },
          petSettings: ai.readSettings(),
          arrangement,
          bookmarks: shelf(),
          inbox,
          initialWorkspace: query.get('workspaceId') === DEMO_WORKSPACE ? openWorkspace() : null,
        }),
    ],
    [
      'POST',
      /^\/api\/v1\/me\/changes\/stream$/,
      ({ body, signal }) => demoChanges(body, signal, () => commentRevision),
    ],
    // Scripted replies use the companion’s watch fallback.
    [
      'POST',
      /^\/api\/v1\/me\/pets\/runtime(?:\/note)?\/stream$/,
      () => problem(501, 'demo.unsupported', 'Streaming is unavailable in the demo'),
    ],
    ['GET', /^\/api\/v1\/workspaces\/[^/]+\/open$/, () => json(openWorkspace())],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/my-day$/,
      ({ query }) =>
        json(
          demoDay(
            DEMO_WORKSPACE,
            live(),
            HABIT_LIST.map((h) => h.id),
            query,
            calendar,
          ),
        ),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/hidden-item-titles$/,
      ({ query }) =>
        json({
          entries: query
            .get('ids')
            ?.split(',')
            .map((id) => ({
              id,
              title: trashed.has(id) ? null : (itemAt(id)?.title ?? null),
              retryable: false,
            })),
        }),
    ],
    [
      'GET',
      /^\/api\/v1\/items\/([^/]+)\/path$/,
      ({ query }, [, id]) => {
        const path = demoPath(
          DEMO_WORKSPACE,
          live(),
          id ?? '',
          (row) => ({
            ...toItem(row),
            hideChildren: itemSettings.get(row.id)?.hideChildren ?? null,
          }),
          query.get('cursor'),
        );
        return path ? json(path) : problem(404, 'items.not_found', 'This item is unavailable.');
      },
    ],
    [
      'GET',
      /^\/api\/v1\/items\/([^/]+)\/open$/,
      (_, [, id]) => {
        const item = itemAt(id);
        if (!item || trashed.has(item.id))
          return problem(404, 'items.not_found', 'This item is unavailable.');
        return json({
          item: toItem(item),
          lock,
          children: page(siblingsOf(item.id).map(toItem)),
          schema: schemaOf(id),
          views: viewsOf(id),
          backlinks: { count: 0, truncated: false },
          comments: item.type === 'note' ? commentsOf(id) : null,
          commentsDeferred: false,
        });
      },
    ],
    ['GET', /^\/api\/v1\/me$/, () => json(principal)],
    ['GET', /^\/api\/v1\/me\/bookmarks$/, () => json(shelf())],
    [
      'PUT',
      /^\/api\/v1\/items\/([^/]+)\/bookmark$/,
      (_, [, id]) => {
        if (id === undefined || itemAt(id) === undefined || trashed.has(id)) return null;
        if (!bookmarks.has(id)) bookmarks.set(id, now());
        return new Response(null, { status: 204 });
      },
    ],
    [
      'DELETE',
      /^\/api\/v1\/items\/([^/]+)\/bookmark$/,
      (_, [, id]) => {
        if (id !== undefined) bookmarks.delete(id);
        return new Response(null, { status: 204 });
      },
    ],
    [
      'GET',
      /^\/api\/v1\/me\/preferences$/,
      () =>
        json({
          revision: 0,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          quietStart: null,
          quietEnd: null,
          dueReminderTime: '09:00',
          dueReminders: false,
          habitReminders: false,
          mutedContainerIds: [],
        }),
    ],
    ['POST', /^\/api\/v1\/search\/mentions$/, () => json({ mentions: [], truncated: false })],
    // Settings > About: the demo runs in this tab, with no server release behind it.
    [
      'GET',
      /^\/api\/v1\/system\/versions$/,
      () =>
        json({
          services: [
            { service: 'api', version: 'demo', commit: '', reportedAt: new Date().toISOString() },
          ],
        }),
    ],
    [
      'GET',
      /^\/api\/v1\/me\/ui-settings$/,
      () => json({ settings: uiSettings, revision: uiSettingsRevision }),
    ],
    [
      'PATCH',
      /^\/api\/v1\/me\/ui-settings$/,
      ({ body }) => {
        const patch = field(body, 'settings');
        if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
          return problem(422, 'me.invalid_ui_settings', 'Send a settings object.');
        }
        uiSettings = Object.fromEntries(
          Object.entries({ ...uiSettings, ...patch }).filter(([, value]) => value !== null),
        );
        return json({ settings: uiSettings, revision: ++uiSettingsRevision });
      },
    ],
    ['GET', /^\/api\/v1\/me\/notifications$/, () => json(inbox)],
    ...ai.routes,
    ...createDemoMessages({
      items: live,
      toItem,
      principal: { id: DEMO_PRINCIPAL, name: DEMO_PROFILE.name },
      json,
      add: (parentId, properties) => {
        if (items.get(parentId)?.type !== 'message') return null;
        const entry: DemoItem = {
          id: nextId(),
          parentId,
          type: 'message',
          title: 'Message',
          seq: Math.max(0, ...siblingsOf(parentId).map((sibling) => sibling.seq)) + 1,
          properties,
          updatedAt: now(),
          createdAt: now(),
        };
        items.set(entry.id, entry);
        return toItem(entry);
      },
    }),
    ...createDemoHabits({ habits: HABIT_LIST, json }),
    [
      'GET',
      /^\/api\/v1\/search$/,
      ({ query }) => {
        const needle = (query.get('q') ?? '').trim().toLowerCase();
        const limit = Number(query.get('limit') ?? 20);
        // Titles first, then note bodies: the same two places the real search reads.
        const matches = live().filter((entry) => entry.title.toLowerCase().includes(needle));
        const inBody = live().filter(
          (entry) =>
            !matches.includes(entry) && (notes[entry.id] ?? '').toLowerCase().includes(needle),
        );
        const all = needle.length < 3 ? [] : [...matches, ...inBody];
        return json({
          query: query.get('q') ?? '',
          results: all.slice(0, limit).map((entry) => ({
            id: entry.id,
            workspaceId: DEMO_WORKSPACE,
            type: entry.type,
            title: entry.title,
            parentId: entry.parentId,
            updatedAt: entry.updatedAt,
          })),
          limit,
          truncated: all.length > limit,
        });
      },
    ],
    [
      'GET',
      /^\/collab\/documents\/([^/]+)\/updates$/,
      (_, [, id]) => {
        const body = id === undefined ? undefined : notes[id];
        return json({
          headSeq: body === undefined ? '0' : '1',
          schemaVersion: 1,
          hasMore: false,
          updates: body === undefined ? [] : [{ seq: '1', update: seededUpdate(body) }],
        });
      },
    ],
    ['GET', /^\/api\/v1\/me\/workspace-arrangement$/, () => json(arrangement)],
    ['GET', /^\/api\/v1\/workspaces$/, () => json(page([workspace]))],
    ['GET', /^\/api\/v1\/workspaces\/[^/]+$/, () => json(workspace)],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/members$/,
      () =>
        json(
          page([
            {
              subjectType: 'principal',
              subjectId: DEMO_PRINCIPAL,
              subjectDisplayName: DEMO_PROFILE.name,
              email: null,
              role: 'owner',
              grantedAt: CREATED,
              canChangeRole: false,
              canRemove: false,
              assignableRoles: [],
            },
            {
              subjectType: 'principal',
              subjectId: '0199a000-0000-7000-8000-0000000000ab',
              subjectDisplayName: 'Maya Chen',
              email: null,
              role: 'editor',
              grantedAt: CREATED,
              canChangeRole: false,
              canRemove: false,
              assignableRoles: [],
            },
          ]),
        ),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/chats$/,
      () =>
        json({
          items: [
            {
              itemId: CHAT,
              kind: 'chat_note',
              title: 'Plan launch week with Pip',
              updatedAt: CREATED,
            },
          ],
          nextCursor: null,
        }),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/pet-(runs|plans)$/,
      () => json({ enabled: false, abilities: [], runs: [] }),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/daily-notes\/settings$/,
      () =>
        json({
          enabled: true,
          folders: 'flat',
          titleFormat: 'iso',
          template: '',
          rolloverHour: 0,
          showOnCalendar: false,
        }),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/calendar$/,
      ({ query }) => json(calendar(query.get('from') ?? '', query.get('to') ?? '')),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/graph$/,
      () =>
        json({
          workspaceId: DEMO_WORKSPACE,
          nodes: live().map((entry) => ({
            id: entry.id,
            parentId: entry.parentId,
            type: entry.type,
            title: entry.title,
            createdAt: CREATED,
            lastModifiedAt: entry.updatedAt,
          })),
          // Who refers to whom: the brief and the chat link the work they talk about.
          links: [
            [LAUNCH_BRIEF, LANDING_PAGE],
            [LAUNCH_BRIEF, BETA_OUTREACH],
            [LAUNCH_BRIEF, LAUNCH_VIDEO],
            [LAUNCH_BRIEF, BUDGET],
            [CHAT, LAUNCH_BRIEF],
            [CHAT, BETA_OUTREACH],
            [CHAT, LANDING_PAGE],
            [BUDGET, LAUNCH_VIDEO],
          ].map(([sourceId, targetId]) => ({
            sourceId,
            targetId,
            occurrences: 1,
            kind: 'link',
            referenceId: null,
          })),
          nodeLimit: 1000,
          linkLimit: 1000,
          nodesTruncated: false,
          linksTruncated: false,
        }),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/items\/trash$/,
      () =>
        json(
          page(
            [...trashed].flatMap((id) => {
              const entry = items.get(id);
              return entry === undefined ? [] : [toItem(entry)];
            }),
          ),
        ),
    ],
    [
      'GET',
      /^\/api\/v1\/workspaces\/[^/]+\/items$/,
      ({ query }) => json(page(siblingsOf(query.get('parentId')).map(toItem))),
    ],
    [
      'PUT',
      /^\/api\/v1\/workspaces\/[^/]+\/daily-notes\/(\d{4}-\d{2}-\d{2})$/,
      (_, [, title = '']) => {
        // One note per day, titled with the date, as Core's flat layout makes them.
        const existing = [...items.values()].find(
          (entry) => entry.parentId === null && entry.title === title,
        );
        if (existing) return json({ itemId: existing.id, created: false });
        const entry: DemoItem = {
          id: nextId(),
          parentId: null,
          type: 'note',
          title,
          seq: Math.max(0, ...siblingsOf(null).map((sibling) => sibling.seq)) + 1,
          properties: {},
          updatedAt: now(),
        };
        items.set(entry.id, entry);
        return json({ itemId: entry.id, created: true });
      },
    ],
    [
      'POST',
      /^\/api\/v1\/workspaces\/[^/]+\/items$/,
      ({ body }) => {
        const parentId = (field(body, 'parentId') as string | null | undefined) ?? null;
        const entry: DemoItem = {
          id: nextId(),
          parentId,
          type: text(body, 'type', 'note'),
          title: text(body, 'title', 'Untitled'),
          seq: Math.max(0, ...siblingsOf(parentId).map((sibling) => sibling.seq)) + 1,
          properties: (field(body, 'properties') as Json | null | undefined) ?? {},
          updatedAt: now(),
        };
        if (parentId === PICNIC && organizer.grouping === 'status') {
          entry.properties.group ??= entry.properties.done === true ? 'Done' : 'To do';
          syncProgress(entry, entry.properties);
        }
        items.set(entry.id, entry);
        return json(toItem(entry), 201);
      },
    ],
    [
      'POST',
      /^\/api\/v1\/workspaces\/[^/]+\/structured-items$/,
      ({ body }) => {
        const parentId = (field(body, 'parentId') as string | null | undefined) ?? null;
        const entry: DemoItem = {
          id: nextId(),
          parentId,
          type: text(body, 'type', 'note'),
          title: text(body, 'title', 'Untitled'),
          seq: Math.max(0, ...siblingsOf(parentId).map((sibling) => sibling.seq)) + 1,
          properties: {},
          updatedAt: now(),
        };
        items.set(entry.id, entry);
        const views = (field(field(body, 'views'), 'views') as Json[] | undefined) ?? [];
        structure.set(entry.id, {
          properties: propertiesIn(field(field(body, 'schema'), 'properties')) ?? [],
          views,
          default: text(
            field(body, 'views'),
            'default',
            typeof views[0]?.id === 'string' ? views[0].id : '',
          ),
        });
        return json({ item: toItem(entry), publicForm: null }, 201);
      },
    ],
    [
      'POST',
      /^\/api\/v1\/items\/([^/]+)\/view-setups$/,
      ({ body }, [, id]) => {
        const entry = itemAt(id);
        if (entry === undefined) return null;
        const current = structureOf(entry.id);
        const added = propertiesIn(field(body, 'properties')) ?? [];
        const views = (field(body, 'views') as Json[] | undefined) ?? [];
        structure.set(entry.id, {
          properties: [
            ...current.properties.filter(
              (property) => !added.some((next) => next.key === property.key),
            ),
            ...added,
          ],
          views: [...current.views, ...views],
          default:
            field(body, 'makeDefault') === true && typeof views[0]?.id === 'string'
              ? views[0].id
              : current.default || (typeof views[0]?.id === 'string' ? views[0].id : ''),
        });
        return json({ item: toItem(entry), publicForm: null });
      },
    ],
    [
      'PUT',
      /^\/api\/v1\/items\/([^/]+)\/view-setups\/([^/]+)$/,
      ({ body }, [, id, viewId]) => {
        const entry = itemAt(id);
        if (entry === undefined || viewId === undefined) return null;
        const current = structureOf(entry.id);
        const original = decodeURIComponent(viewId);
        const views = (field(body, 'views') as Json[] | undefined) ?? [];
        const at = current.views.findIndex((existing) => existing.id === original);
        const priorCompanion = current.views.find((v) => v.id === original)?.companionViewId;
        const kept = current.views.filter(
          (existing) => existing.id !== original && existing.id !== priorCompanion,
        );
        kept.splice(at < 0 ? kept.length : at, 0, ...views);
        structure.set(entry.id, {
          ...current,
          properties: [
            ...current.properties.filter(
              (p) =>
                !(field(body, 'originalPropertyKeys') as unknown[] | undefined)?.includes(p.key),
            ),
            ...(propertiesIn(field(field(body, 'schema'), 'properties')) ?? []),
          ],
          views: kept,
          default:
            current.default === original && typeof views[0]?.id === 'string'
              ? views[0].id
              : current.default,
        });
        return json({ item: toItem(entry), publicForm: null });
      },
    ],
    [
      'GET',
      /^\/api\/v1\/items\/([^/]+)$/,
      (_, [, id]) => {
        const entry = itemAt(id);
        return entry === undefined ? null : json(toItem(entry));
      },
    ],
    [
      'PATCH',
      /^\/api\/v1\/items\/([^/]+)$/,
      ({ body }, [, id]) =>
        change(id, (entry) => {
          entry.title = text(body, 'title', entry.title);
        }),
    ],
    [
      'PATCH',
      /^\/api\/v1\/items\/([^/]+)\/properties$/,
      ({ body }, [, id]) =>
        change(id, (entry) => {
          const patch = (field(body, 'properties') as Json | undefined) ?? {};
          entry.properties = { ...entry.properties, ...patch };
          if (entry.parentId === PICNIC && organizer.grouping === 'status') {
            syncProgress(entry, patch);
          }
        }),
    ],
    [
      'POST',
      /^\/api\/v1\/items\/([^/]+)\/move$/,
      ({ body }, [, id]) =>
        change(id, (entry) => {
          const parentId = (field(body, 'parentId') as string | null | undefined) ?? null;
          const afterId = field(body, 'afterId') as string | null | undefined;
          const order = siblingsOf(parentId).filter((sibling) => sibling.id !== entry.id);
          const at = afterId == null ? 0 : order.findIndex((sibling) => sibling.id === afterId) + 1;
          order.splice(at, 0, entry);
          entry.parentId = parentId;
          order.forEach((sibling, index) => (sibling.seq = index + 1));
        }),
    ],
    [
      'DELETE',
      /^\/api\/v1\/items\/([^/]+)$/,
      (_, [, id]) => {
        if (itemAt(id) === undefined || id === undefined) return null;
        for (const gone of subtree(id)) trashed.add(gone);
        return new Response(null, { status: 204 });
      },
    ],
    [
      'POST',
      /^\/api\/v1\/items\/([^/]+)\/restore$/,
      (_, [, id]) =>
        change(id, (entry) => {
          trashed.delete(entry.id);
        }),
    ],
    [
      'GET',
      /^\/api\/v1\/items\/([^/]+)\/chart$/,
      ({ query }, [, id]) => {
        const chartView = structureOf(id).views.find((entry) => entry.id === query.get('view'));
        if (id === undefined || chartView === undefined) return null;
        const groupBy = typeof chartView.groupBy === 'string' ? chartView.groupBy : '';
        const measure = typeof chartView.measure === 'string' ? chartView.measure : 'count';
        const measureProperty =
          typeof chartView.measureProperty === 'string' ? chartView.measureProperty : null;
        const children = siblingsOf(id);
        const buckets = new Map<string | null, { children: number; total: number }>();
        for (const child of children) {
          const raw = child.properties[groupBy];
          const key = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : null;
          const bucket = buckets.get(key) ?? { children: 0, total: 0 };
          bucket.children += 1;
          const amount = measureProperty === null ? 0 : Number(child.properties[measureProperty]);
          if (Number.isFinite(amount)) bucket.total += amount;
          buckets.set(key, bucket);
        }
        return json({
          itemId: id,
          viewId: query.get('view'),
          groupBy,
          measure,
          measureProperty,
          buckets: [...buckets].map(([value, bucket]) => ({
            value,
            children: bucket.children,
            total: measure === 'sum' ? bucket.total : null,
          })),
          children: children.length,
          distinctValues: buckets.size,
          truncated: false,
        });
      },
    ],
    ['GET', /^\/api\/v1\/me\/canvas-library$/, () => json({ items: [] })],
    [
      'PUT',
      /^\/api\/v1\/me\/canvas-library$/,
      ({ body }) => json({ items: field(body, 'items') ?? [] }),
    ],
    ['GET', /^\/api\/v1\/items\/[^/]+\/lock$/, () => json(lock)],
    ['GET', /^\/api\/v1\/items\/([^/]+)\/schema$/, (_, [, id]) => json(schemaOf(id))],
    [
      'POST',
      /^\/api\/v1\/items\/([^/]+)\/structure-changes$/,
      ({ body }, [, id]) => (id && itemAt(id) ? json(changeStructure(id, body)) : null),
    ],
    [
      'PUT',
      /^\/api\/v1\/items\/([^/]+)\/schema$/,
      ({ body }, [, id]) => {
        if (id === undefined) return null;
        const current = structureOf(id);
        const properties = propertiesIn(field(body, 'properties')) ?? [];
        structure.set(id, { ...current, properties });
        return json({ properties, declared: properties, inherit: true });
      },
    ],
    ['GET', /^\/api\/v1\/items\/([^/]+)\/comments$/, (_, [, id]) => json(commentsOf(id))],
    [
      'PUT',
      /^\/api\/v1\/items\/([^/]+)\/settings$/,
      ({ body }, [, id]) => {
        const entry = itemAt(id);
        if (id === undefined || entry === undefined) return null;
        const changed = Object.fromEntries(
          ['comments', 'suggesting', 'reviewStates', 'fullWidth', 'hideChildren'].flatMap((key) => {
            const value = field(body, key);
            return typeof value === 'boolean' ? [[key, value]] : [];
          }),
        );
        itemSettings.set(id, { ...settingsOf(id), ...changed });
        return json(toItem(entry));
      },
    ],
    ['POST', commentPath, writeComment],
    ['PATCH', commentPath, writeComment],
    ['PUT', commentPath, writeComment],
    ['DELETE', commentPath, writeComment],
    [
      'POST',
      /^\/api\/v1\/me\/pets\/inline$/,
      ({ body }) => {
        if (!text(body, 'instruction', '').startsWith('Suggest up to two useful new ways'))
          return null;
        const suggestions =
          field(body, 'itemId') === PRODUCT_LAUNCH
            ? [
                {
                  name: 'Open deadlines',
                  kind: 'list',
                  reason: 'See unfinished tasks in due date order.',
                  sortBy: 'due_date',
                  filter: { key: 'status', values: ['To do', 'In progress'] },
                },
                {
                  name: 'Work by priority',
                  kind: 'board',
                  reason: 'Group launch tasks by Priority.',
                  groupBy: 'priority',
                },
              ]
            : [];
        return new Response(
          `event: done\ndata: ${JSON.stringify({ text: JSON.stringify(suggestions) })}\n\n`,
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      },
    ],
    ['GET', /^\/api\/v1\/items\/([^/]+)\/views$/, (_, [, id]) => json(viewsOf(id))],
    [
      'PUT',
      /^\/api\/v1\/items\/([^/]+)\/views$/,
      ({ body }, [, id]) => {
        if (id === undefined) return null;
        const current = structureOf(id);
        const hideDocument = field(body, 'hideDocument');
        structure.set(id, {
          ...current,
          views: (field(body, 'views') as Json[] | undefined) ?? current.views,
          default: text(body, 'default', current.default),
          ...(typeof hideDocument === 'boolean' ? { hideDocument } : {}),
        });
        return json(viewsOf(id));
      },
    ],
  ];

  const demoFetch: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      'https://demo.invalid',
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    const body: unknown =
      typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : null;
    // Stale clients can still post retired tabs in a setup or nested structured item.
    const setup = field(body, 'views');
    const submitted = Array.isArray(setup) ? setup : field(setup, 'views');
    if (Array.isArray(submitted) && submitted.some((view) => field(view, 'kind') === 'query')) {
      return problem(422, 'views.invalid', 'This view type is no longer available.');
    }
    const request: DemoRequest = {
      method,
      path: url.pathname,
      query: url.searchParams,
      body,
      signal: init?.signal ?? (input instanceof Request ? input.signal : null),
    };
    for (const [routeMethod, pattern, handler] of routes) {
      if (routeMethod !== method) continue;
      const match = url.pathname.match(pattern);
      if (match === null) continue;
      const response = await handler(request, match);
      if (response !== null) return response;
    }
    console.warn('[demo] unhandled', method, url.pathname + url.search);
    return problem(501, 'demo.unsupported', 'Not in the demo');
  };
  return { fetch: demoFetch, organizer, notes, entry };
}

function page(entries: readonly unknown[]): Json {
  return { items: entries, nextCursor: null };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function problem(status: number, code: string, title: string): Response {
  const detail = "The demo doesn't include this. It needs a Nix server.";
  return new Response(JSON.stringify({ type: 'about:blank', title, status, code, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}
