import os from 'node:os';
import assert from 'node:assert/strict';
import { verifyJourney, verifyRows } from './verify.mjs';
import { instrumentation } from './probe.mjs';

export async function getContext(browser, target) {
  const trouble = { errors: [], http: [], external: [], console: [], failed: [], sockets: [] };
  const ctx = await browser.newContext(target.options);
  await ctx.addCookies(target.cookies);
  const page = await ctx.newPage();
  const network = new Map();
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.protocol === 'blob:' || u.protocol === 'data:') return;
    if (u.origin !== target.origin) trouble.external.push(u.origin);
    if (/^\/(api|auth|collab)\//.test(u.pathname))
      network.set(req, {
        at: Date.now(),
        path: clipPath(u.pathname),
        method: req.method(),
        status: null,
        aborted: false,
        finished: false,
      });
  });
  page.on('response', (r) => {
    const row = network.get(r.request());
    if (row) row.status = r.status();
    if (r.status() >= 400) trouble.http.push([r.status(), new URL(r.url()).pathname]);
  });
  page.on('requestfinished', (r) => {
    const row = network.get(r);
    if (row) row.finished = true;
  });
  page.on('requestfailed', (r) => {
    const row = network.get(r);
    if (row) row.aborted = true;
    trouble.failed.push([new URL(r.url()).pathname, r.failure()?.errorText]);
  });
  page.on('websocket', (ws) => {
    const state = { path: new URL(ws.url()).pathname, sent: 0, received: 0, errors: 0 };
    trouble.sockets.push(state);
    ws.on('framesent', () => state.sent++);
    ws.on('framereceived', () => state.received++);
    ws.on('socketerror', (message) => {
      state.errors++;
      state.cancelled = message.includes('closed before the connection is established');
    });
  });
  page.on('pageerror', (e) => trouble.errors.push(e.message.slice(0, 120)));
  page.on('console', (e) => {
    if (e.type() === 'error') trouble.console.push(e.text().slice(0, 120));
  });
  return { ctx, page, trouble, network };
}

