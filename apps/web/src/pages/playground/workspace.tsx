import { createContext, use, useState, type ReactNode } from 'react';
import { StatusLine, useUndo } from '@nix/ui';
import { DateTime } from 'luxon';
import type { Theme } from '@nix/web-foundation/theme/use-theme';

import { saveDemoProject } from '../../demo/home-project';

export const projects = ['Launch a product', 'Plan a trip', 'Organise my life'] as const;
export type Project = (typeof projects)[number];
export const stages = ['Backlog', 'In progress', 'Done'] as const;
export type Stage = (typeof stages)[number];
export const views = [
  'Write',
  'Board',
  'Table',
  'Calendar',
  'Chart',
  'Canvas',
  'Graph',
  'Team',
] as const;
export type View = (typeof views)[number];
export const companions = [
  { name: 'Pip', kind: 'Owl', appearance: 'owl' },
  { name: 'Neko', kind: 'Cat', appearance: 'cat' },
  { name: 'Dew', kind: 'Blob', appearance: 'blob-01-53cbec' },
  { name: 'Maple', kind: 'Fox', appearance: 'fox' },
] as const;
export interface Friend {
  name: string;
  appearance: (typeof companions)[number]['appearance'];
}
export interface Page {
  id: string;
  title: string;
  body: string;
  parent: string | null;
}
export interface Task {
  id: string;
  title: string;
  stage: Stage;
  due: string;
  owner?: string;
  details?: string;
}
export interface Point {
  x: number;
  y: number;
}
export type Sticky = Point & { id: string; text: string };
export interface Space {
  name: string;
  cover: 'Hills' | 'Waves' | 'Orbit';
  icon: 'Rocket' | 'Compass' | 'Flower';
  pages: Page[];
  active: string;
  view: View;
  tasks: Task[];
  stickies: Sticky[];
  lines: [string, string][];
  paths: string[];
  positions: Record<string, Point>;
  discussions: Discussion[];
}
let serial = 0;
export function newId(): string {
  return `local-${String(++serial)}`;
}
export function task(title: string, offset: number, stage: Stage = 'Backlog'): Task {
  return { id: newId(), title, stage, due: DateTime.local().plus({ days: offset }).toISODate() };
}

export interface Discussion {
  pageId: string;
  comments: { author: string; body: string }[];
  assignment?: string;
}
interface Sample {
  name: string;
  icon: Space['icon'];
  cover: Space['cover'];
  title: string;
  body: string;
  notes: [string, string][];
  tasks: [string, string, Stage, number, string][];
  ideas: string[];
  exchange: [string, string];
  update: string;
  request: string;
}

