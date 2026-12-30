import { describe, expect, it } from 'vitest';
import { chatToolResult, workspaceWriteReceipt } from './call-results.js';
import { workspaceToolSchema } from './tool-args.js';
import { flattenToolCall } from './tool-wire.js';

const itemId = '22222222-2222-4222-8222-222222222222';
function confirm(operation: string, spec: object, raw: unknown, ownerEdited = false) {
  const tool = flattenToolCall('nix_' + operation, {
    itemId,
    ...(operation === 'remove_view' ? spec : { spec }),
  });
  const args = workspaceToolSchema.parse(JSON.parse(tool.flat ?? '{}'));
  return workspaceWriteReceipt(
    args,
    {
      text: JSON.stringify(raw),
      readOnly: false,
      lockedContent: false,
      touchedParents: [],
    },
    ownerEdited,
  );
}
const weekly = { frequency: 'weekly', interval: 2, weekdays: [1, 5], until: '2099-06-01' };
const stored = {
  freq: 'weekly',
  interval: '2',
  weekdays: ['fr', 'mo'],
  until: '2099-06-01',
  completedThrough: '2099-05-04',
  completed: ['2099-05-08'],
};
const view = { id: 'board', name: 'Saved name', kind: 'board' };
const saved = {
  default: 'list',
  views: [{ id: 'list', name: 'Private list', kind: 'list' }, view],
  unrenderable: [],
};
const field = {
  key: 'status',
  label: 'Private field',
  type: 'select',
  options: ['Review'],
  required: true,
};
const fields = { fields: [field] };
const schema = { properties: [field], declared: [field], inherit: true };

describe('view and property receipts in companion chat', () => {
  function result(operation: string, input: object, response: unknown) {
    const { flat } = flattenToolCall('nix_' + operation, { itemId, ...input });
    const args = workspaceToolSchema.parse(JSON.parse(flat ?? '{}'));
    return chatToolResult(args, {
      text: JSON.stringify(response),
      readOnly: false,
      lockedContent: false,
      touchedParents: [],
    });
  }
  it('separates accepted writes from configuration checks and omits other view data', () => {
    const update = { spec: { viewId: 'board', patch: { name: 'Saved name' } } };
    const add = { spec: { views: [{ kind: 'list' }] } };
    for (const text of [
      result('update_view', update, saved),
      result('add_view', add, { item: { id: itemId, title: 'Private title' } }),
    ]) {
      expect(JSON.parse(text)).toMatchObject({ itemId, outcome: 'confirmed' });
      expect(text).not.toContain('Private');
      expect(text).toMatch(/nix_read_structure.*nix_read_view/);
    }
    const uncertain = result('update_view', update, { ...saved, views: [] });
    expect(uncertain).toContain('uncertain');
    expect(uncertain).toContain('Do not repeat');
  });
  it('checks a removal against remaining views without asking to open a deleted view', () => {
    const removed = result('remove_view', { viewId: 'old' }, saved);
    expect(removed).toContain('confirmed');
    expect(removed).toContain('nix_read_structure');
    expect(removed).not.toContain('nix_read_view');
    expect(removed).not.toContain('Private');
    expect(result('remove_view', { viewId: 'board' }, saved)).toContain('uncertain');
  });
  it('checks the saved property value without forwarding the whole row', () => {
    const change = { properties: { points: 0 } };
    const read = (points: number) =>
      result('set_properties', change, {
        id: itemId,
        title: 'Private title',
        properties: { points, owner: 'Private owner' },
      });
    expect(read(0)).toContain('confirmed');
    expect(read(0)).toContain('nix_read_item');
    expect(read(0)).not.toContain('Private');
    expect(read(2)).toContain('uncertain');
    expect(read(2)).toContain('Do not repeat');
  });
  it('leaves other tool results intact', () => {
    expect(result('read_structure', {}, saved)).toBe(JSON.stringify(saved));
  });
});

