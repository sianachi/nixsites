import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { navigation } from '@nix/api-client';
import { summarizeBoard } from '../../pages/homebase-board';
import { aView } from '@nix/web-collections/testing/view-fixture';
import { prepareHealthyAdmission } from '@nix/web-foundation/testing/render-with-router';
import { recentItems, recordRecentItem } from '@nix/web-foundation/lib/recent-items';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { hiddenItemsKey, writeHiddenItems } from '@nix/web-foundation/lib/view-hidden-items';
import { isoWeek } from '../../pages/homebase';
import { openWorkspacePanel } from '../workspaces/workspace-menu';
import { App } from '../../app';
import { STUB_WORKSPACE, item, stubCoreApi } from '@nix/web-foundation/testing/api-stub';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';
import { renderAt, signedIn } from '@nix/web-editor/testing/render-with-router';

const ROADMAP = item({ id: '3a3a3a3a-3333-4333-8333-3a3a3a3a3a3a', title: 'Roadmap' });
const HOME = `/w/${STUB_WORKSPACE.id}`;
const hiddenKey = hiddenItemsKey('test-subject', STUB_WORKSPACE.id);
const project = item({
  id: '4c4c4c4c-4444-4444-8444-4c4c4c4c4c4c',
  title: 'Studio launch',
  hasChildren: true,
});
const stage = {
  key: 'stage',
  label: 'Stage',
  type: 'select',
  options: ['Planned', 'Done'],
  required: false,
};
const board = aView({ id: 'launch-status', name: 'By stage', kind: 'board', groupBy: stage.key });
const done = item({
  id: '5d5d5d5d-5555-4555-8555-5d5d5d5d5d5d',
  title: 'Plan shoot',
  parentId: project.id,
  properties: { stage: 'Done' },
});
const planned = item({
  id: '6e6e6e6e-6666-4666-8666-6e6e6e6e6e6e',
  title: 'Proofread article',
  parentId: project.id,
  properties: { stage: 'Planned' },
});
function studio(): void {
  stubCoreApi({
    items: [project, done, planned, ROADMAP],
    views: {
      [project.id]: { views: [aView({ id: 'list', name: 'List' }), board], default: 'list' },
    },
    schemas: { [project.id]: { properties: [stage], declared: [stage], inherit: true } },
  });
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  signedIn();
  writeHiddenItems(hiddenKey, []);
});