export const samples: Record<Project, Sample> = {
  'Launch a product': {
    name: 'Northwind Studio',
    icon: 'Rocket',
    cover: 'Hills',
    title: 'Product launch',
    body: 'Our first run of **250 pocket planners** is at the bindery. We’re giving the people who tested the first sketches a day to order before we open the shop.\n\n## Before launch\n\n- Maya will photograph the first edition.\n- I’ll invite the beta readers.\n- Sam will cut the 30-second walkthrough.',
    notes: [
      [
        'Field notes',
        '## What testers kept\n\n“I drew the route on the train, then filled in the street names on my way home.”\n\nNine of twelve testers used the blank spread before they touched the calendar. Show both pages in the first photo.',
      ],
      [
        'Photo brief',
        '**Window table, 9 am.** Bring the clay and navy proofs, a pencil and the folded street map.\n\n- Shoot the stitched spine up close.\n- Show the open spread next to a hand.\n- Leave room on the left for the shop headline.',
      ],
      [
        'Launch day',
        '## Shop opening\n\n- **09:00** Check the stock count with the bindery.\n- **10:00** Open the shop to beta readers.\n- **11:30** Check the first order on a phone.\n\nKeep five copies aside for replacements.',
      ],
      [
        'Email draft',
        '## You drew the first map\n\nRemember the little paper mock-up we passed around the studio? Your notes made it into the first Northwind planner. The map spread is still blank, just as you asked.\n\nYou get the first pick of clay or navy.',
      ],
    ],
    tasks: [
      [
        'Write the launch brief',
        'You',
        'Done',
        -3,
        'First run of 250. Hold five for replacements and give beta readers early access.',
      ],
      [
        'Review the designs',
        'Sam',
        'Done',
        0,
        'Approved the navy and clay covers. Keep the street map on the inside spread.',
      ],
      [
        'Prepare the press kit',
        'Maya',
        'In progress',
        1,
        'Choose a cover shot and an open spread. Add photo credits and a short studio bio before sharing the folder.',
      ],
      [
        'Send the launch email',
        'You',
        'Backlog',
        3,
        'Check the shop link on a phone. Send the first batch to the twelve beta readers.',
      ],
    ],
    ideas: ['Map spread', 'Window light', 'Clay or navy?'],
    exchange: [
      'I tried both covers by the window. The navy one makes the stitching much easier to see.',
      'Let’s lead with navy. Can we show the map spread in the second shot?',
    ],
    update: 'Use the navy cover for the first image and the open map for the second.',
    request:
      'I’ve added the shot order. Can you check it against the photo brief before I send the press kit?',
  },
  'Plan a trip': {
    name: 'Postcards',
    icon: 'Compass',
    cover: 'Waves',
    title: 'A weekend in Lisbon',
    body: 'Two nights in **Graça**, one roll of film each. Jo arrives after lunch, so we’ll save the river walk for the afternoon.\n\n## The itinerary\n\n- I’ll download the walking map.\n- Jo will check the ferry times.\n- Maya will find a spot for sunset.',
    notes: [
      [
        'Train & stay',
        '**Friday** · Meet under the station clock at 17:40. Seats 21–23 in coach 4.\n\nOur host can leave the keys at the café downstairs. Message her when the train pulls in.',
      ],
      [
        'Saturday on foot',
        '## Graça to the river\n\nBreakfast around the corner at nine. Take the long way down past the tiled houses. Meet Jo at the market at one.\n\nIf the light holds, take the ferry for a view back across the city.',
      ],
      [
        'Packing list',
        '- [x] Passport and tickets\n- [x] Camera batteries\n- [ ] Two rolls of film\n- [ ] Walking shoes\n- [ ] Light raincoat',
      ],
      [
        'Shared costs',
        '**Guesthouse** · €216 paid by Maya, €72 each.\n\n**Train** · Booked individually.\n\nKeep café receipts together. We’ll settle up on the way back.',
      ],
    ],
    tasks: [
      [
        'Book the train',
        'You',
        'Done',
        -6,
        'Coach 4, seats 21–23. Jo has a separate ticket for Saturday.',
      ],
      [
        'Find a guesthouse',
        'Maya',
        'Done',
        -3,
        'Two nights in Graça, €216 total. Ask about leaving bags on Sunday.',
      ],
      [
        'Reserve a table',
        'Jo',
        'In progress',
        0,
        'Three people on Saturday, around eight. Find a place we can walk to from Graça.',
      ],
      ['Pick up film', 'You', 'Backlog', 1, 'Two rolls of 400 speed. The shop shuts at six.'],
      ['Confirm key pickup', 'Maya', 'Backlog', 2, 'Send our train arrival time to the host.'],
    ],
    ideas: ['Sunset ferry', 'Tile patterns', 'Market lunch'],
    exchange: [
      'Our host can keep the bags until four on Sunday. That gives us another morning.',
      'Perfect. I’ll bring the camera on the ferry.',
    ],
    update: 'Leave the bags with our host on Sunday and collect them before four.',
    request:
      'Can you check the return train time? I’d like to leave a full hour to get to the platform.',
  },
  'Organise my life': {
    name: 'Little rituals',
    icon: 'Flower',
    cover: 'Orbit',
    title: 'A calmer week',
    body: 'The evenings that worked last week had **one plan, at most**. This week I’m leaving two of them completely open.\n\n## My plan\n\n- Take a walk at lunchtime.\n- Put the phone away at six.\n- Read a chapter before bed.',
    notes: [
      [
        'Bookshelf',
        '## On the nightstand\n\n**The Blue Castle** · Start chapter seven. Return the library copy before the end of the month.\n\nLeave a pencil inside the back cover for lines worth keeping.',
      ],
      [
        'Kitchen list',
        '## Dinner for two\n\n- [x] Red lentils\n- [ ] Lemons\n- [ ] Fresh bread\n- [ ] Mint\n\nMake enough soup for lunch tomorrow. Freeze one portion.',
      ],
      [
        'Sunday reset',
        'Last Sunday I tried to sort the entire flat. This time, just the kitchen table.\n\n- Clear the letters.\n- Put fresh water in the vase.\n- Leave the sketchbook open.',
      ],
    ],
    tasks: [
      [
        'Plan meals',
        'You',
        'Done',
        -1,
        'Lentil soup on Monday, leftovers the next day. Leave Thursday free.',
      ],
      [
        'Buy groceries',
        'You',
        'In progress',
        0,
        'Check the kitchen list before leaving. The lentils are already in the cupboard.',
      ],
      [
        'Water the herbs',
        'You',
        'Backlog',
        2,
        'Check the mint on the sill. The rosemary usually needs less.',
      ],
      ['Call a friend', 'You', 'Backlog', 3, 'Catch up with Maya about the library walk.'],
    ],
    ideas: ['Quiet dinner', 'No screens', 'Library walk'],
    exchange: [
      'I’m walking past the library after work. Want to meet by the steps?',
      'Yes, a short walk would be lovely. I’ll bring the book I borrowed.',
    ],
    update: 'Meet on the library steps after work. Take the short route through the park.',
    request: 'Does six work for our walk? I can return your book if you’re running late.',
  },
};

