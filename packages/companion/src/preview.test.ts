import { describe, expect, it, vi } from 'vitest';
import { confineActionRun, findActions, parseActionRun } from './action.js';
import {
  describeToolCall,
  planBlueprintPreview,
  type PreviewContext,
  type PreviewToolArgs,
} from './preview.js';

function args(overrides: Partial<PreviewToolArgs>): PreviewToolArgs {
  return {
    operation: 'list_items',
    itemId: '',
    parentId: '',
    title: '',
    markdown: '',
    query: '',
    propertiesJson: '',
    specJson: '',
    ...overrides,
  };
}

function context(overrides: Partial<PreviewContext> = {}): PreviewContext {
  return {
    destination: { title: 'Books', path: ['Books'] },
    inheritedFields: [],
    fingerprint: '|',
    problems: [],
    ...overrides,
  };
}

describe('describeToolCall - legacy operations', () => {
  it('list_items (top level)', () => {
    expect(describeToolCall(args({ operation: 'list_items' }), context()).headline).toBe(
      'I will list the top-level items in this workspace to find what to work on.',
    );
  });

  it('list_items (destination)', () => {
    expect(
      describeToolCall(args({ operation: 'list_items', parentId: 'p1' }), context()).headline,
    ).toBe('I will list the items inside the linked destination to find what to work on.');
  });

  it('search', () => {
    expect(
      describeToolCall(args({ operation: 'search', query: 'invoices' }), context()).headline,
    ).toBe('I will search this workspace for “invoices” to find matching items.');
  });

  it('read_item', () => {
    expect(describeToolCall(args({ operation: 'read_item' }), context()).headline).toBe(
      'I will read the linked item’s details and properties.',
    );
  });

  it('read_note', () => {
    expect(describeToolCall(args({ operation: 'read_note' }), context()).headline).toBe(
      'I will read the linked note’s content for context.',
    );
  });

  it('create_note with content, inside a destination', () => {
    expect(
      describeToolCall(
        args({ operation: 'create_note', title: 'Groceries', parentId: 'p1', markdown: 'Milk' }),
        context(),
      ).headline,
    ).toBe(
      'I will create a note named “Groceries” inside the linked destination, with the content shown below.',
    );
  });

  it('create_note without content, top level', () => {
    expect(
      describeToolCall(args({ operation: 'create_note', title: 'Groceries' }), context()).headline,
    ).toBe(
      'I will create a note named “Groceries” at the top level of this workspace, with an empty body.',
    );
  });

  it('append_note', () => {
    expect(describeToolCall(args({ operation: 'append_note' }), context()).headline).toBe(
      'I will add the content below to the end of the linked note, preserving its existing content.',
    );
  });

  it('rename_item', () => {
    expect(
      describeToolCall(args({ operation: 'rename_item', title: 'New title' }), context()).headline,
    ).toBe('I will rename the linked item to “New title”.');
  });

  it('move_item (destination)', () => {
    expect(
      describeToolCall(args({ operation: 'move_item', parentId: 'p1' }), context()).headline,
    ).toBe('I will move the linked item inside the linked destination.');
  });

  it('move_item (top level)', () => {
    expect(describeToolCall(args({ operation: 'move_item' }), context()).headline).toBe(
      'I will move the linked item to the top level of this workspace.',
    );
  });

  it('set_properties', () => {
    expect(describeToolCall(args({ operation: 'set_properties' }), context()).headline).toBe(
      'I will update the linked item with the property values shown below, leaving other properties unchanged.',
    );
  });

  it('trash_item', () => {
    expect(describeToolCall(args({ operation: 'trash_item' }), context()).headline).toBe(
      'I will move the linked item to Trash. It can be restored later.',
    );
  });

  it('restore_item', () => {
    expect(describeToolCall(args({ operation: 'restore_item' }), context()).headline).toBe(
      'I will restore the linked item from Trash.',
    );
  });

  it('complete_task names the task, what it becomes, and a repeating occurrence', () => {
    const plain = describeToolCall(
      args({ operation: 'complete_task', specJson: '{"completed":true}' }),
      context({
        taskCompletion: {
          kind: 'property',
          itemId: 'i1',
          title: 'Pay rent',
          key: 'completion',
          completed: true,
          unchanged: false,
        },
      }),
    );
    expect(plain.headline).toBe('I will mark “Pay rent” done.');
    expect(plain.counts.writes).toBe(1);

    const unchanged = describeToolCall(
      args({ operation: 'complete_task', specJson: '{"completed":false}' }),
      context({
        taskCompletion: {
          kind: 'property',
          itemId: 'i1',
          title: 'Pay rent',
          key: 'completion',
          completed: false,
          unchanged: true,
        },
      }),
    );
    expect(unchanged.headline).toBe('I will mark “Pay rent” not done.');
    expect(unchanged.notes).toEqual(['It is already not done, so nothing will change.']);
    expect(unchanged.counts.writes).toBe(0);

    const repeating = describeToolCall(
      args({ operation: 'complete_task', specJson: '{"completed":true}' }),
      context({
        taskCompletion: {
          kind: 'occurrence',
          itemId: 'i1',
          title: 'Water plants',
          occurredOn: '2026-10-09',
        },
      }),
    );
    expect(repeating.headline).toBe(
      'I will mark the 2026-10-09 occurrence of the repeating task “Water plants” done.',
    );
    expect(repeating.notes).toEqual(['The task keeps repeating; its next occurrence stays open.']);
  });

  it('complete_task with a refusal carries it as the problem the card sends back', () => {
    const model = describeToolCall(
      args({ operation: 'complete_task', specJson: '{"completed":true}' }),
      context({
        problems: [
          { path: 'itemId', code: 'task_refused', message: 'Add one with nix_add_fields.' },
        ],
      }),
    );
    expect(model.problems).toHaveLength(1);
  });
});

