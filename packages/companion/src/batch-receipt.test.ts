import { describe, expect, it } from 'vitest';
import { batchReceipt } from './batch-receipt.js';
import { actionParents, parseActionRun } from './action.js';
import { workspaceWriteReceipt } from './call-results.js';
import { workspaceToolSchema } from './tool-args.js';
import { flattenToolCall } from './tool-wire.js';

const workspace = '11111111-1111-4111-8111-111111111111';
const itemId = '22222222-2222-4222-8222-222222222222';
const parentId = '33333333-3333-4333-8333-333333333333';
const body = {
  strict: true,
  rows: [
    { parentId, itemId, properties: { points: 3 } },
    { parentId, title: 'New', idempotencyKey: 'import-two' },
  ],
};
const raw = {
  created: 0,
  updated: 1,
  unchanged: 0,
  failed: 1,
  rows: [
    { index: 0, status: 'updated', item: { title: 'private item', id: itemId } },
    { index: 1, status: 'error', error: { message: 'private error', existingItemId: parentId } },
  ],
};
const args = workspaceToolSchema.parse(
  JSON.parse(flattenToolCall('nix_run_action', { actionId: 'BatchRecords', body }).flat ?? '{}'),
);
function share(result: unknown) {
  return workspaceWriteReceipt(
    args,
    { text: JSON.stringify(result), readOnly: false, lockedContent: false, touchedParents: [] },
    false,
  );
}
describe('bulk record progress', () => {
  it('refreshes each touched container once even after a partial import', () => {
    const run = parseActionRun('BatchRecords', JSON.stringify({ body }), workspace);
    expect(actionParents(run)).toEqual([parentId]);
    const single = parseActionRun(
      'UpsertRecord',
      JSON.stringify({
        path: { parentId },
        body: { keyField: 'label', keyValue: 'abc', properties: { points: 5 } },
      }),
      workspace,
    );
    expect(single.itemIds).toEqual([parentId]);
    expect(actionParents(single)).toEqual([parentId]);
  });
  it('marks a partial batch as incomplete, exposing only counts and indexes', () => {
    const partial = batchReceipt(body, raw);
    expect(partial).toMatchObject({ updated: 1, failed: 1, failedIndexes: [1], complete: false });
    const receipt = share(partial);
    expect(receipt).toMatchObject({
      outcome: 'uncertain',
      progress: '1 of 2 rows confirmed. 1 failed.',
    });
    expect(JSON.parse(receipt.result ?? '{}')).toMatchObject({
      failedIndexes: [1],
      complete: false,
    });
    for (const text of [JSON.stringify(partial), receipt.result]) {
      expect(text).not.toContain('private');
      expect(text).not.toContain(parentId);
      expect(text).not.toContain(itemId);
    }
  });
  it('counts unchanged rows as confirmed without claiming a new write', () => {
    const result = batchReceipt(body, {
      ...raw,
      failed: 0,
      unchanged: 1,
      rows: [raw.rows[0], { index: 1, status: 'unchanged' }],
    });
    expect(share(result)).toMatchObject({
      outcome: 'confirmed',
      progress: '2 of 2 rows confirmed. 0 failed.',
    });
    expect(result).toMatchObject({
      created: 0,
      updated: 1,
      unchanged: 1,
      failed: 0,
      complete: true,
      failedIndexes: [],
    });
  });
  it.each([
    null,
    {},
    { ...raw, failed: 0 },
    { ...raw, rows: [raw.rows[0]] },
    { ...raw, rows: [raw.rows[0], raw.rows[0]] },
  ])('fails closed on a missing or inconsistent result (%#)', (reply) => {
    const result = batchReceipt(body, reply);
    expect(result).toMatchObject({ complete: false, uncertain: true });
    expect(share(result)).toEqual({ outcome: 'uncertain' });
  });
  it('requires a stable identity for every create, including rows mixed with updates', () => {
    const parse = (row: unknown) =>
      parseActionRun(
        'BatchRecords',
        JSON.stringify({ body: { rows: [body.rows[0], row] } }),
        workspace,
      );
    expect(() => parse({ parentId, title: 'New' })).toThrow('idempotencyKey');
    expect(() => parse({ parentId, keyValue: 'x' })).toThrow('idempotencyKey');
    expect(() => parse({ parentId, keyField: 'key', keyValue: 'x' })).not.toThrow();
    expect(() => parse(body.rows[1])).not.toThrow();
  });
});
