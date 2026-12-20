import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { clipPath, counters, getContext } from './journey.mjs';

const duration = (n) => Math.round(n * 10) / 10;

// Every direct link gets its own cold context. The last link additionally pays
// the same quiet tail as the full navigation journey. Earlier pages are closed
// only after the content, the complete data and any deferred work have settled.
async function direct(browser, target, fixture, scenario, spec, tail) {
  const { ctx, page, network, trouble } = await getContext(browser, target);
  const { action, itemId } = spec;
  try {
    if (scenario === 'hidden') {
      assert.ok(target.subject);
      await page.addInitScript(({ key, ids }) => localStorage.setItem(key, JSON.stringify(ids)), {
        key: 'nix.workspace.hidden-items:' + JSON.stringify([target.subject, fixture.workspaceId]),
        ids: fixture.pages.children.slice(0, spec.count),
      });
    }
    await page.addInitScript(
      ({ scenario, spec }) => {
        performance.setResourceTimingBufferSize(6000);
        const state = {
          first: null,
          visible: null,
          complete: null,
          frames: 0,
          completeFrames: 0,
          tasks: 0,
          ms: 0,
          peakHeap: 0,
        };
        window.navigationTiming = state;
        new PerformanceObserver((list) => {
          for (const row of list.getEntries()) {
            state.tasks++;
            state.ms += row.duration;
          }
        }).observe({ type: 'longtask', buffered: true });
        let start = 0;
        const trigger = scenario === 'hidden' || spec.action === 'insights';
        function activate(e) {
          if (start) return;
          const control = e.target.closest('button,[role="menuitem"],select') ?? e.target;
          if (
            scenario === 'hidden'
              ? control.textContent.startsWith('Hidden items')
              : control.textContent === 'Insights' || control.value === 'insights'
          ) {
            start = e.timeStamp;
            state.start = start;
            requestAnimationFrame(check);
          }
        }
        function check() {
          state.peakHeap = Math.max(state.peakHeap, performance.memory?.usedJSHeapSize ?? 0);
          let first = false,
            visible = false,
            complete = false;
          if (scenario === 'thread') {
            const log = document.querySelector('main [role="log"][aria-label="Conversation"]');
            const articles = log?.querySelectorAll('article') ?? [];
            first = articles[0]?.textContent.includes(spec.prefix + ' root') === true;
            visible =
              first &&
              articles.length === spec.count + 1 &&
              articles[articles.length - 1].textContent.endsWith(spec.last) &&
              log.getBoundingClientRect().height > 0;
            complete = visible;
          } else if (scenario === 'path') {
            // Reveal hydrates the tree without expanding the sidebar. Breadcrumbs
            // show the parent chain. Count the complete sibling data separately.
            const trail = document.querySelector('nav[aria-label="Breadcrumb"]');
            const buttons = [...(trail?.querySelectorAll('button') ?? [])];
            const title = document.querySelector('main input[aria-label="Note title"]');
            const body = document.querySelector('main [aria-label="Note body"]');
            first = title?.value === spec.last || body?.textContent.includes(spec.last) === true;
            visible =
              first &&
              (spec.depth === 1 ||
                (trail?.getBoundingClientRect().height > 0 &&
                  buttons.length === spec.depth - 1 &&
                  buttons.every((b, i) => b.textContent === spec.required[i])));
            if (visible) {
              const rows = performance
                .getEntriesByType('resource')
                .filter((row) => row.name.includes('/api/v1/'));
              const n = rows.filter((r) =>
                spec.combined
                  ? new URL(r.name).pathname.endsWith('/path')
                  : new URL(r.name).searchParams.has('parentId'),
              ).length;
              complete = n >= (spec.combined ? spec.pages : spec.childPages);
              state.loadedPages = n;
            }
          } else if (scenario === 'hidden') {
            const panel = document.querySelector('section[aria-label="Hidden items"]');
            const titles = panel?.querySelectorAll('button[aria-label^="Show Row 201-"]') ?? [];
            first =
              spec.count === 0
                ? panel?.textContent.includes('No hidden items.')
                : titles.length > 0;
            visible =
              first &&
              titles.length === Math.min(50, spec.count) &&
              panel.getBoundingClientRect().height > 0;
            complete =
              first && titles.length === spec.count && panel.getBoundingClientRect().height > 0;
          } else if (scenario === 'day') {
            const text = document.body?.innerText ?? '';
            const taskCount = document.querySelectorAll(
              '[aria-label^="Complete Morning task "]',
            ).length;
            const habitCount = document.querySelectorAll('[aria-label^="Open Habit "]').length;
            const tasks = spec.count
              ? taskCount === 5
              : text.includes('No tasks due today or overdue.');
            const habits = spec.count ? habitCount === spec.count : text.includes('No habits yet');
            const schedule = text.includes('Nothing scheduled today.');
            first = spec.count ? taskCount > 0 || habitCount > 0 : tasks || habits || schedule;
            visible = first && tasks && schedule;
            complete =
              visible && habits && !!document.querySelector('[aria-labelledby="day-daily-note"] a');
          } else if (scenario === 'habits') {
            if (spec.action === 'insights') {
              const panel = document.querySelector('section[aria-label="Habit insights"]');
              const summary = panel?.querySelector('[aria-label="Progress summary"]');
              first = !!summary;
              visible =
                first &&
                !summary.textContent.includes('Loading') &&
                panel.getBoundingClientRect().height > 0;
              complete = visible && !!panel.querySelector('[aria-label$=", the last year"]');
            } else {
              const titles = document.querySelectorAll('button[aria-label^="Open Habit "]');
              first = titles.length > 0;
              visible =
                first &&
                titles.length === spec.count &&
                titles[0].getBoundingClientRect().height > 0;
              complete = visible;
            }
          }
          const t = performance.now() - start;
          if (first) state.first ??= t;
          state.frames = visible ? state.frames + 1 : 0;
          state.completeFrames = complete ? state.completeFrames + 1 : 0;
          if (state.frames === 2) state.visible ??= t;
          if (state.completeFrames === 2) state.complete ??= t;
          if (state.complete === null) requestAnimationFrame(check);
        }
        if (trigger) {
          document.addEventListener('click', activate, true);
          document.addEventListener('change', activate, true);
        } else requestAnimationFrame(check);
      },
      { scenario, spec },
    );
    const path =
      scenario === 'day'
        ? '/my-day'
        : scenario === 'hidden'
          ? ''
          : scenario === 'habits'
            ? '/habits'
            : '?item=' + itemId;
    await page.goto(target.origin + '/w/' + (spec.workspaceId ?? fixture.workspaceId) + path, {
      waitUntil: 'domcontentloaded',
    });
    const waitComplete = () =>
      page.waitForFunction(() => window.navigationTiming?.complete != null, undefined, {
        timeout: 35000,
      });
    if (scenario === 'hidden') {
      await page
        .locator('header[aria-label="Workspace controls"] button[aria-haspopup]')
        .last()
        .click();
      await page
        .getByText(spec.count ? 'Hidden items (' + spec.count + ')' : 'Hidden items', {
          exact: true,
        })
        .click();
      const panel = page.locator('section[aria-label="Hidden items"]');
      for (let start = 0; start < spec.count; start += 50) {
        await panel
          .locator('[aria-label="Show Row 201-' + Math.min(spec.count, start + 50) + ' again"]')
          .waitFor();
        if (start + 50 < spec.count) {
          await page.waitForFunction(() => window.navigationTiming?.visible != null);
          await panel.getByText('Load more hidden items', { exact: true }).click();
        }
      }
      const names = await panel
        .locator('button[aria-label^="Show Row 201-"]')
        .evaluateAll((rows) => rows.map((r) => r.ariaLabel));
      assert.deepEqual(
        names,
        Array.from({ length: spec.count }, (_, i) => 'Show Row 201-' + (i + 1) + ' again'),
      );
    } else if (scenario === 'habits' && spec.action === 'insights') {
      await page.locator('[aria-label="Open Habit 100"]').first().waitFor();
      const insights = page.getByRole('button', { name: 'Insights', exact: true });
      if (await insights.isVisible()) await insights.click();
      else await page.locator('select[aria-label="Habit screen"]').selectOption('insights');
    }
    await waitComplete();
    if ((scenario === 'habits' && spec.action !== 'insights') || scenario === 'day') {
      const names = await page
        .locator('button[aria-label^="Open Habit "]')
        .evaluateAll((rows) => rows.map((r) => r.ariaLabel));
      assert.deepEqual(
        names.sort(),
        Array.from({ length: spec.count }, (_, i) => 'Open Habit ' + (i + 1)).sort(),
      );
    }
    const log = page.locator('main [role="log"][aria-label="Conversation"] article');
    if (scenario === 'thread') {
      const messages = await log.allTextContents();
      assert.equal(messages.length, spec.count + 1);
      for (let n = 0; n < messages.length; n++)
        assert.ok(
          messages[n].endsWith(spec.prefix + (n ? ' reply ' + n : ' root')),
          action + ' message ' + n,
        );
    }
    if (scenario === 'path') {
      const trail = await page.locator('nav[aria-label="Breadcrumb"] button').allTextContents();
      assert.deepEqual(trail, spec.required.slice(0, -1));
      const tree = page.locator('ul[aria-label="Items"]');
      assert.ok((await tree.textContent()).includes(spec.root));
      if (spec.depth > 1) assert.equal(await tree.getByText(spec.last, { exact: true }).count(), 0);
    }
    await pause(tail);
    const facts = await page.evaluate(() => {
      const resources = performance.getEntriesByType('resource');
      const api = resources.filter((row) =>
        /^\/(api|auth|collab)\//.test(new URL(row.name).pathname),
      );
      const sum = (list, field) => list.reduce((acc, row) => acc + row[field], 0);
      return {
        ...window.navigationTiming,
        origin: performance.timeOrigin,
        elapsed: performance.now(),
        entries: api.length,
        transfer: sum(api, 'transferSize'),
        bytes: sum(api, 'decodedBodySize'),
        assets: resources.length - api.length,
      };
    });
    const starts = [];
    for (const [request, info] of network) {
      const { at, ...entry } = info;
      const t = request.timing();
      const offset = (t.startTime > 0 ? t.startTime : at) - facts.origin;
      const parent = new URL(request.url()).searchParams.get('parentId');
      starts.push({
        ...entry,
        offset: duration(offset),
        ttfb: duration(t.responseStart),
        end: duration(t.responseEnd),
        childOfMessage: scenario === 'thread' && spec.ids.includes(parent),
      });
    }
    assert.equal(
      trouble.http.length +
        trouble.external.length +
        trouble.errors.length +
        trouble.console.length,
      0,
      JSON.stringify({
        http: trouble.http.map(([s, p]) => [s, clipPath(p)]),
        errors: trouble.errors.length,
        console: trouble.console.length,
      }),
    );
    const watches = starts.filter(
      (row) => row.path.includes('/watch') || row.path.endsWith('/changes/stream'),
    );
    const suffix =
      scenario === 'day' ? 'my-day' : scenario === 'hidden' ? 'hidden-item-titles' : scenario;
    const relevant = starts.filter((row) => row.path.endsWith('/' + suffix));
    if (!target.baseline && (scenario !== 'path' || spec.depth > 1)) {
      if (action !== 'insights')
        assert.equal(relevant.length, spec.pages ?? 1, action + ' total combined reads');
      if (scenario === 'thread') assert.ok(!starts.some((row) => row.path.endsWith('/pet-turns')));
    }
    return {
      action,
      start: duration(facts.start ?? 0),
      ms: duration(facts.visible),
      first: duration(facts.first),
      complete: duration(facts.complete),
      starts,
      watches: watches.length,
      childReads: starts.filter((s) => s.childOfMessage).length,
      combined: relevant.length,
      transfer: facts.transfer,
      bytes: facts.bytes,
      resources: facts.entries,
      assets: facts.assets,
      peakHeap: facts.peakHeap,
      longTasks: facts.tasks,
      longMs: duration(facts.ms),
      sockets: trouble.sockets.length,
    };
  } catch (error) {
    console.error(
      target.key,
      action,
      error.name,
      'starts',
      network.size,
      'timing',
      await page.evaluate(() => window.navigationTiming).catch(() => null),
      'http',
      trouble.http.map(([s, p]) => [s, clipPath(p)]),
      'page errors',
      trouble.errors.length,
      'crumbs',
      await page
        .locator('nav[aria-label="Breadcrumb"] button')
        .count()
        .catch(() => -1),
      'correct title',
      await page
        .locator('main input[aria-label="Note title"]')
        .evaluate((x, t) => x.value === t, spec.last)
        .catch(() => false),
      'articles',
      await page
        .locator('[aria-label="Conversation"] article')
        .count()
        .catch(() => -1),
    );
    throw error;
  } finally {
    await ctx.close();
  }
}

