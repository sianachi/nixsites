// Read-only paired report. Run with the path to the JSONL file, and optional zero-based arms.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { verifyJourney } from './verify.mjs';
import { pairs, effect } from './statistics.mjs';
const [file, armA = '0', armB = '1'] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.json'), 'utf8'));
const rows = fs
  .readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const attempts = rows.filter((row) => row.error);
assert.equal(attempts.length, 0, 'A failed run requires investigation');
const matched = pairs(rows, Number(armA), Number(armB));
assert.equal(matched.length, manifest.rounds);
for (const row of matched.flat()) verifyJourney(row.results, row.checks);
const comparison = (pick, it) =>
  effect(
    matched.map((p) => pick(p[0])),
    matched.map((p) => pick(p[1])),
    it,
  );
const sum = (list, fn) => list.reduce((total, row) => total + fn(row), 0);
const live = (r) => /\/(watch|changes\/stream)$/.test(r.path);
const data = (r) => r.method === 'GET' && !live(r);
const starts = (r) => r.results.flatMap((step) => step.starts ?? []);
const requests = (r) => starts(r).length;
const actions = {};
for (const [index, first] of matched[0][0].results.entries()) {
  const measure = (fn, n) =>
    comparison((row) => {
      const step = row.results[index];
      assert.equal(step.action, first.action);
      return fn(step);
    }, n);
  const probes = matched.flat().map((r) => r.results[index]);
  actions[first.action] = {
    visible: measure((s) => s.ms),
    content: measure((s) => s.ready, 1000),
    dispatch: measure((s) => s.dispatch, 1000),
    lastResponse: measure((s) => s.lastResponse, 1000),
    tailRender: measure((s) => s.ms - s.lastResponse, 1000),
    ttfb: measure((s) => s.ttfb, 1000),
    starts: measure((s) => s.starts?.length ?? 0, 1000),
    data: measure((s) => (s.starts ?? []).filter(data).length, 1000),
    beforeVisible: measure(
      (s) => (s.starts ?? []).filter((r) => data(r) && r.offset <= s.ms).length,
      1000,
    ),
    busy: measure((s) => s.longTaskMs, 1000),
    ...(probes.every((s) => s.synced !== undefined) ? { synced: measure((s) => s.synced) } : {}),
    ...(probes.every((s) => s.starts?.some(data))
      ? {
          firstStart: measure((s) => Math.min(...s.starts.filter(data).map((r) => r.offset)), 1000),
        }
      : {}),
  };
}
const routes = [
  ...new Set(
    matched
      .flat()
      .flatMap(starts)
      .map((r) => r.method + ' ' + r.path),
  ),
].sort();
const result = {
  label: manifest.label,
  control: manifest.builds[Number(armA)],
  candidate: manifest.builds[Number(armB)],
  rounds: matched.length,
  attempts: rows.length,
  failures: attempts.length,
  clicks: comparison((r) => sum(r.results.slice(1), (s) => s.ms)),
  launchAndClicks: comparison((r) => sum(r.results, (s) => s.ms)),
  starts: comparison(requests),
  data: comparison((r) => starts(r).filter(data).length),
  watches: comparison((r) => starts(r).filter(live).length),
  writes: comparison((r) => starts(r).filter((req) => !data(req) && !live(req)).length),
  cancelled: comparison((r) => starts(r).filter((req) => req.aborted).length),
  outstanding: comparison((r) => starts(r).filter((req) => !req.aborted && !req.finished).length),
  historicalEntries: comparison((r) => sum(r.results, (s) => s.requests)),
  sockets: comparison((r) => r.checks.sockets.length + (r.checks.sheetSockets?.length ?? 0)),
  sheetSockets: comparison((r) => r.checks.sheetSockets?.length ?? 0),
  cancelledSheetSockets: comparison(
    (r) => r.checks.sheetSockets?.filter((w) => w.cancelled).length ?? 0,
  ),
  assetBytes: comparison((r) => r.assets.transfer),
  transferBytes: comparison((r) =>
    sum(r.results, (step) => sum(step.resources, (e) => e.transfer)),
  ),
  bodyBytes: comparison((r) => sum(r.results, (step) => sum(step.resources, (e) => e.bytes))),
  decodedBytes: comparison((r) => sum(r.results, (step) => sum(step.resources, (e) => e.decoded))),
  hostCpu: comparison((r) => r.host.cpu),
  server: Object.fromEntries(
    Object.keys(matched[0][0].metrics).map((k) => [k, comparison((r) => r.metrics[k])]),
  ),
  actions,
  routes: Object.fromEntries(
    routes.map((path) => [
      path,
      comparison(
        (r) => starts(r).filter((req) => req.method + ' ' + req.path === path).length,
        1000,
      ),
    ]),
  ),
};
console.log(JSON.stringify(result, null, 2));
