import test from 'node:test';
import assert from 'node:assert/strict';
import { sequence, verifyJourney, verifyRows, reconcile } from './verify.mjs';

const note = { method: 'GET', path: '/api/v1/items/{id}' };
const sample = () =>
  sequence.map((action) => ({ action, ready: 18, ms: 35, synced: 40, starts: [note] }));
const checks = () => ({
  errors: [],
  http: [],
  external: [],
  console: [],
  sockets: ['landing', 'brief', 'long', 'brief', 'nested', 'other'].map((n) => ({
    note: n,
    received: 1,
    sent: 1,
    errors: 0,
  })),
});
test('accepts only complete journeys with the expected views and content markers', () => {
  verifyJourney(sample(), checks());
  const missing = sample();
  delete missing[1].ready;
  assert.throws(() => verifyJourney(missing, checks()), /Missing content marker/);
  const wrong = sample();
  wrong[9].action = 'list';
  assert.throws(() => verifyJourney(wrong, checks()), /out of order/);
  assert.throws(() => verifyRows(['a', 'secret'], ['a', 'b']), /Unauthorized/);
});
test('rejects duplicate item requests and broken document sync', () => {
  const duplicates = sample();
  duplicates[1].starts.push(note);
  assert.throws(() => verifyJourney(duplicates, checks()), /Duplicate item read/);
  const broken = checks();
  broken.sockets[3].received = 0;
  assert.throws(() => verifyJourney(sample(), broken), /Broken body socket/);
});
test('reconciles completed calls, upgrades, open watches and browser cancellation before receipt', () => {
  const steps = [
    { starts: [note, { ...note, aborted: true }, { ...note, path: '/watch', finished: false }] },
  ];
  const entries = ['GET /api/v1/items/{id}', 'GET /watch', 'GET /socket'];
  const ws = [{ path: '/socket' }];
  reconcile(steps, ws, entries);
  reconcile(steps, ws, [...entries, entries[0]]);
  assert.throws(() => reconcile(steps, ws, entries.slice(1)));
  assert.throws(() => reconcile(steps, ws, [...entries, 'GET /extra']));
});
