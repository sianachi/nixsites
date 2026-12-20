import assert from 'node:assert/strict';

export const sequence = [
  'launch',
  'note',
  'long',
  'reopen',
  'branch',
  'nested',
  'leaf',
  'reexpand',
  'sheet',
  'board',
  'list',
  'resheet',
  'workspace',
  'othernote',
  'return',
  'quick',
];

export function verifyJourney(results, checks) {
  assert.deepEqual(
    results.map((s) => s.action),
    sequence,
    'Missing or out of order view',
  );
  for (const step of results) {
    assert.ok(step.ready > 0 && step.ready <= step.ms, 'Missing content marker on ' + step.action);
    if (['note', 'long', 'reopen', 'leaf', 'othernote', 'launch'].includes(step.action)) {
      assert.ok(Number.isFinite(step.synced), 'No sync on ' + step.action);
      const reads = (step.starts ?? []).map((s) => s.method + ' ' + s.path);
      // Deliberately allow the legacy account reads and two separate child scopes on startup.
      for (const path of ['', '/open', '/schema', '/views', '/comments', '/backlinks', '/lock']) {
        assert.ok(
          reads.filter((route) => route === 'GET /api/v1/items/{id}' + path).length <= 1,
          'Duplicate item read ' + path,
        );
      }
    }
  }
  assert.equal(
    checks.errors.length + checks.http.length + checks.external.length + checks.console.length,
    0,
    'Unexpected error or remote access',
  );
  assert.ok(
    checks.sockets.every((s) => s.sent > 0 && s.received > 0 && !s.errors),
    'Broken body socket',
  );
  assert.deepEqual(
    checks.sockets.map((s) => s.note),
    ['landing', 'brief', 'long', 'brief', 'nested', 'other'],
    'Wrong synced documents',
  );
}

export function verifyRows(actual, expected) {
  assert.equal(actual.length, expected.length, 'Missing or additional rows');
  assert.deepEqual([...actual].sort(), [...expected].sort(), 'Unauthorized or substituted row');
}

// Browser cancellation may win the race to the host. All completed traffic must have
// reached it, and no server read can be unaccounted for. Upgrade entries are separate.
export function reconcile(results, sockets, lines) {
  const counts = new Map();
  const add = (key) => {
    if (!counts.has(key)) counts.set(key, { browser: 0, cancelled: 0, host: 0 });
    return counts.get(key);
  };
  for (const r of results.flatMap((s) => s.starts ?? [])) {
    const entry = add(r.method + ' ' + r.path);
    entry.browser++;
    if (r.aborted) entry.cancelled++;
  }
  for (const socket of sockets) {
    const entry = add('GET ' + socket.path);
    entry.browser++;
    if (socket.cancelled) entry.cancelled++;
  }
  for (const line of lines.filter(Boolean)) add(line).host++;
  for (const [route, entry] of counts) {
    assert.ok(
      entry.host >= entry.browser - entry.cancelled && entry.host <= entry.browser,
      route + ' ' + JSON.stringify(entry),
    );
  }
  return Object.fromEntries(counts);
}
