import fs from 'node:fs';
import assert from 'node:assert/strict';
import { callOperation } from '@nix/api-client';
import { cliSession } from './pressure.mjs';

// Only the two disposable seed databases accept setup writes. Clone a stopped
// seed for each build so none of these fixtures changes the scored journey.
export async function special(target) {
  const { key, db } = target;
  assert.ok(key === 'special' || key === 'boundaries');
  assert.equal(db, 'nav_' + key);
  assert.ok(!fs.existsSync(key + '.ready'));
  const large = key === 'boundaries';
  const source = large ? JSON.parse(fs.readFileSync('special.json', 'utf8')) : {};
  const { client } = await cliSession(target);
  const log = key + '-seed.jsonl';
  const saved = new Map(
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [],
  );
  const call = (name, path, body, query) =>
    callOperation(client, name, { path, body, query }, AbortSignal.timeout(30000));
  const step = async (label, create) => {
    if (saved.has(label)) return saved.get(label);
    const value = (await create()) ?? true;
    fs.appendFileSync(log, JSON.stringify([label, value]) + '\n');
    saved.set(label, value);
    if (saved.size % 100 === 0) console.log(key, saved.size, 'operations complete');
    return value;
  };
  const id = async (promise) => {
    const row = await promise;
    assert.ok(row.id);
    return row.id;
  };
  const workspaceId =
    source.workspaceId ??
    (await step('workspace', () =>
      id(call('CreateWorkspace', {}, { name: 'Navigation Examples' })),
    ));
  const item = (title, parentId = null) =>
    step('item/' + title, () =>
      id(
        call(
          'CreateItem',
          { workspaceId },
          {
            type: 'note',
            title,
            parentId,
            properties: {},
            idempotencyKey:
              (large ? 'b' : 'a') +
              'd002220-0000-4000-8000-' +
              String(saved.size + 1).padStart(12, '0'),
          },
        ),
      ),
    );
  const range = async (count, create) => {
    const results = [];
    for (let i = 1; i <= count; i++) results.push(await create(i));
    return results;
  };
  const message = (parent, text) =>
    step('post/' + text, async () => {
      const result = await call('PostMessage', { itemId: parent }, { text, to: [] });
      assert.ok(result.message.id);
      return result.message.id;
    });
  const thread = async (parent, n, deep = false) => {
    const prefix = (deep ? 'Nested ' : 'Flat ') + n;
    const root = await message(parent, prefix + ' root');
    let last = root;
    const replies = await range(n, async (i) => {
      last = await message(deep ? last : root, prefix + ' reply ' + i);
      return last;
    });
    return { root, replies };
  };
  const fixture = { ...source, workspaceId };
  const pages = async (n) => {
    const parent = await item('Page ' + n);
    const children = await range(n, (i) => item('Row ' + n + '-' + i, parent));
    const check = await call('ListItems', { workspaceId }, undefined, {
      parentId: parent,
      limit: 200,
    });
    assert.equal(check.items.length, Math.min(200, n));
    assert.equal(!!check.nextCursor, n > 200);
    return { parent, children };
  };
  if (large) {
    fixture.large = await pages(4001);
    fixture.limit = await thread(fixture.messages, 3001);
    fixture.longChain = await thread(fixture.messages, 51, true);
  } else {
    fixture.pages = await pages(201);
    fixture.empty = await pages(0);
    for (const n of [0, 1, 129]) {
      const itemId = await item('Comments ' + n);
      await step('settings/' + n, async () => {
        const result = await call(
          'SetItemSettings',
          { itemId },
          {
            comments: n !== 0,
            reviewStates: null,
            suggesting: null,
            fullWidth: null,
            hideChildren: null,
          },
        );
        assert.equal(result.settings.comments, n !== 0);
        return true;
      });
      await range(n, (i) =>
        step('comment/' + n + '/' + i, () =>
          id(
            call(
              'AddComment',
              { itemId },
              {
                body: 'Example comment ' + i,
                mentionIds: [],
                anchor: { quote: 'marker ' + i, start: null, end: null },
              },
            ),
          ),
        ),
      );
      fixture['comments' + n] = itemId;
    }
    fixture.locked = await item('Protected');
    fixture.underLock = await item('Nested protected', fixture.locked);
    await step('lock', async () => {
      await call(
        'SetItemLock',
        { itemId: fixture.locked },
        { password: 'Test only synthetic lock 5932', currentPassword: null },
      );
      return true;
    });
    fixture.holders = {};
    fixture.habits = [];
    for (const n of [1, 9, 40, 50]) {
      const parent = await item('Habits ' + n);
      fixture.holders[n] = parent;
      for (let j = 1; j <= n; j++) {
        const i = fixture.habits.length + 1;
        const itemId = await item('Habit ' + i, parent);
        await step('config/' + i, async () => {
          const result = await call(
            'SetHabitSettings',
            { itemId },
            {
              frequency: 'daily',
              weekdays: [],
              timezone: ['UTC', 'America/New_York', 'Asia/Tokyo', 'Europe/Berlin'][i % 4],
              startDate: '2024-01-01',
              target: 1,
              unit: 'times',
            },
          );
          return result.habitId;
        });
        if (i % 3 !== 0)
          await step('check/' + i, () =>
            id(
              call(
                'SetHabitCheckIn',
                { itemId, occurredOn: i % 2 === 0 ? '2026-12-12' : '2026-12-13' },
                { completed: true, quantity: 1 },
              ),
            ),
          );
        fixture.habits.push(itemId);
      }
    }
    for (const width of [0, 10, 250]) {
      const nodes = [];
      let parent = null;
      for (let d = 1; d <= 33; d++) {
        if (d > 1 && [2, 8, 16, 32].includes(d))
          await range(width, (i) => item('Sibling ' + width + '-' + d + '-' + i, parent));
        parent = await item('Depth ' + width + '-' + d, parent);
        nodes.push(parent);
      }
      fixture['depth' + width] = nodes;
    }
    fixture.messages = await item('Conversation samples');
    for (const n of [0, 1, 50, 300, 301]) fixture['flat' + n] = await thread(fixture.messages, n);
    fixture.deep = await thread(fixture.messages, 16, true);
  }
  fs.writeFileSync(key + '.json', JSON.stringify(fixture, null, 2));
  fs.writeFileSync(key + '.ready', String(saved.size) + '\n');
  console.log(key, 'fixture ready', saved.size);
}