describe('Homebase', () => {
  it('returns to the actual saved board and calculates progress from its cards', async () => {
    const user = userEvent.setup();
    studio();
    renderAt(<App />, `${HOME}?item=${project.id}&view=${board.id}`);
    const views = within(await screen.findByRole('navigation', { name: 'Views' }));
    expect(await views.findByRole('button', { name: 'By stage' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(screen.getByRole('link', { name: 'Homebase' }));
    const resume = await screen.findByRole('button', {
      name: /continue.*studio launch.*board.*1 of 2 tasks done/i,
    });
    expect(recentItems(STUB_WORKSPACE.id)[0]).toMatchObject({
      viewId: board.id,
      viewKind: 'board',
    });
    await user.click(resume);
    const restored = within(await screen.findByRole('navigation', { name: 'Views' }));
    expect(await restored.findByRole('button', { name: 'By stage' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('excludes hidden items from history, card titles and progress', async () => {
    studio();
    await prepareHealthyAdmission();
    recordRecentItem(STUB_WORKSPACE.id, project.id, project.title, board.id, board.kind);
    recordRecentItem(STUB_WORKSPACE.id, ROADMAP.id, ROADMAP.title);
    writeHiddenItems(hiddenKey, [ROADMAP.id, done.id]);
    renderAt(<App />, HOME);
    const resume = await screen.findByRole('button', {
      name: /continue.*studio launch.*0 of 1 task done/i,
    });
    expect(resume).toHaveTextContent(planned.title);
    expect(resume).not.toHaveTextContent(done.title);
    expect(screen.queryByText(ROADMAP.title)).not.toBeInTheDocument();
  });

  it('omits the miniature and totals for partial, filtered, unavailable and protected boards', () => {
    const initial = {
      item: project,
      lock: { locked: false, unlockedUntil: null, lockItemId: null, selfLocked: false },
      children: { items: [planned, done], nextCursor: null },
      views: { views: [board], default: board.id, unrenderable: [] },
      schema: { properties: [stage], declared: [stage], inherit: true },
      backlinks: { count: 0, truncated: false },
      comments: null,
      commentsDeferred: true,
    };
    const summary = (data: unknown) =>
      summarizeBoard(navigation.openItem(project.id).schema.parse(data), board.id, new Set());
    expect(summary(initial)?.progress).toBe('1 of 2 tasks done');
    expect(
      summary({ ...initial, children: { ...initial.children, nextCursor: 'next' } }),
    ).toBeNull();
    expect(
      summary({ ...initial, views: { ...initial.views, unrenderable: [board.id] } }),
    ).toBeNull();
    expect(
      summary({
        ...initial,
        views: {
          ...initial.views,
          views: [
            { ...board, filters: [{ property: stage.key, operator: 'equals', value: 'Done' }] },
          ],
        },
      }),
    ).toBeNull();
    expect(
      summary({
        ...initial,
        lock: { ...initial.lock, locked: true, lockItemId: project.id, selfLocked: true },
        children: null,
        schema: null,
        views: null,
        backlinks: null,
        commentsDeferred: false,
      }),
    ).toBeNull();
  });

  it('keeps the greeting private and omits unavailable daily notes in a fresh workspace', async () => {
    useSessionStore.setState({
      profile: { subject: 'test-subject', name: 'ada@example.test', email: 'ada@example.test' },
    });
    stubCoreApi({ workspaces: [{ ...STUB_WORKSPACE, canUseDailyNotes: false }] });
    renderAt(<App />, HOME);
    const start = await screen.findByRole('region', { name: 'Start something' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Good (morning|afternoon|evening)$/,
    );
    expect(within(start).queryByRole('link', { name: /today's note/i })).toBeNull();
    expect(within(start).queryByRole('button', { name: /continue/i })).toBeNull();
    expect(screen.getByText('Notes you open show up here.')).toBeVisible();
  });

  it('uses the local ISO week at New Year', () => {
    expect(isoWeek(new Date(2021, 0, 1))).toBe(53);
    expect(isoWeek(new Date(2021, 0, 4))).toBe(1);
    expect(isoWeek(new Date(2024, 11, 30))).toBe(1);
  });

  it('greets, offers the start actions and lists what was opened last', async () => {
    stubCoreApi({ items: [ROADMAP] });
    renderAt(<App />, `${HOME}?item=${ROADMAP.id}`);
    expect(await screen.findByRole('textbox', { name: 'Note title' })).toHaveValue('Roadmap');
    await userEvent.click(screen.getByRole('link', { name: 'Homebase' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /good (morning|afternoon|evening)/i }),
    ).toBeVisible();
    const start = screen.getByRole('region', { name: 'Start something' });
    expect(within(start).getByRole('button', { name: /new note/i })).toBeInTheDocument();
    expect(within(start).getByRole('button', { name: /continue.*roadmap/i })).toBeInTheDocument();
    expect(within(start).getByRole('link', { name: /today's note/i })).toHaveAttribute(
      'href',
      `${HOME}/daily`,
    );
    expect(within(start).getByRole('link', { name: /my day/i })).toHaveAttribute(
      'href',
      `${HOME}/my-day`,
    );
    const more = screen.getByRole('region', { name: 'More' });
    expect(
      within(more).getByRole('button', { name: /new list, board or tracker/i }),
    ).toBeInTheDocument();
    expect(within(more).getByRole('link', { name: /calendar/i })).toHaveAttribute(
      'href',
      `${HOME}/calendar`,
    );
    expect(within(more).getByRole('link', { name: /templates/i })).toHaveAttribute(
      'href',
      `${HOME}/templates`,
    );
    expect(within(more).queryByRole('link', { name: /automations/i })).not.toBeInTheDocument();
    expect(within(more).getByRole('link', { name: /settings/i })).toHaveAttribute(
      'href',
      `${HOME}/settings`,
    );
    expect(screen.queryByRole('group', { name: 'Homebase layout' })).not.toBeInTheDocument();

    await userEvent.click(within(more).getByRole('button', { name: /^import/i }));
    expect(await screen.findByRole('dialog', { name: /import/i })).toBeVisible();

    await userEvent.click(within(start).getByRole('button', { name: /continue.*roadmap/i }));
    expect(await screen.findByRole('textbox', { name: 'Note title' })).toHaveValue('Roadmap');
  });

  it('creates and opens a note, and offers the structured recipes', async () => {
    stubCoreApi();
    renderAt(<App />, HOME);

    const start = await screen.findByRole('region', { name: 'Start something' });
    const more = screen.getByRole('region', { name: 'More' });
    await userEvent.click(
      within(more).getByRole('button', { name: /new list, board or tracker/i }),
    );
    expect(await screen.findByRole('dialog', { name: 'New list, board or tracker' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /^close$/i }));

    await userEvent.click(within(start).getByRole('button', { name: /new note/i }));
    expect(await screen.findByRole('textbox', { name: 'Note title' })).toHaveValue('Untitled note');
    // Scoped to the undo bar: the opened note's toolbar has its own text Undo.
    const created = await screen.findByText('Created "Untitled note"');
    const bar = created.closest<HTMLElement>('[role="status"]');
    if (bar === null) throw new Error('The undo bar is missing.');
    expect(within(bar).getByRole('button', { name: 'Undo' })).toBeVisible();
  });

  it('opens the existing Explorer and searches even unexpanded folders', async () => {
    const user = userEvent.setup();
    localStorage.setItem('nix.sidebar', 'collapsed');
    const projects = item({
      id: '4b4b4b4b-4444-4444-8444-4b4b4b4b4b4b',
      title: 'Projects',
      hasChildren: true,
    });
    const launch = item({
      id: '5c5c5c5c-5555-4555-8555-5c5c5c5c5c5c',
      title: 'Launch plan',
      parentId: projects.id,
    });
    const budget = item({
      id: '6d6d6d6d-6666-4666-8666-6d6d6d6d6d6d',
      title: 'Budget',
      parentId: projects.id,
    });
    stubCoreApi({ items: [ROADMAP, projects, launch, budget] });
    renderAt(<App />, HOME);

    const explore = await screen.findByRole('button', { name: 'Show the Explorer' });
    expect(screen.queryByRole('complementary', { name: 'Explorer' })).not.toBeInTheDocument();
    await user.click(explore);
    const explorer = within(await screen.findByRole('complementary', { name: 'Explorer' }));
    expect(explorer.getByRole('button', { name: 'Roadmap' })).toBeVisible();
    expect(explorer.queryByRole('button', { name: 'Launch plan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Explore' })).not.toBeInTheDocument();

    const search = explorer.getByRole('searchbox', { name: 'Search Explorer' });
    await user.type(search, 'bud');
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(explorer.getByRole('button', { name: 'Projects' })).toBeVisible();
    await user.type(search, 'laun');
    const results = within(await explorer.findByRole('list', { name: 'Explorer search results' }));
    expect(results.queryByRole('button', { name: 'Budget' })).not.toBeInTheDocument();
    await user.click(results.getByRole('button', { name: 'Launch plan' }));
    expect(await screen.findByRole('textbox', { name: 'Note title' })).toHaveValue('Launch plan');
  });

  it('opens My Day from the primary Homebase actions', async () => {
    stubCoreApi();
    renderAt(<App />, HOME);
    const start = await screen.findByRole('region', { name: 'Start something' });
    await userEvent.click(within(start).getByRole('link', { name: /my day/i }));
    expect(await screen.findByRole('heading', { name: 'My Day', level: 1 })).toBeVisible();
  });

  it('opens the directory through the workspace switcher', async () => {
    stubCoreApi();
    renderAt(<App />, HOME);

    await openWorkspacePanel(userEvent.setup());

    expect(await screen.findByRole('dialog', { name: 'Workspaces' })).toBeVisible();
  });
});