describe('describeToolCall - read_structure', () => {
  it('read_structure', () => {
    expect(describeToolCall(args({ operation: 'read_structure' }), context()).headline).toBe(
      "I will read the linked item's fields, views and how many children it has.",
    );
  });
});

describe('describeToolCall - spec operations', () => {
  it('keeps an explicit build destination when a Pet drafts sandbox already exists', () => {
    const plan = planBlueprintPreview(
      {
        version: 1,
        title: 'Reading log',
        summary: 'Track books.',
        root: { id: 'reading-log', title: 'Reading log' },
      },
      'chosen-parent',
      context({ sandboxExists: true }),
    );
    expect(plan.steps[0]).toMatchObject({ kind: 'createItem', parentId: 'chosen-parent' });
  });
  it('a wrongly shaped blueprint yields listed problems, so the pet can fix it', () => {
    const model = describeToolCall(
      args({ operation: 'build_blueprint', specJson: JSON.stringify({ version: 1 }) }),
      context(),
    );
    expect(model.headline).toBe('I cannot run this request as written.');
    expect(model.tree).toEqual([]);
    expect(model.problems.map((problem) => problem.path).join(' ')).toContain('title');
  });
  it('an invalid specJson yields problems and no steps', () => {
    const model = describeToolCall(
      args({
        operation: 'create_structured',
        parentId: 'p1',
        title: 'Reading log',
        specJson: 'not json',
      }),
      context(),
    );
    expect(model.headline).toBe('I cannot run this request as written.');
    expect(model.tree).toEqual([]);
    expect(model.problems.length).toBeGreaterThan(0);
  });

  it('a spec that fails validation yields problems and no steps', () => {
    const model = describeToolCall(
      args({
        operation: 'create_structured',
        parentId: 'p1',
        title: 'Reading log',
        specJson: JSON.stringify({ recipe: 'drive', fields: [], inherit: true }),
      }),
      context(),
    );
    expect(model.headline).toBe('I cannot run this request as written.');
    expect(model.tree).toEqual([]);
    expect(model.problems.length).toBeGreaterThan(0);
  });

  it('compiles and describes a valid create_structured spec, passing model-authored labels through as plain text', () => {
    const model = describeToolCall(
      args({
        operation: 'create_structured',
        parentId: 'p1',
        title: 'Reading log',
        specJson: JSON.stringify({
          recipe: 'board',
          fields: [
            { label: '<b>Status</b>', type: 'select', options: ['To read', 'Reading', 'Done'] },
          ],
          views: [{ kind: 'board', groupBy: '<b>Status</b>' }],
          inherit: true,
        }),
      }),
      context(),
    );
    expect(model.headline).toContain('<b>Status</b>');
    expect(model.problems).toEqual([]);
    expect(model.neverDoes.length).toBeGreaterThan(0);
  });

  it('describes add_fields as a schema-only append', () => {
    const status = {
      key: 'status',
      label: 'Status',
      type: 'select',
      options: ['New'],
      required: false,
    };
    const model = describeToolCall(
      args({
        operation: 'add_fields',
        itemId: 'item-1',
        specJson: JSON.stringify({ fields: [{ label: 'Rating', type: 'number' }] }),
      }),
      context({
        existing: { declared: [status], inherit: true, effective: [status], views: [] },
      }),
    );
    expect(model.headline).toBe(
      'I will add 1 field to Books: Rating (number). No field is removed or changed.',
    );
    expect(model.counts).toMatchObject({ fields: 1, views: 0, writes: 1 });
  });

  it('reports a missing due date value before describing set_recurrence', () => {
    const dueDate = {
      key: 'due_date',
      label: 'Due date',
      type: 'due_date',
      options: [],
      required: false,
    };
    const model = describeToolCall(
      args({
        operation: 'set_recurrence',
        itemId: 'item-1',
        specJson: JSON.stringify({ frequency: 'weekly', interval: 2, weekdays: [1, 4] }),
      }),
      context({
        existing: { declared: [dueDate], inherit: true, effective: [dueDate], views: [] },
      }),
    );
    expect(model.headline).toBe('I cannot run this request as written.');
    expect(
      model.problems.some((problem) => problem.code === 'recurrence-needs-due-date-value'),
    ).toBe(true);
  });
});