export function sample(project: Project): Space {
  const { name, icon, cover, title, body, notes, tasks, ideas, exchange } = samples[project];
  return {
    name,
    icon,
    cover,
    view: 'Write',
    active: 'root',
    pages: [
      { id: 'root', title, body, parent: null },
      ...notes.map(([label, text]) => ({ id: newId(), title: label, body: text, parent: 'root' })),
    ],
    tasks: tasks.map(([label, owner, stage, offset, details]) => ({
      ...task(label, offset, stage),
      owner,
      details,
    })),
    stickies: ideas.map((text, i) => ({
      id: String(i),
      text,
      x: [24, 69, 44][i] ?? 50,
      y: [23, 38, 76][i] ?? 50,
    })),
    lines: [['0', '1']],
    paths: [],
    positions: {},
    discussions: [
      {
        pageId: 'root',
        comments: [
          { author: 'Maya', body: exchange[0] },
          { author: 'You', body: exchange[1] },
        ],
      },
    ],
  };
}
type Change = (value: Space) => Partial<Space>;
export function jump(id: string): void {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
}
export function titleOf(page: Page): string {
  return page.title.trim() || 'Untitled';
}
export function pageTree(pages: Page[]): { page: Page; depth: number }[] {
  const result: { page: Page; depth: number }[] = [];
  const children = new Map<string | null, Page[]>();
  for (const page of pages) children.set(page.parent, [...(children.get(page.parent) ?? []), page]);
  function visit(parent: string | null, depth: number): void {
    for (const page of children.get(parent) ?? []) {
      result.push({ page, depth });
      visit(page.id, depth + 1);
    }
  }
  visit(null, 0);
  return result;
}

export function selectedItem<T extends { id: string }>(items: readonly T[], id: string): T {
  const selected = items.find((item) => item.id === id) ?? items[0];
  if (!selected) throw new Error('Missing sample item');
  return selected;
}

