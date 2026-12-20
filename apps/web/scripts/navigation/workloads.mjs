import assert from 'node:assert/strict';
import {
  callOperation,
  operationById,
  pets,
  uiSettings,
  workspaceArrangement,
  workspaceQuery,
  notifications,
} from '@nix/api-client';

// HTTP/1.1 on the loopback origin has a finite number of browser sockets.
// Cap fan-out per signed-in user when reproducing an existing parallel walk.
async function mapWithLimit(ids, limit, action) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < ids.length) {
      const index = cursor++;
      results[index] = await action(ids[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, ids.length) }, worker));
  return results;
}

// All setup and route load is part of the development-only nixctl command.
// A scenario receives its own CLI client with a real synthetic browser session.
export function workload(name, client, fixture, target) {
  const { baseline } = target;
  const ws = fixture.Atlas.ws;
  function read(operation, path = {}, query = {}) {
    assert.equal(operationById(operation)?.method, 'GET');
    return callOperation(client, operation, { path, query }, AbortSignal.timeout(15000));
  }
  switch (name) {
    case 'day': {
      const { workspaceId, tasks, habits } = fixture.day;
      const today = '2026-12-20';
      const path = { workspaceId };
      return async () => {
        const day = !baseline
          ? await read('GetMyDay', path, {
              date: today,
              timeZone: 'UTC',
              widgets: 'habits,schedule,tasks',
            })
          : await Promise.all([
              client.execute(
                workspaceQuery.runWorkspaceQuery(workspaceId, {
                  today,
                  limit: 500,
                  filters: [
                    { property: '$done', operator: 'equals', value: 'false' },
                    {
                      property: null,
                      operator: null,
                      value: null,
                      any: [
                        { property: 'due_date', operator: 'before', value: 'today' },
                        { property: 'due_date', operator: 'on', value: 'today' },
                      ],
                    },
                  ],
                  sort: { property: 'due_date' },
                }),
              ),
              client.execute(
                workspaceQuery.runWorkspaceQuery(workspaceId, {
                  today,
                  limit: 500,
                  filters: [{ property: '$habit', operator: 'equals', value: 'true' }],
                }),
              ),
              read('GetWorkspaceCalendar', path, { from: today, to: today }),
            ]).then(([tasks, habits, schedule]) => ({ tasks, habits, schedule }));
        assert.deepEqual(day.tasks.results.map((row) => row.id).sort(), [...tasks].sort());
        assert.deepEqual(day.habits.results.map((row) => row.id).sort(), [...habits].sort());
        assert.equal(day.schedule.entries.length, 0);
        const range = { from: '2026-12-11', to: '2026-12-22' };
        const trackers = !baseline
          ? (await read('GetHabitTrackers', path, { ...range, ids: habits.join(',') })).entries.map(
              (row) => row.tracker,
            )
          : await mapWithLimit(habits, 6, (itemId) => read('GetHabitTracker', { itemId }, range));
        assert.deepEqual(
          trackers.map((row) => row.habitId),
          habits,
        );
        return [
          day.tasks.results.length,
          day.habits.results.length,
          day.schedule.entries.length,
          trackers.length,
        ];
      };
    }
    case 'thread': {
      const { workspaceId, flat50 } = fixture.special;
      return async () => {
        const path = { itemId: flat50.root };
        if (!baseline) {
          const result = await read('GetMessageThread', path);
          assert.equal(result.root.id, flat50.root);
          assert.equal(result.older, false);
          assert.equal(result.turns.length, 0);
          const ids = result.replies.map((row) => row.id);
          assert.deepEqual(ids, flat50.replies);
          return ids;
        }
        const root = await read('GetItem', path);
        const parent = await read('GetItem', { itemId: root.parentId });
        assert.equal(parent.type, 'note');
        const children = async (parentId) => {
          const { items, nextCursor } = await read(
            'ListItems',
            { workspaceId },
            { parentId, limit: 100 },
          );
          assert.equal(nextCursor, null);
          return items.filter((row) => row.type === 'message');
        };
        const rows = await children(root.id);
        const rest = await mapWithLimit(
          rows.map((row) => row.id),
          6,
          children,
        );
        assert.ok(rest.every((chunk) => !chunk.length));
        const ids = rows
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
          .map((row) => row.id);
        assert.deepEqual(ids, flat50.replies);
        return ids;
      };
    }
    case 'path': {
      const { workspaceId, depth10 } = fixture.special;
      const chain = depth10.slice(0, 16);
      const itemId = chain.at(-1);
      return async () => {
        let found = [],
          siblings = [];
        if (!baseline) {
          let cursor;
          do {
            const page = await read('GetItemPath', { itemId }, { cursor });
            found = page.path.map((row) => row.id);
            siblings.push(...page.siblings);
            cursor = page.nextCursor;
          } while (cursor);
        } else {
          let next = itemId;
          while (next && found.length < 32) {
            const item = await read('GetItem', { itemId: next });
            found.unshift(item.id);
            next = item.parentId;
          }
          siblings = (
            await mapWithLimit(found.slice(0, -1).reverse(), 4, async (parentId) => {
              const page = await read('ListItems', { workspaceId }, { parentId, limit: 200 });
              assert.equal(page.nextCursor, null);
              return page.items;
            })
          ).flat();
        }
        assert.deepEqual(found, chain);
        assert.equal(siblings.length, 15 + 3 * 10);
        return siblings.map((row) => row.id);
      };
    }
    case 'habits': {
      const { workspaceId, habits } = fixture.special;
      const ids = habits.slice(0, 50);
      const range = { from: '2026-12-01', to: '2026-12-30' };
      return async () => {
        const values = !baseline
          ? (
              await read('GetHabitTrackers', { workspaceId }, { ids: ids.join(','), ...range })
            ).entries.map((row) => row.tracker)
          : await mapWithLimit(ids, 6, (itemId) => read('GetHabitTracker', { itemId }, range));
        assert.deepEqual(
          values.map((row) => row.habitId),
          ids,
        );
        assert.ok(values.every((row) => row.occurrences.length === 30));
        return values.map((row) => [
          row.habitId,
          row.progress.completed,
          row.progress.currentStreak,
        ]);
      };
    }
    case 'hidden': {
      const { workspaceId, pages } = fixture.special;
      const ids = pages.children.slice(0, 50);
      return async () => {
        const values = !baseline
          ? (await read('GetHiddenItemTitles', { workspaceId }, { ids: ids.join(',') })).entries
          : await mapWithLimit(ids, 4, (itemId) => read('GetItem', { itemId }));
        assert.deepEqual(
          values.map((row) => row.id),
          ids,
        );
        assert.ok(values.every((row, i) => row.title === 'Row 201-' + (i + 1)));
        return values.map((row) => row.title);
      };
    }
    case 'account': {
      const resources = [
        pets.settings(),
        uiSettings.settings(),
        workspaceArrangement.arrangement(),
        notifications.list(),
      ];
      let previous;
      return async () => {
        // Initial mount followed by two workspace switches. The account owner
        // stays alive for interface settings and the inbox.
        const values = await Promise.all(
          resources.map((resource, i) => {
            if (previous && !baseline && (i === 1 || i === 3)) return previous[i];
            return client.query(resource, {
              forceRefresh: baseline,
              signal: AbortSignal.timeout(10000),
            });
          }),
        );
        assert.ok(values.every((r) => Number.isSafeInteger(r.revision)));
        if (previous) assert.deepEqual(values, previous);
        previous = values;
        return values.map((v) => v.revision);
      };
    }
    case 'workspace':
    case 'launch': {
      const workspaceId = ws;
      const loadSpace = async () => {
        if (!baseline) return read('GetWorkspaceOpen', { workspaceId });
        const [roots, templates, runs] = await Promise.all([
          read('ListItems', { workspaceId }, { limit: 200 }),
          read('ListTemplates', { workspaceId }),
          read('ListWorkspacePetRuns', { workspaceId }),
        ]);
        return { roots, templates, petRunsDisabled: !runs.enabled };
      };
      const loadStart = async () => {
        if (!baseline) return read('GetAppBootstrap', {}, { workspaceId });
        const workspaces = await read('ListWorkspaces');
        const [
          principal,
          bookmarks,
          inbox,
          uiSettings,
          petSettings,
          arrangement,
          initialWorkspace,
        ] = await Promise.all([
          read('GetCurrentPrincipal'),
          read('GetBookmarks'),
          read('ListNotifications'),
          read('GetUiSettings'),
          read('GetPetSettings'),
          read('GetWorkspaceArrangement'),
          loadSpace(),
        ]);
        return {
          principal,
          workspaces,
          bookmarks,
          inbox,
          uiSettings,
          petSettings,
          arrangement,
          initialWorkspace,
        };
      };
      return async () => {
        const app = name === 'launch' ? await loadStart() : null;
        const current = app ? app.initialWorkspace : await loadSpace();
        assert.equal(current.roots.items.length, 12);
        assert.ok(current.petRunsDisabled && current.templates);
        assert.ok(current.roots.items.some((r) => r.id === fixture.Atlas.Landing));
        if (app) {
          assert.ok(
            app.principal.id &&
              app.bookmarks &&
              app.inbox &&
              app.uiSettings &&
              app.petSettings &&
              app.arrangement,
          );
          assert.ok(app.workspaces.items.some((w) => w.id === ws));
        }
        return current.roots.items.map((row) => row.id);
      };
    }
    case 'note':
    case 'sheet': {
      const itemId = name === 'note' ? fixture.Atlas.Brief : fixture.Atlas.Roadmap;
      const item = { itemId };
      return async () => {
        let row, children;
        if (!baseline) {
          const page = await read('GetItemOpen', item);
          row = page.item;
          children = page.children;
          assert.ok(page.lock && page.schema && page.views);
        } else {
          [row, children] = await Promise.all([
            read('GetItem', item),
            read('ListItems', { workspaceId: ws }, { parentId: itemId, limit: 200 }),
            read('GetItemLock', item),
            read('GetBacklinks', item),
            read('GetEffectiveSchema', item),
            read('GetContainerViews', item),
            read('ListComments', item),
          ]);
        }
        assert.equal(row.id, itemId);
        assert.equal(children.items.length, name === 'note' ? 0 : 64);
        return [row.id, ...children.items.map((c) => c.id)];
      };
    }
    default:
      throw Error('Unknown scenario ' + name);
  }
}