describe('describeToolCall - note body edits', () => {
  const scan = {
    unresolvedWikiLinks: 0,
    unresolvedObsidianEmbeds: 0,
    unresolvedLocalImages: 0,
    unsupportedImageAddresses: 0,
    inlineImagesFlattened: 0,
  };
  const section = {
    scope: 'section' as const,
    before: '## Budget\n\nTotal is 400.',
    after: '## Budget\n\nTotal is 450.',
    blocksRemoved: 1,
    blocksAdded: 2,
    losses: [{ kind: 'color-dropped', detail: 'A text-colour mark was dropped.' }],
    markdownChanges: scan,
    fingerprint: 'f',
  };
  const passage = {
    scope: 'list item' as const,
    before: 'Meet at teh station.',
    after: 'Meet at the station.',
    beforeRange: { start: 9, end: 10 },
    afterRange: { start: 9, end: 10 },
    blocksRemoved: 1,
    blocksAdded: 1,
    losses: [],
    markdownChanges: scan,
    fingerprint: 'g',
  };
  const books = context({ destination: { title: 'Trip plan', path: ['Trip plan'] } });

  it('warns how many places of syntax stay as plain text', () => {
    const model = describeToolCall(
      args({ operation: 'replace_section', query: 'Budget', markdown: 'x' }),
      {
        ...books,
        bodyEdit: { ...section, markdownChanges: { ...scan, rawSyntax: { 'html-tag': 2 } } },
      },
    );
    expect(model.warnings.map((w) => w.message)).toContain(
      '2 places of html tag stay as plain text in the new text.',
    );
  });

  it('names the section, the subject and the before and after text, with no block counts', () => {
    const model = describeToolCall(
      args({ operation: 'replace_section', query: 'Budget', markdown: 'Total is 450.' }),
      { ...books, bodyEdit: section },
    );
    expect(model.headline).toBe(
      'I will rewrite the section “Budget” in the linked note. The rest of the note stays as it is.',
    );
    expect(model.bodyEdit).toEqual({
      scope: 'section',
      subject: 'Section “Budget” in Trip plan',
      before: section.before,
      after: section.after,
      blocksRemoved: 1,
      blocksAdded: 2,
      losesFormatting: true,
    });
    expect(model.notes).toEqual([]);
    expect(model.counts.writes).toBe(1);
  });

  it('says what a loss does to the section in the future tense', () => {
    const model = describeToolCall(
      args({ operation: 'replace_section', query: 'Budget', markdown: 'x' }),
      { ...books, bodyEdit: section },
    );
    expect(model.warnings).toEqual([
      {
        path: 'This section',
        code: 'color-dropped',
        message: 'Its text colour is removed. The words stay.',
      },
    ]);
  });

  it('names the block a passage sits in and carries the changed ranges', () => {
    const model = describeToolCall(
      args({ operation: 'replace_passage', query: 'teh', markdown: 'the' }),
      { ...books, bodyEdit: { ...passage, losses: [{ kind: 'alignment-dropped', detail: '' }] } },
    );
    expect(model.headline).toBe(
      'I will change one passage in the linked note. The list item it sits in is rewritten; the rest of the note stays as it is.',
    );
    expect(model.bodyEdit).toMatchObject({
      subject: 'List item with “teh” in Trip plan',
      beforeRange: { start: 9, end: 10 },
      afterRange: { start: 9, end: 10 },
      losesFormatting: true,
    });
    expect(model.warnings).toEqual([
      {
        path: 'This list item',
        code: 'alignment-dropped',
        message: 'Its text alignment goes back to the default.',
      },
    ]);
  });

  it('says a passage is removed when nothing replaces it', () => {
    const model = describeToolCall(
      args({ operation: 'replace_passage', query: 'Meet at teh station.', markdown: '' }),
      { ...books, bodyEdit: { ...passage, scope: 'paragraph', after: '', blocksAdded: 0 } },
    );
    expect(model.headline).toBe(
      'I will remove one passage from the linked note. The paragraph it sits in is removed; the rest of the note stays as it is.',
    );
  });

  it('uses a plain sentence for a loss it has no wording for', () => {
    const model = describeToolCall(args({ operation: 'replace_passage', query: 'teh' }), {
      ...books,
      bodyEdit: { ...passage, scope: 'heading', losses: [{ kind: 'unknown-block', detail: '' }] },
    });
    expect(model.warnings[0]).toMatchObject({
      path: 'This heading',
      message: 'Some of its formatting is removed. The words stay.',
    });
  });

  it('carries no comparison when the edit could not be placed', () => {
    const problem = { path: 'find', code: 'body_edit_refused', message: 'Not found.' };
    const model = describeToolCall(
      args({ operation: 'replace_passage', query: 'teh', markdown: 'the' }),
      context({ problems: [problem] }),
    );
    expect(model.bodyEdit).toBeUndefined();
    expect(model.problems).toEqual([problem]);
  });

  it('drops # marks from a section name and shortens long quoted text', () => {
    const section = describeToolCall(
      args({ operation: 'replace_section', query: '## Budget', markdown: 'x' }),
      context({
        destination: { title: 'Trip plan', path: [] },
        bodyEdit: {
          scope: 'section',
          before: 'a',
          after: 'b',
          blocksRemoved: 1,
          blocksAdded: 1,
          losses: [],
          markdownChanges: {
            unresolvedWikiLinks: 0,
            unresolvedObsidianEmbeds: 0,
            unresolvedLocalImages: 0,
            unsupportedImageAddresses: 0,
            inlineImagesFlattened: 0,
          },
          fingerprint: 'f',
        },
      }),
    );
    expect(section.headline).toBe(
      'I will rewrite the section “Budget” in the linked note. The rest of the note stays as it is.',
    );
    expect(section.bodyEdit?.subject).toBe('Section “Budget” in Trip plan');
    const long = 'Book the venue by Friday and then confirm the caterer for Saturday';
    const passage = describeToolCall(
      args({ operation: 'replace_passage', query: long, markdown: 'x' }),
      context({
        destination: { title: 'Trip plan', path: [] },
        bodyEdit: {
          scope: 'paragraph',
          before: long,
          after: 'x',
          blocksRemoved: 1,
          blocksAdded: 1,
          losses: [],
          markdownChanges: {
            unresolvedWikiLinks: 0,
            unresolvedObsidianEmbeds: 0,
            unresolvedLocalImages: 0,
            unsupportedImageAddresses: 0,
            inlineImagesFlattened: 0,
          },
          fingerprint: 'g',
        },
      }),
    );
    expect(passage.bodyEdit?.subject).toBe(
      'Paragraph with “Book the venue by Friday and then confi…” in Trip plan',
    );
  });
});

