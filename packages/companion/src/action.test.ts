import { OPERATIONS, petCapability } from '@nix/api-client';
import { describe, expect, it } from 'vitest';
import { canUseAction, describeActionRun, findActions, parseActionRun } from './action.js';

describe('canUseAction', () => {
  it('refuses every operation the capability file marks human', () => {
    const human = OPERATIONS.filter(({ id }) => petCapability(id)?.mode === 'human');
    expect(human.length).toBeGreaterThan(0);
    for (const operation of human) expect(canUseAction(operation), operation.id).toBe(false);
  });
});

describe('schedule action guidance', () => {
  const workspace = '11111111-1111-4111-8111-111111111111';
  it('describes the two scoped drafts on a single match while preserving the generated contract', () => {
    const entry = findActions('CreateAutomation').actions[0];
    expect(entry?.summary).toContain('automation');
    expect(entry?.detail).toContain('nix_read_structure');
    expect(entry?.detail).toContain('ListAutomations');
    const examples = entry?.detail?.split('\n').filter((line) => line.startsWith('{')) ?? [];
    expect(examples).toHaveLength(2);
    for (const line of examples) {
      const body: unknown = JSON.parse(line.replace('<item id>', workspace));
      const { call } = parseActionRun('CreateAutomation', JSON.stringify({ body }), workspace);
      expect(call.body).toMatchObject({
        enabled: false,
        scopeItemId: workspace,
        conditions: [],
        trigger: { type: 'schedule', interval: 1 },
      });
      expect(line).not.toMatch(/autoWrites|webDomains|startDate|"body"/);
    }
    expect(examples[0]).toContain('"type":"notify"');
    expect(examples[1]).toContain('"abilities":[],"sourceItemIds":[]');
    expect(entry?.body).toEqual(OPERATIONS.find((value) => value.id === 'CreateAutomation')?.body);
  });
  function preview(actions: unknown[]) {
    return describeActionRun(
      parseActionRun(
        'CreateAutomation',
        JSON.stringify({
          body: {
            name: 'Daily updates',
            enabled: false,
            scopeItemId: workspace,
            trigger: {
              type: 'schedule',
              freq: 'daily',
              interval: 1,
              time: '09:00',
              timeZone: 'UTC',
            },
            conditions: [],
            actions,
          },
        }),
        workspace,
      ),
    ).notes;
  }
  it('identifies a notification and keeps its exact request visible', () => {
    const notes = preview([{ type: 'notify', title: 'Report', body: 'Details' }]);
    expect(notes).toContain('Sends a notification titled “Report”.');
    expect(notes.some((note) => note.includes('"body":"Details"'))).toBe(true);
  });
  it.each([true, false, undefined])(
    'explains future note access, automatic edits and fixed follow-ups for includeTargetText=%s',
    (includeTargetText) => {
      const notes = preview([
        {
          type: 'start_pet_run',
          brief: 'Check the queue',
          sourceItemIds: [workspace],
          abilities: ['nix.action'],
          autoWrites: ['properties.set'],
          webDomains: ['example.test'],
          includeTargetText,
        },
        { type: 'notify', title: 'Report' },
      ]);
      expect(notes).toContain('Starts a background task with the brief “Check the queue”.');
      expect(notes).toContain(
        includeTargetText === false
          ? 'The task excludes the target note text.'
          : 'The task can read the target note text.',
      );
      expect(notes).toContain('The task has 1 additional source.');
      expect(notes).toContain('The task can read example.test without asking.');
      expect(notes).toContain('The task can change properties without asking.');
      expect(notes).toContain('Sends a notification titled “Report”.');
    },
  );
  it('shows all proposed actions even if one is unfamiliar and escapes hidden direction changes', () => {
    const notes = preview([{ type: 'notify', title: 'Part\u202E two' }, { type: 'new_action' }]);
    expect(notes.join(' ')).not.toContain('\u202E');
    expect(notes.join(' ')).toContain('new_action');
    expect(notes).toContain('Review all 2 actions in the request below.');
  });
});