function useModel(theme: Theme) {
  const undo = useUndo();
  const [project, select] = useState<Project>('Launch a product');
  const [all, setAll] = useState(() => ({
    'Launch a product': sample('Launch a product'),
    'Plan a trip': sample('Plan a trip'),
    'Organise my life': sample('Organise my life'),
  }));
  const [friend, setFriend] = useState<Friend>(companions[0]);
  const [dialog, setDialog] = useState<'companion' | 'design' | 'search' | null>(null);
  const [taskId, inspect] = useState<string | null>(null);
  const [gallery, setGallery] = useState(false);
  const space = all[project];
  const page = selectedItem(space.pages, space.active);
  function change(delta: Change): void {
    setAll((old) => ({ ...old, [project]: { ...old[project], ...delta(old[project]) } }));
  }
  function act(message: string, apply: Change, revert: Change): void {
    change(apply);
    undo.push(message, () => {
      select(project);
      change(revert);
    });
  }
  function continueDemo(): void {
    try {
      saveDemoProject({ ...space, friend });
      globalThis.location.assign('/demo?from=homepage');
    } catch {
      undo.notify('This tab couldn’t transfer the project. Download a copy to keep your work.');
    }
  }
  function open(view: View, active = page.id): void {
    setGallery(false);
    change(() => ({ view, active }));
  }
  function updateTask(item: Task, delta: Partial<Pick<Task, 'stage' | 'due'>>): void {
    const patch =
      (value: Partial<Task>): Change =>
      (s) => ({ tasks: s.tasks.map((t) => (t.id === item.id ? { ...t, ...value } : t)) });
    const label = delta.stage === 'Done' ? 'Completed' : 'Moved';
    act(
      `${label} “${item.title}”${delta.stage === 'Done' ? '' : ` to ${delta.stage ?? delta.due ?? item.due}`}`,
      patch(delta),
      patch(delta.stage ? { stage: item.stage } : { due: item.due }),
    );
  }
  function addPage(title: string, body = ''): void {
    const added = { title, body, id: newId(), parent: page.id };
    act(
      `Added “${title || 'Untitled'}” under ${titleOf(page)}`,
      (s) => ({ pages: [...s.pages, added], active: added.id, view: 'Write' }),
      (s) => ({
        pages: s.pages
          .filter((p) => p.id !== added.id)
          .map((p) => (p.parent === added.id ? { ...p, parent: page.id } : p)),
        discussions: s.discussions.filter((d) => d.pageId !== added.id),
        ...(s.active === added.id ? { active: page.id } : {}),
      }),
    );
    setGallery(false);
    requestAnimationFrame(() => document.getElementById('sample-title')?.focus());
  }
  function editPage(delta: Partial<Pick<Page, 'title' | 'body'>>): void {
    change((s) => ({ pages: s.pages.map((p) => (p.id === page.id ? { ...p, ...delta } : p)) }));
  }
  return {
    space,
    inspect,
    inspected: space.tasks.find((t) => t.id === taskId),
    project,
    select,
    friend,
    setFriend,
    theme,
    dialog,
    setDialog,
    gallery,
    setGallery,
    page,
    change,
    act,
    open,
    continueDemo,
    updateTask,
    addPage,
    editPage,
  };
}
const Context = createContext<ReturnType<typeof useModel> | null>(null);
export function useWorkspace(): ReturnType<typeof useModel> {
  const model = use(Context);
  if (!model) throw new Error('Homepage workspace is missing');
  return model;
}
export function WorkspaceProvider({
  children,
  theme,
}: {
  children: ReactNode;
  theme: Theme;
}): ReactNode {
  const model = useModel(theme);
  return (
    <Context value={model}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center px-3 [&>*]:pointer-events-auto">
        <StatusLine />
      </div>
    </Context>
  );
}