describe('describeToolCall - run_action', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const workspace = '11111111-1111-4111-8111-111111111111';

  it('shows the request, the risk and every value, and promises no never-list', () => {
    const commentId = '33333333-3333-4333-8333-333333333333';
    const specJson = JSON.stringify({ path: { itemId: id, commentId } });
    const model = describeToolCall(
      args({ operation: 'run_action', query: 'DeleteComment', specJson }),
      context({ actionRun: parseActionRun('DeleteComment', specJson, workspace) }),
    );
    expect(model.headline).toBe('I will run “DeleteComment” (DeleteComment).');
    expect(model.warnings.map((warning) => warning.message)).toEqual(['This can’t be undone.']);
    expect(model.notes).toContain(`DELETE /api/v1/items/${id}/comments/${commentId}`);
    expect(model.neverDoes).toEqual([]);
  });

  it('lists every row of a batch write with its new start and end on one card', () => {
    const a = '33333333-3333-4333-8333-333333333333';
    const b = '44444444-4444-4444-8444-444444444444';
    const parent = '55555555-5555-4555-8555-555555555555';
    const row = (itemId: string, start: string, end: string) => ({
      parentId: parent,
      itemId,
      properties: { start, end },
    });
    const specJson = JSON.stringify({
      path: { workspaceId: workspace },
      body: {
        rows: [
          row(
            a,
            '2026-12-01T09:00:00+01:00[Europe/Paris]',
            '2026-12-01T10:00:00+01:00[Europe/Paris]',
          ),
          row(
            b,
            '2026-12-01T10:30:00+01:00[Europe/Paris]',
            '2026-12-01T11:00:00+01:00[Europe/Paris]',
          ),
        ],
      },
    });
    const model = describeToolCall(
      args({ operation: 'run_action', query: 'BatchRecords', specJson }),
      context({ actionRun: parseActionRun('BatchRecords', specJson, workspace) }),
    );
    expect(model.notes).toContain(
      `1. ${a}: start 2026-12-01T09:00:00+01:00[Europe/Paris], end 2026-12-01T10:00:00+01:00[Europe/Paris]`,
    );
    expect(model.notes).toContain(
      `2. ${b}: start 2026-12-01T10:30:00+01:00[Europe/Paris], end 2026-12-01T11:00:00+01:00[Europe/Paris]`,
    );
    expect(model.counts.writes).toBe(1);
  });

  it('names each batch row by its item title and shows a title or type the row sets', () => {
    const a = '33333333-3333-4333-8333-333333333333';
    const specJson = JSON.stringify({
      path: { workspaceId: workspace },
      body: { rows: [{ itemId: a, title: 'Call dentist', properties: { start: 'x' } }] },
    });
    const actionRun = {
      ...parseActionRun('BatchRecords', specJson, workspace),
      titles: { [a]: 'Pay rent' },
    };
    const model = describeToolCall(
      args({ operation: 'run_action', query: 'BatchRecords', specJson }),
      context({ actionRun }),
    );
    expect(model.notes).toContain(`1. “Pay rent” ${a}: title Call dentist, start x`);
  });
});