const pause = (ms) => new Promise((f) => setTimeout(f, ms));
export function counters() {
  const t = os
    .cpus()
    .reduce(
      (v, c) => [v[0] + c.times.idle, v[1] + Object.values(c.times).reduce((a, b) => a + b, 0)],
      [0, 0],
    );
  return { idle: t[0], ticks: t[1], load: os.loadavg()[0], free: os.freemem() };
}
export const clipPath = (p) => p.replace(/[a-f0-9-]{32,}/gi, '{id}');
export async function journey(browser, target, fixture, mode, id, tail) {
  const { key, origin: url } = target;
  const { Atlas: A, Orion: B } = fixture;
  const home = (url) => url + '/w/' + A.ws + '?item=' + A.Landing;
  const entry = (page, title) =>
    page.locator('ul[aria-label="Items"]').getByText(title, { exact: true }).first();
  const profile = mode === 'profile';
  const verbose = ['pilot', 'profile'].includes(mode);
  const { ctx, page, trouble, network } = await getContext(browser, target);
  const seenRows = [];
  if (mode === 'audit') {
    page.on('response', (response) => {
      const u = new URL(response.url());
      const open = u.pathname === '/api/v1/items/' + A.Roadmap + '/open';
      if (
        open ||
        (u.pathname === '/api/v1/workspaces/' + A.ws + '/items' &&
          u.searchParams.get('parentId') === A.Roadmap)
      ) {
        seenRows.push(
          response.json().then((body) => (open ? body.children : body).items.map((it) => it.id)),
        );
      }
    });
  }
  const before = counters();
  const date = new Date().toISOString();
  const perStep = {},
    cpu = {};
  const synced = {};
  let current = 'launch';
  const cdp = profile ? await ctx.newCDPSession(page) : null;
  if (cdp) await cdp.send('Performance.enable');
  const metrics = async () =>
    cdp
      ? Object.fromEntries(
          (await cdp.send('Performance.getMetrics')).metrics.map((v) => [v.name, v.value]),
        )
      : {};
  let last = {};
  const record = async (action) => {
    if (!cdp) return;
    const here = await metrics();
    cpu[action] = {};
    for (const name of [
      'TaskDuration',
      'ScriptDuration',
      'LayoutDuration',
      'RecalcStyleDuration',
      'V8CompileDuration',
      'JSHeapUsedSize',
      'LayoutCount',
      'RecalcStyleCount',
    ]) {
      const delta = here[name] - (last[name] || 0);
      cpu[action][name] = name.endsWith('Duration') ? Math.round(delta * 1e4) / 10 : delta;
    }
    last = here;
  };
  const byButton = (name, scope = page) => scope.getByRole('button', { name, exact: true }).first();
  const branch = byButton('Expand Atlas Archive');
  const ready = async (spec) => {
    const ms = await page.evaluate(
      (timeout) => window.navigationLab.result(timeout),
      spec.action === 'launch' ? 60000 : 6500,
    );
    if (verbose) console.log(key, spec.action, ms.toFixed(1));
    perStep[spec.action] = ms;
    if (cdp) await record(spec.action);

    if (spec.kind === 'note') {
      await page
        .locator('[aria-label="Status bar"]')
        .getByText('Synced', { exact: true })
        .waitFor({ timeout: 7000 });
      synced[spec.action] = await page.evaluate(() => performance.now());
    }
    await pause(spec.action === 'launch' ? 490 : 235);
  };
  const step = async (action, which, spec) => {
    current = action;
    spec = { action, ...spec };
    await page.mouse.move(14, 12);
    await which.waitFor({ timeout: 4800 });
    await page.evaluate((s) => window.navigationLab.arm(s), spec);
    if (cdp) last = await metrics();
    await which.click({ timeout: 5300 });
    await ready(spec);
  };
  const note = (action, title, marker) =>
    step(action, entry(page, title), { kind: 'note', value: marker });
  const tree = (action, parent, value) =>
    step(action, byButton('Expand ' + parent), { kind: 'tree', parent, value });
  const collapse = async () => {
    await branch.click({ timeout: 4500 });
    await entry(page, 'Atlas Project 01').waitFor({ state: 'hidden', timeout: 3900 });
    await pause(210);
  };
  const switcher = async (action, from, to, pref, ws) => {
    current = action + '-menu';
    await byButton(from, page.getByRole('banner')).click({ timeout: 5000 });
    const quick = page.getByRole('dialog', { name: 'Switch workspace' });
    await quick.waitFor({ timeout: 5000 });
    await pause(170);
    await step(action, byButton(to, quick), { kind: 'workspace', value: pref, name: to, ws });
  };
  try {
    await page.addInitScript(instrumentation, 'Atlas overview');
    if (cdp) last = await metrics();
    await page.goto(home(url), { waitUntil: 'domcontentloaded', timeout: 90000 });
    await ready({ action: 'launch', kind: 'note' });
    await note('note', 'Atlas Brief', 'Atlas planning');
    await note('long', 'Atlas Journal', 'Atlas journal');
    await note('reopen', 'Atlas Brief', 'Atlas planning');
    await tree('branch', 'Atlas Archive', 'Atlas Project 01');
    await tree('nested', 'Atlas Project 01', 'Atlas Study 01');
    await note('leaf', 'Atlas Study 01', 'Atlas research');
    await collapse();
    await tree('reexpand', 'Atlas Archive', 'Atlas Project 01');
    await collapse();
    await step('sheet', entry(page, 'Atlas Roadmap'), { kind: 'sheet' });
    await step('board', byButton('Stage board'), { kind: 'board' });
    await step('list', byButton('Task list'), { kind: 'list' });
    await step('resheet', byButton('Work sheet'), { kind: 'sheet' });
    current = 'workspace-menu';
    await page.getByRole('link', { name: 'Workspaces', exact: true }).click({ timeout: 5000 });
    const target = page.getByRole('link', { name: 'Acme Operations', exact: true });
    await target.waitFor({ timeout: 5000 });
    await pause(170);
    await step('workspace', target, {
      kind: 'workspace',
      value: 'Orion',
      name: 'Acme Operations',
      ws: B.ws,
    });
    await note('othernote', 'Orion Brief', 'Orion planning');
    await switcher('return', 'Acme Operations', 'Acme Engineering', 'Atlas', A.ws);
    await switcher('quick', 'Acme Engineering', 'Acme Operations', 'Orion', B.ws);
    await pause(tail);
    const results = await page.evaluate(() => window.navigationLab.collect());
    for (const row of results.results)
      if (synced[row.action]) row.synced = Math.round(synced[row.action] - row.start);
    const after = counters();
    // Request events also see cancelled requests and long-lived watches still open at the end.
    for (const [request, info] of network) {
      const t = request.timing();
      const start = (t.startTime > 0 ? t.startTime : info.at) - results.timeOrigin;
      const step = results.results.findLast((row) => row.start <= start) ?? results.results[0];
      (step.starts ??= []).push({
        path: info.path,
        method: info.method,
        offset: Math.round(start - step.start),
        status: info.status,
        aborted: info.aborted,
        finished: info.finished,
      });
    }
    assert.equal(results.results.length, 16);
    assert.equal(Object.keys(perStep).length, 16);
    assert.ok(results.results.every((r) => r.ms > 0 && r.ready > 0 && r.ready <= r.ms));
    const expected = new Map([
      [A.Landing, 'landing'],
      [A.Brief, 'brief'],
      [A.Journal, 'long'],
      [A.leaf, 'nested'],
      [B.Brief, 'other'],
    ]);
    // On the legacy path a sheet can briefly mount its hidden document. This
    // is extra work, distinct from any one of the six required body syncs.
    const isSheet = (w) => w.path.split('/')[3] === A.Roadmap;
    const checks = {
      sheetSockets: trouble.sockets.filter(isSheet).map((w) => ({ ...w, path: clipPath(w.path) })),
      errors: trouble.errors,
      http: trouble.http.map(([n, p]) => [n, clipPath(p)]),
      external: trouble.external,
      console: trouble.console,
      sockets: trouble.sockets
        .filter((w) => w.path.includes('/documents/') && !isSheet(w))
        .map((w) => ({
          ...w,
          path: clipPath(w.path),
          note: expected.get(w.path.split('/')[3]) || 'additional',
        })),
      failed: trouble.failed.map(([p, e]) => [clipPath(p), e]),
    };
    assert.equal(
      checks.errors.length +
        checks.external.length +
        checks.http.length +
        checks.console.length +
        checks.sockets.filter((s) => s.errors).length +
        checks.sheetSockets.filter((s) => s.errors && !s.cancelled).length,
      0,
      JSON.stringify(checks).slice(0, 1300),
    );
    assert.equal(
      checks.failed.filter((f) => f[1] !== 'net::ERR_ABORTED').length,
      0,
      JSON.stringify(checks.failed).slice(0, 320),
    );
    assert.ok(
      [...expected.values()].every((note) =>
        checks.sockets.some((w) => w.note === note && w.received > 0 && w.sent > 0),
      ),
      'No Yjs sync for a note ' + JSON.stringify(checks.sockets),
    );
    verifyJourney(results.results, checks);
    if (mode === 'audit') {
      const expectedIds = Array.from(
        { length: 64 },
        (_, i) => fixture.items[A.ws + '/Atlas Task ' + String(i + 1).padStart(2, '0')],
      );
      assert.ok(seenRows.length);
      for (const ids of await Promise.all(seenRows)) verifyRows(ids, expectedIds);
    }
    return {
      id,
      mode,
      key,
      date,
      version: browser.version(),
      cpu: profile ? cpu : undefined,
      checks,
      host: {
        cpu:
          Math.round(1000 * (1 - (after.idle - before.idle) / (after.ticks - before.ticks))) / 10,
        load: Math.round(before.load * 10) / 10,
        freeMB: Math.round(before.free / 1048576),
      },
      ...results,
    };
  } catch (e) {
    console.log(
      'Trouble at',
      key,
      current,
      'HTTP statuses',
      trouble.http.map((r) => r[0]),
      'page errors',
      trouble.errors.length,
    );
    await page.screenshot({ path: 'failure-' + key + '.png' }).catch(() => undefined);
    throw e;
  } finally {
    await ctx.close();
  }
}
