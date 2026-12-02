import { describe, expect, it } from 'vitest';

import {
  type Fixture,
  type FixtureItem,
  fixtureId,
  fixtureItems,
  fixtureRequest,
  fixtureSource,
} from '../fixture.test-helper';
import { computeView } from '../index';
import { dailyRootIds } from '../daily-note-ids';

// Cases Core cannot be seeded into through its API (unreadable rules, withheld locked metadata,
// absent query parameters), so they are not golden fixtures.
const container: FixtureItem = {
  key: 'cal',
  parent: null,
  type: 'page',
  title: 'Tasks',
  views: { views: [{ id: 'c', name: 'Cal', kind: 'calendar', dateProperty: 'due_date' }] },
};

function read(items: FixtureItem[], query: string, edit?: (fixture: Fixture) => void) {
  const fixture: Fixture = {
    name: 'case',
    now: '2026-03-01T00:00:00Z',
    items,
    request: { method: 'GET', path: `/api/v1/workspaces/{workspace}/calendar${query}` },
    expected: { status: 200, body: null },
  };
  edit?.(fixture);
  return computeView(fixtureSource(fixture), fixtureRequest(fixture));
}

const window = '?from=2026-03-01&to=2026-03-31';
const child = (key: string, extra: Partial<FixtureItem>): FixtureItem => ({
  key,
  parent: 'cal',
  type: 'page',
  title: key,
  ...extra,
});

describe('workspace calendar edge cases', () => {
  it('refuses a missing bound as Core does', async () => {
    expect(await read([container], '?from=2026-03-01')).toMatchObject({
      status: 400,
      code: 'calendar.invalid_window',
      detail: "Both 'from' and 'to' are required, as yyyy-MM-dd.",
    });
  });

  it('cannot tell an empty workspace from one that is not synced', async () => {
    expect(await read([], window)).toBeNull();
  });

  it('returns an empty calendar when the workspace snapshot is complete', async () => {
    const fixture: Fixture = {
      name: 'empty calendar',
      now: '2026-03-01T00:00:00Z',
      items: [],
      request: { method: 'GET', path: `/api/v1/workspaces/{workspace}/calendar${window}` },
      expected: { status: 200, body: null },
    };
    const source = { ...fixtureSource(fixture), workspaceComplete: () => Promise.resolve(true) };
    expect(await computeView(source, fixtureRequest(fixture))).toMatchObject({
      status: 200,
      body: { entries: [], unplaceable: [] },
    });
  });

  it('reports a rule this build cannot read', async () => {
    const answer = await read(
      [
        container,
        child('bad', {
          properties: { due_date: '2026-03-02' },
          recurrence: { freq: 'daily', interval: 1, weekdays: ['mo'] },
        }),
      ],
      window,
    );
    expect(answer).toMatchObject({
      status: 200,
      body: { unplaceable: [{ reason: 'unreadable_rule' }], entries: [{ generated: false }] },
    });
  });

  it('answers null rather than guess at a locked container with children', async () => {
    const fixture: Fixture = {
      name: 'locked',
      now: '2026-03-01T00:00:00Z',
      items: [container, child('kid', { properties: { due_date: '2026-03-02' } })],
      request: { method: 'GET', path: `/api/v1/workspaces/{workspace}/calendar${window}` },
      expected: { status: 200, body: null },
    };
    const items = fixtureItems(fixture).map((item) => ({
      ...item,
      locked: item.parentId === null,
    }));
    const source = { ...fixtureSource(fixture), workspaceItems: () => Promise.resolve(items) };
    expect(await computeView(source, fixtureRequest(fixture))).toBeNull();
  });

  it('ignores a daily marker outside the provisioned roots even without settings', async () => {
    expect(
      await read([container, child('day', { properties: { $daily: '2026-03-05' } })], window),
    ).toMatchObject({ status: 200, body: { entries: [] } });
  });

  it('includes genuine daily notes only when enabled and gives a normal calendar placement precedence', async () => {
    const fixture: Fixture = {
      name: 'daily calendar',
      now: '2026-03-01T00:00:00Z',
      items: [
        { key: 'root', parent: null, type: 'note', title: 'Daily notes' },
        { ...container, parent: 'root' },
        child('plain', { properties: { $daily: '2026-03-05' } }),
        child('both', { properties: { $daily: '2026-03-05', due_date: '2026-03-06' } }),
      ],
      request: { method: 'GET', path: `/api/v1/workspaces/{workspace}/calendar${window}` },
      expected: { status: 200, body: null },
    };
    const [root] = await dailyRootIds(fixtureId('workspace'));
    if (!root) throw new Error('Missing root');
    const items = fixtureItems(fixture).map((item) => ({
      ...item,
      id: item.id === fixtureId('root') ? root : item.id,
      parentId: item.parentId === fixtureId('root') ? root : item.parentId,
    }));
    const check = (setting: boolean | undefined) =>
      computeView(
        {
          ...fixtureSource(fixture),
          workspaceItems: () => Promise.resolve(items),
          dailyNotesOnCalendar: () => Promise.resolve(setting),
        },
        fixtureRequest(fixture),
      );
    expect(await check(undefined)).toBeNull();
    const normal = { itemId: fixtureId('both'), dateProperty: 'due_date', value: '2026-03-06' };
    expect(await check(false)).toMatchObject({ status: 200, body: { entries: [normal] } });
    expect(await check(true)).toMatchObject({
      status: 200,
      body: {
        entries: [
          {
            itemId: fixtureId('plain'),
            containerId: fixtureId('cal'),
            dateProperty: '$daily',
            value: '2026-03-05',
          },
          normal,
        ],
      },
    });
  });
});