export function focused(scenario) {
  return async (browser, target, fixture, mode, id, tail) => {
    const specs = [];
    if (scenario === 'thread') {
      for (const key of ['flat0', 'flat1', 'flat50', 'flat300', 'deep']) {
        const { root, replies } = fixture[key];
        const count = replies.length;
        const prefix = (key === 'deep' ? 'Nested ' : 'Flat ') + count;
        specs.push({
          action: key,
          itemId: key === 'deep' ? replies.at(-1) : root,
          prefix,
          count,
          ids: [root, ...replies],
          last: prefix + (count ? ' reply ' + count : ' root'),
        });
      }
    } else if (scenario === 'path') {
      for (const width of [0, 10, 250])
        for (const depth of [1, 8, 16, 32]) {
          const title = (n) => 'Depth ' + width + '-' + n;
          const siblings = [2, 8, 16, 32]
            .filter((d) => width && d <= depth)
            .map((n) => 'Sibling ' + width + '-' + n + '-' + width);
          specs.push({
            action: 'level-' + depth + '-' + width,
            itemId: fixture['depth' + width][depth - 1],
            depth,
            pages: Math.ceil((depth - 1 + siblings.length * width) / 400),
            childPages: depth - 1 + (width >= 200 ? siblings.length : 0),
            combined: !target.baseline,
            root: title(1),
            last: title(depth),
            required: Array.from({ length: depth }, (_, n) => title(n + 1)),
            siblings,
          });
        }
    } else if (scenario === 'hidden') {
      for (const count of [0, 1, 50, 51, 200])
        specs.push({ action: 'hidden-' + count, count, pages: Math.ceil(count / 50) });
    } else if (scenario === 'day') {
      specs.push(
        { action: 'empty', count: 0, workspaceId: fixture.empty },
        { action: 'default', count: 10 },
      );
    } else if (scenario === 'habits') {
      specs.push({ action: 'grid', count: 100, pages: 2 }, { action: 'insights', count: 100 });
    } else throw Error('Unknown focused scenario');
    const before = counters();
    const results = [];
    for (const [index, spec] of specs.entries()) {
      results.push(
        await direct(
          browser,
          target,
          fixture,
          scenario,
          spec,
          index === specs.length - 1 ? tail : Math.min(600, tail),
        ),
      );
    }
    const after = counters();
    return {
      mode,
      id,
      key: target.key,
      scenario,
      results,
      host: {
        cpu: duration(100 * (1 - (after.idle - before.idle) / (after.ticks - before.ticks))),
      },
    };
  };
}