describe('verified structure receipts for voice and MCP', () => {
  it('echoes the approved cadence in request order without disclosing completed occurrences', () => {
    expect(confirm('set_recurrence', weekly, { rule: stored }, true)).toEqual({
      outcome: 'confirmed',
      result: JSON.stringify({
        operation: 'set_recurrence',
        id: itemId,
        rule: { freq: 'weekly', interval: 2, weekdays: ['mo', 'fr'], until: weekly.until },
        ownerEdited: true,
      }),
    });
    const daily = confirm(
      'set_recurrence',
      { frequency: 'daily', interval: 1 },
      { rule: { ...stored, freq: 'daily', interval: 1, weekdays: [], until: null } },
    );
    expect(daily.outcome).toBe('confirmed');
  });
  it.each([
    {},
    { rule: null },
    ...[
      { freq: 'monthly' },
      { interval: 3 },
      { weekdays: ['fr', 'fr'] },
      { weekdays: ['fr', 'tu'] },
      { weekdays: ['fr'] },
      { until: null },
    ].map((change) => ({ rule: { ...stored, ...change } })),
  ])('treats an absent or different schedule as uncertain', (raw) => {
    expect(confirm('set_recurrence', weekly, raw)).toEqual({ outcome: 'uncertain' });
  });
  it('verifies local field changes without returning definitions or unrelated data', () => {
    expect(confirm('edit_fields', fields, schema)).toEqual({
      outcome: 'confirmed',
      result: JSON.stringify({ operation: 'edit_fields', id: itemId, updated: 1 }),
    });
    for (const declared of [
      [],
      [{ ...field, options: [] }],
      [{ ...field, label: 'old' }],
      [{ ...field, required: false }],
      [{ ...field, type: 'text' }],
    ]) {
      expect(confirm('edit_fields', fields, { ...schema, declared })).toEqual({
        outcome: 'uncertain',
      });
    }
  });
  it('confirms a view change only when its identity and requested summary still match', () => {
    const update = (patch: object) => confirm('update_view', { viewId: 'board', patch }, saved);
    expect(update({ name: 'Saved name', position: 1 })).toEqual({
      outcome: 'confirmed',
      result: JSON.stringify({ operation: 'update_view', id: itemId, updated: true }),
    });
    for (const patch of [
      { name: 'Other' },
      { position: 0 },
      { makeDefault: true },
      { hideDocument: true },
    ])
      expect(update(patch)).toEqual({ outcome: 'uncertain' });
    expect(confirm('update_view', { viewId: 'absent', patch: { name: view.name } }, saved)).toEqual(
      { outcome: 'uncertain' },
    );
    expect(confirm('update_view', { viewId: 'board', patch: { name: view.name } }, {})).toEqual({
      outcome: 'uncertain',
    });
  });
  it('requires a nonempty remaining set that no longer contains or defaults to the removed view', () => {
    const remove = (response: object) => confirm('remove_view', { viewId: 'board' }, response);
    const remaining = { ...saved, views: saved.views.slice(0, 1) };
    expect(remove(remaining)).toEqual({
      outcome: 'confirmed',
      result: JSON.stringify({ operation: 'remove_view', id: itemId, removed: true }),
    });
    for (const input of [
      {},
      saved,
      { ...remaining, default: 'board' },
      { ...remaining, views: [] },
    ])
      expect(remove(input)).toEqual({ outcome: 'uncertain' });
  });
});
describe('schedule receipts', () => {
  const ruleId = '44444444-4444-4444-8444-444444444444';
  const rule = {
    name: 'Private name',
    enabled: false,
    scopeItemId: itemId,
    actions: [{ type: 'start_pet_run', brief: 'Private brief' }],
  };
  const saved = { ...rule, id: ruleId, revision: 2 };
  it.each([true, false])(
    'returns the same minimal schedule facts in chat after update=%s and asks for verification',
    (update) => {
      const actionId = update ? 'UpdateAutomation' : 'CreateAutomation';
      const request = update
        ? { actionId, path: { ruleId }, body: { rule, expectedRevision: 1 } }
        : { actionId, body: rule };
      const { flat } = flattenToolCall('nix_run_action', request);
      const args = workspaceToolSchema.parse(JSON.parse(flat ?? '{}'));
      for (const specJson of [
        args.specJson,
        JSON.stringify({
          ...(update ? { path: JSON.stringify({ ruleId }) } : {}),
          body: JSON.stringify(request.body),
        }),
      ]) {
        const reply = (value: unknown) =>
          chatToolResult(
            { ...args, specJson },
            {
              text: JSON.stringify(value),
              readOnly: false,
              lockedContent: false,
              touchedParents: [],
            },
          );
        const actual = reply({ ...saved, lastFailure: 'Private error' });
        expect(JSON.parse(actual)).toEqual({
          operation: 'run_action',
          actionId,
          id: ruleId,
          enabled: false,
          revision: 2,
          outcome: 'confirmed',
          verification: expect.stringContaining('ListAutomations') as unknown,
        });
        expect(actual).not.toContain('Private');
        expect(actual).not.toContain(itemId);
        const uncertain = reply({ ...saved, enabled: true });
        expect(JSON.parse(uncertain)).toEqual({
          operation: 'run_action',
          actionId,
          outcome: 'uncertain',
          verification: expect.stringContaining('Do not repeat') as unknown,
        });
        expect(uncertain).not.toContain('Private');
        expect(uncertain).not.toContain(ruleId);
      }
    },
  );
  it('leaves authorized schedule lookups intact', () => {
    const { flat } = flattenToolCall('nix_run_action', { actionId: 'ListAutomations' });
    const args = workspaceToolSchema.parse(JSON.parse(flat ?? '{}'));
    const text = JSON.stringify({ items: [saved] });
    expect(
      chatToolResult(args, { text, readOnly: true, lockedContent: false, touchedParents: [] }),
    ).toBe(text);
  });
  function share(update: boolean, result: object) {
    const data = update
      ? { actionId: 'UpdateAutomation', path: { ruleId }, body: { rule, expectedRevision: 1 } }
      : { actionId: 'CreateAutomation', body: rule };
    const args = workspaceToolSchema.parse(
      JSON.parse(flattenToolCall('nix_run_action', data).flat ?? '{}'),
    );
    return workspaceWriteReceipt(
      args,
      { text: JSON.stringify(result), readOnly: false, lockedContent: false, touchedParents: [] },
      false,
    );
  }
  it.each([true, false])(
    'confirms only the requested state and omits scope, title and actions for update=%s',
    (update) => {
      const result = share(update, saved);
      expect(result.outcome).toBe('confirmed');
      expect(JSON.parse(result.result ?? '{}')).toEqual({
        operation: 'run_action',
        actionId: update ? 'UpdateAutomation' : 'CreateAutomation',
        id: ruleId,
        enabled: false,
        revision: 2,
      });
      for (const raw of [{}, { ...saved, enabled: true }, { ...saved, scopeItemId: null }])
        expect(share(update, raw)).toEqual({ outcome: 'uncertain' });
      if (update) expect(share(update, { ...saved, id: itemId })).toEqual({ outcome: 'uncertain' });
    },
  );
});
describe('entry import receipts', () => {
  const prefix = [{ index: 0, id: itemId }];
  const second = { index: 1, id: '33333333-3333-4333-8333-333333333333' };
  const third = { index: 2, id: '44444444-4444-4444-8444-444444444444' };
  function check(raw: unknown) {
    const request = flattenToolCall('nix_create_entries', {
      parentId: itemId,
      spec: {
        entries: [{ title: 'One' }, { title: 'Two', markdown: 'Private body' }, { title: 'Three' }],
      },
    });
    const args = workspaceToolSchema.parse(JSON.parse(request.flat ?? '{}'));
    const outcome = {
      readOnly: false,
      lockedContent: false,
      touchedParents: [],
      text: JSON.stringify(raw),
    };
    const shared = workspaceWriteReceipt(args, outcome, false);
    const chat = chatToolResult(args, outcome);
    expect(chat).not.toContain('Private');
    if (shared.result) expect(JSON.parse(chat)).toEqual(JSON.parse(shared.result));
    return shared;
  }
  it('marks the unconfirmed row for inspection and never echoes an exception', () => {
    const progress = check({
      created: prefix,
      failed: { index: 1, reason: 'Private error' },
      notAttempted: [2],
    });
    expect(progress.outcome).toBe('uncertain');
    expect(progress.progress).toContain('Row 2');
    expect(JSON.parse(progress.result ?? 'null')).toMatchObject({
      operation: 'create_entries',
      complete: false,
      created: prefix,
      uncertainIndex: 1,
      notAttempted: [2],
    });
    expect(progress.result).toContain('Do not repeat');
  });
  it('keeps a row whose note body may not have saved separate from an unconfirmed create', () => {
    const created = [...prefix, second];
    const progress = check({
      created,
      failed: { index: 1, reason: 'Private error' },
      notAttempted: [2],
      contentConfirmed: false,
    });
    expect(progress.outcome).toBe('uncertain');
    expect(progress.progress).toContain('body');
    expect(JSON.parse(progress.result ?? 'null')).toMatchObject({
      complete: false,
      created,
      unconfirmedBodyIndex: 1,
      notAttempted: [2],
    });
    expect(progress.result).not.toContain('uncertainIndex');
  });
  it('requires the exact prefix and suffix for progress, and unique ordered IDs for success', () => {
    const all = [...prefix, second, third];
    const success = check({ created: all, notAttempted: [] });
    expect(success.outcome).toBe('confirmed');
    expect(JSON.parse(success.result ?? 'null')).toMatchObject({
      operation: 'create_entries',
      complete: true,
      created: all,
      notAttempted: [],
    });
    for (const bad of [
      { created: prefix, notAttempted: [] },
      { created: [...prefix, second, { ...third, id: itemId }], notAttempted: [] },
      { created: prefix, failed: { index: 1 }, notAttempted: [] },
      { created: prefix, failed: { index: 1 }, notAttempted: [3] },
      { created: prefix, failed: { index: 0 }, contentConfirmed: false, notAttempted: [1, 2] },
      { created: prefix, failed: { index: 2 }, notAttempted: [] },
      { created: all, notAttempted: [], truncated: true },
    ])
      expect(check(bad)).toEqual({ outcome: 'uncertain' });
  });
});
