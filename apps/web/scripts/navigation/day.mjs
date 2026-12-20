import fs from 'node:fs';
import assert from 'node:assert/strict';
import { callOperation, uiSettings } from '@nix/api-client';
import { getContext } from './journey.mjs';
import { cliSession } from './pressure.mjs';

export async function seedDay(target, fixture) {
  assert.equal(target.db, 'nav_dayseed');
  assert.equal(target.fixture, 'actors');
  assert.ok(!fs.existsSync('dayseed.ready'));
  const { client } = await cliSession(target);
  const { Atlas, Orion } = fixture;
  const workspaceId = Atlas.ws;
  const habits = [];
  const tasks = [];
  for (let i = 1; i <= 15; i++) {
    const task = i > 10;
    const title = task ? 'Morning task ' + (i - 10) : 'Habit ' + i;
    const item = await callOperation(client, 'CreateItem', {
      path: { workspaceId },
      body: {
        type: 'note',
        title,
        parentId: Atlas.Landing,
        properties: task ? { completion: false, due_date: '2025-06-01' } : {},
        idempotencyKey: 'dd012220-0000-4000-8000-' + String(i).padStart(12, '0'),
      },
    });
    if (task) tasks.push(item.id);
    else {
      habits.push(item.id);
      await callOperation(client, 'SetHabitSettings', {
        path: { itemId: item.id },
        body: {
          frequency: 'daily',
          weekdays: [],
          timezone: 'UTC',
          startDate: '2024-01-01',
          target: 1,
          unit: 'times',
        },
      });
    }
  }
  const day = { workspaceId, empty: Orion.ws, tasks, habits };
  fs.writeFileSync('dayseed.json', JSON.stringify(day, null, 2));
  fs.writeFileSync('dayseed.ready', '15\n');
  console.log('Verified My Day seed', tasks.length, habits.length);
}

export async function dayLayouts(browser, target, fixture) {
  assert.match(target.db, /^nav_daycheck[a-z0-9_]+$/);
  assert.equal(target.fixture, 'dayseed');
  const { client } = await cliSession(target);
  const result = [];
  const defaults = ['tasks', 'habits', 'schedule', 'daily-note'];
  for (const widgets of [
    [],
    ['daily-note'],
    ['tasks'],
    ['schedule', 'next-meeting'],
    [...defaults, 'upcoming', 'next-meeting', 'messages', 'comments', 'recent-files', 'bookmarks'],
    defaults,
  ]) {
    await client.execute(uiSettings.patchSettings({ 'myDay.widgets': widgets }));
    const { ctx, page, trouble, network } = await getContext(browser, target);
    try {
      page.setDefaultTimeout(8000);
      await page.goto(target.origin + '/w/' + fixture.workspaceId + '/my-day', {
        waitUntil: 'domcontentloaded',
      });
      await page.getByRole('button', { name: 'Add widget' }).first().waitFor();
      if (!widgets.length) await page.getByText('Add a widget to start your day.').waitFor();
      for (const widget of widgets)
        await page
          .locator('[aria-labelledby="day-' + widget + '"]')
          .first()
          .waitFor();
      if (widgets.includes('tasks'))
        await page.getByLabel('Complete Morning task 5', { exact: true }).waitFor();
      if (widgets.includes('habits'))
        await page.getByLabel('Open Habit 10', { exact: true }).waitFor();
      if (widgets.includes('schedule'))
        await page.getByText('Nothing scheduled today.').first().waitFor();
      if (widgets.includes('next-meeting'))
        await page.getByText('No more meetings today.').first().waitFor();
      await page.waitForTimeout(750);
      const rows = [...network.entries()];
      const count = (suffix) => rows.filter(([, row]) => row.path.endsWith('/' + suffix)).length;
      const sections = rows
        .filter(([, row]) => row.path.endsWith('/my-day'))
        .map(([req]) => new URL(req.url()).searchParams.get('widgets'));
      const entry = {
        widgets,
        sections,
        queries: count('query'),
        calendar: count('calendar'),
        trackers: count('habits'),
        requests: rows.map(([, row]) => row.path),
      };
      if (!target.baseline) {
        const required = ['habits', 'schedule', 'tasks', 'upcoming'].filter((widget) =>
          widgets.includes(widget),
        );
        assert.deepEqual(sections, required.length ? [required.join(',')] : []);
        assert.equal(entry.calendar, 0);
        assert.equal(entry.queries, 0);
      }
      if (!widgets.includes('habits')) assert.equal(entry.trackers, 0);
      if (widgets === defaults || (widgets.length === 1 && widgets[0] === 'tasks')) {
        const before = network.size;
        await page.getByLabel('Complete Morning task 5', { exact: true }).first().click();
        await page
          .getByLabel('Complete Morning task 5', { exact: true })
          .waitFor({ state: 'detached' });
        await page.waitForTimeout(400);
        await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
        await page.getByLabel('Complete Morning task 5', { exact: true }).first().waitFor();
        await page.waitForTimeout(700);
        const changed = [...network.entries()].slice(before);
        entry.mutation = changed.map(([, row]) => row.path);
        entry.followUps = changed
          .filter(([, row]) => row.path.endsWith('/my-day'))
          .map(([req]) => new URL(req.url()).searchParams.get('widgets'));
        console.log(
          target.key,
          widgets.length,
          'after edit and undo',
          entry.followUps,
          entry.mutation.length,
        );
        if (!target.baseline) {
          assert.deepEqual(entry.followUps, ['tasks', 'tasks']);
          assert.ok(
            entry.mutation.every((path) => !/\/(habits|calendar|query)$/.test(path)),
            JSON.stringify(entry.mutation),
          );
        }
      }
      assert.equal(trouble.http.length + trouble.external.length + trouble.errors.length, 0);
      result.push(entry);
      console.log(target.key, widgets.length, sections, entry.queries, entry.calendar);
    } catch (error) {
      console.error(
        target.key,
        widgets,
        'status',
        trouble.http.map(([code]) => code),
        'rendered',
        await page
          .locator('[aria-labelledby^="day-"]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-labelledby'))),
      );
      throw error;
    } finally {
      await ctx.close();
    }
  }
  fs.writeFileSync(target.key + '-layouts.json', JSON.stringify(result, null, 2));
}