describe('CreateAutomation by a pet', () => {
  it.each(['CreateAutomation', 'UpdateAutomation'])(
    'shows the saved state and schedule before approving %s',
    (query) => {
      const workspace = '11111111-1111-4111-8111-111111111111';
      const scopeItemId = '22222222-2222-4222-8222-222222222222';
      const rule = {
        name: 'Weekly review',
        scopeItemId,
        enabled: false,
        trigger: {
          type: 'schedule',
          freq: 'weekly',
          weekdays: ['mo', 'fr'],
          interval: 1,
          time: '09:15',
          timeZone: 'Europe/Paris',
        },
        actions: [{ type: 'start_pet_run', brief: 'Check the queue' }],
      };
      const specJson = JSON.stringify(
        query === 'CreateAutomation'
          ? { body: rule }
          : { path: { ruleId: scopeItemId }, body: { rule, expectedRevision: 2 } },
      );
      const run = parseActionRun(query, specJson, workspace);
      const model = describeToolCall(
        args({ operation: 'run_action', query, specJson }),
        context({ actionRun: run }),
      );
      expect(model.headline).toContain('“Weekly review”');
      expect(model.headline).toContain('disabled');
      expect(model.notes).toContain('Every Monday and Friday at 09:15 Europe/Paris.');
      expect(model.notes.join(' ')).toContain('is disabled and will not run');
      expect(model.notes.join(' ')).toContain('Check the queue');
      const withStart = JSON.stringify({
        body: { ...rule, trigger: { ...rule.trigger, startDate: '2045-01-01' } },
      });
      const withStartModel = describeToolCall(
        args({ operation: 'run_action', query: 'CreateAutomation', specJson: withStart }),
        context({ actionRun: parseActionRun('CreateAutomation', withStart, workspace) }),
      );
      expect(withStartModel.notes).not.toContain('Every Monday and Friday at 09:15 Europe/Paris.');
      expect(withStartModel.notes.join(' ')).toContain('2045-01-01');
      expect(model.notes.join(' ')).toContain(scopeItemId);
      expect(model.notes.join(' ')).toContain(query === 'CreateAutomation' ? 'POST' : 'PUT');
    },
  );

  it('makes enabled notifications explicit and escapes misleading names', () => {
    const specJson = JSON.stringify({
      body: {
        name: 'Audit\u202E report',
        enabled: true,
        trigger: { type: 'schedule', freq: 'daily', time: '08:30', interval: 1, timeZone: 'UTC' },
        actions: [{ type: 'notify', title: 'Morning' }],
      },
    });
    const run = parseActionRun(
      'CreateAutomation',
      specJson,
      '11111111-1111-4111-8111-111111111111',
    );
    const model = describeToolCall(
      args({ operation: 'run_action', query: 'CreateAutomation', specJson }),
      context({ actionRun: run }),
    );
    expect(model.headline).toContain('enabled');
    expect(model.headline).not.toContain('\u202E');
    expect(model.notes).toContain('Every day at 08:30 UTC.');
    expect(model.notes.join(' ')).not.toContain('turn it on');
  });

  it('refuses to enable a pet routine through either the flat or nested action', () => {
    const workspace = '11111111-1111-4111-8111-111111111111';
    const action = {
      type: 'start_pet_run',
      brief: 'Review the board',
      autoWrites: ['records.upsert'],
      webDomains: ['example.test'],
    };
    const rule = {
      name: 'Review',
      enabled: true,
      trigger: { type: 'message_received' },
      actions: [action],
    };
    const update = (value: object) =>
      parseActionRun(
        'UpdateAutomation',
        JSON.stringify({
          path: { ruleId: '22222222-2222-4222-8222-222222222222' },
          body: { expectedRevision: 4, rule: value },
        }),
        workspace,
      );
    expect(() =>
      parseActionRun('CreateAutomation', JSON.stringify({ body: rule }), workspace),
    ).toThrow(/disabled draft/);
    expect(() => update(rule)).toThrow(/disabled draft/);
    const paused = update({ ...rule, enabled: false });
    expect(paused.call.body).toEqual({
      expectedRevision: 4,
      rule: { ...rule, enabled: false, actions: [{ type: action.type, brief: action.brief }] },
    });
    expect(
      update({ ...rule, actions: [{ type: 'notify', title: 'Ready' }] }).call.body,
    ).toMatchObject({ rule: { enabled: true } });
  });
  it('drops unattended writes and web domains from an event-started pet run only', () => {
    const run = (trigger: object) =>
      parseActionRun(
        'CreateAutomation',
        JSON.stringify({
          body: {
            enabled: false,
            trigger,
            actions: [
              {
                type: 'start_pet_run',
                brief: 'b',
                autoWrites: ['records.upsert'],
                webDomains: ['a.test'],
              },
              { type: 'notify', title: 't' },
            ],
          },
        }),
        '11111111-1111-4111-8111-111111111111',
      ).call.body as { actions: Record<string, unknown>[] };
    expect(run({ type: 'message_received' }).actions[0]).toEqual({
      type: 'start_pet_run',
      brief: 'b',
    });
    expect(run({ type: 'schedule', freq: 'daily' }).actions[0]).toHaveProperty('autoWrites');
  });
});

