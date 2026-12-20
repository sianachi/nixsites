import fs from 'node:fs';
import assert from 'node:assert/strict';
import { pairs, effect } from './statistics.mjs';

const [file, previous = '0', next = '1'] = process.argv.slice(2);
const samples = fs
  .readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s));
assert.equal(samples.filter((row) => row.error).length, 0);
const matched = pairs(samples, Number(previous), Number(next));
const reference = matched[0][0];
const score = (f, n = 10000) =>
  effect(
    matched.map((pair) => f(pair[0])),
    matched.map((pair) => f(pair[1])),
    n,
  );
const actions = {};
for (const [index, example] of reference.results.entries()) {
  const get = (row) => {
    const sample = row.results[index];
    assert.equal(sample.action, example.action);
    return sample;
  };
  const field = (name, n) => score((row) => get(row)[name], n);
  actions[example.action] = {
    first: field('first'),
    visible: field('ms'),
    complete: field('complete'),
    starts: score((row) => get(row).starts.length, 1000),
    ...Object.fromEntries(
      [
        'childReads',
        'combined',
        'transfer',
        'bytes',
        'sockets',
        'resources',
        'assets',
        'watches',
        'peakHeap',
        'longMs',
      ]
        .filter((k) => typeof example[k] === 'number')
        .map((k) => [k, field(k, 1000)]),
    ),
    paths: Object.fromEntries(
      [
        ...new Set(
          matched.flat().flatMap((row) => get(row).starts.map((r) => r.method + ' ' + r.path)),
        ),
      ]
        .sort()
        .map((path) => [
          path,
          score(
            (row) => get(row).starts.filter((x) => x.method + ' ' + x.path === path).length,
            1000,
          ),
        ]),
    ),
  };
}
console.log(
  JSON.stringify(
    {
      scenario: reference.scenario,
      pairs: matched.length,
      control: reference.key,
      candidate: matched[0][1].key,
      actions,
      server: Object.fromEntries(
        Object.keys(reference.metrics).map((k) => [k, score((row) => row.metrics[k])]),
      ),
    },
    null,
    2,
  ),
);