describe('BeginExport by a pet', () => {
  const workspace = '11111111-1111-4111-8111-111111111111';
  const itemId = '0198aaaa-0000-7000-8000-000000000001';
  const body = { itemId, format: 'docx', scope: 'item', idempotencyKey: 'k1' };

  it('is offered and always exports to a file item', () => {
    expect(findActions('export docx').actions.map((a) => a.id)).toContain('BeginExport');
    const run = parseActionRun('BeginExport', JSON.stringify({ body }), workspace);
    expect(run.call.body).toMatchObject({ itemId, toFile: true });
  });

  it('fills the conversation workspace into a path that needs one, and refuses another', () => {
    const body = { trigger: { type: 'date_arrives' } };
    const run = parseActionRun('CreateAutomation', JSON.stringify({ body }), workspace);
    expect(run.call.path).toEqual({ workspaceId: workspace });
    expect(() =>
      parseActionRun(
        'CreateAutomation',
        JSON.stringify({ path: { workspaceId: 'other' }, body }),
        workspace,
      ),
    ).toThrow();
  });

  it('checks an item key whatever its case', async () => {
    const run = parseActionRun(
      'BeginExport',
      JSON.stringify({ body: { ...body, itemId: undefined, ITEMID: itemId } }),
      workspace,
    );
    const check = vi.fn(() => Promise.resolve());
    await confineActionRun({} as never, run, workspace, check, AbortSignal.timeout(1000));
    expect(check).toHaveBeenCalledWith(itemId);
  });

  it('refuses an item the workspace check rejects', async () => {
    const run = parseActionRun('BeginExport', JSON.stringify({ body }), workspace);
    const check = () => Promise.reject(new Error('other workspace'));
    await expect(
      confineActionRun({} as never, run, workspace, check, AbortSignal.timeout(1000)),
    ).rejects.toThrow('other workspace');
  });
});

describe('describeToolCall - view control', () => {
  const view = (id: string, kind: 'list' | 'custom' = 'list') => ({
    id,
    name: id.toUpperCase(),
    kind,
    columns: [],
    groupBy: null,
    groupOrder: [],
    dateProperty: null,
    endDateProperty: null,
    sortBy: null,
    sortDescending: false,
    mode: null,
    coverProperty: null,
    cardSize: null,
    layout: null,
    filters: [],
    ...(kind === 'custom' ? { program: 'root = Stack([Text("a")])' } : {}),
  });
  const existing = (views: ReturnType<typeof view>[]) =>
    context({ existing: { declared: [], effective: [], inherit: true, views, version: 'v' } });

  it('remove_view says which view goes and that the others stay', () => {
    const model = describeToolCall(
      args({ operation: 'remove_view', itemId: 'i', specJson: '{"viewId":"b"}' }),
      existing([view('a'), view('b')]),
    );
    expect(model.problems).toEqual([]);
    expect(model.headline).toContain('remove the B view');
    expect(model.neverDoes).not.toContain('Delete a view');
  });

  it('remove_view refuses the last view', () => {
    const model = describeToolCall(
      args({ operation: 'remove_view', itemId: 'i', specJson: '{"viewId":"a"}' }),
      existing([view('a')]),
    );
    expect(model.problems[0]?.message).toContain('only view');
  });

  it('update_view refuses a custom program the library cannot parse', () => {
    const model = describeToolCall(
      args({
        operation: 'update_view',
        itemId: 'i',
        specJson: JSON.stringify({ viewId: 'c', patch: { program: 'root = Stack([Gauge(1)])' } }),
      }),
      existing([view('c', 'custom')]),
    );
    expect(model.problems[0]?.message).toContain('Gauge');
  });
});

describe('describeToolCall - edit_canvas', () => {
  const plan = {
    elements: [
      { id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 50 },
      { id: 'b', type: 'ellipse', x: 200, y: 0, width: 100, height: 50 },
      { id: 'a-t', type: 'text', text: 'Start', containerId: 'a' },
      { id: 'ab', type: 'arrow', from: 'a', to: 'b' },
    ],
    update: [{ id: 'old', x: 10 }],
    remove: ['gone'],
    clear: false,
  };

  it('says in plain words what will be added, changed and removed', () => {
    const model = describeToolCall(
      args({ operation: 'edit_canvas', itemId: 'c', specJson: JSON.stringify(plan) }),
      context(),
    );
    expect(model.problems).toEqual([]);
    expect(model.notes).toEqual([
      'Adds 2 shapes, 1 text labels and 1 arrows.',
      'Changes 1 existing elements.',
      'Removes 1 named elements.',
    ]);
    expect(model.counts.writes).toBe(1);
  });

  it('lists a problem, not a card, for a plan the canvas schema refuses', () => {
    const model = describeToolCall(
      args({
        operation: 'edit_canvas',
        itemId: 'c',
        specJson: '{"elements":[{"id":"x","type":"blob"}]}',
      }),
      context(),
    );
    expect(model.headline).toBe('I cannot run this request as written.');
    expect(model.problems[0]?.code).toBe('invalid_plan');
  });
});
