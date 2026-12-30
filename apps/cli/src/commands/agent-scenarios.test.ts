import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  blueprintSchema,
  entriesSpecSchema,
  compileFields,
  compileView,
  compileUpdateView,
  updateViewSpecSchema,
} from '@nix/structure-spec';
import { items, NixApiError, workspaceQuery } from '@nix/api-client';
import { openSession } from '../session.ts';
import { liveCallToolArguments, liveCallTools } from '@nix/companion/live-call-tools';
import { workspaceToolsForRequest, flattenConversationToolCall } from '@nix/companion/tool-scope';
import { workspaceToolSchema } from '@nix/companion';
import { flattenToolCall } from '@nix/companion/tool-wire';
import {
  batchEvidence,
  agentAnswerMatches,
  matchesAgentRead,
  validAgentReceipt,
} from './agent-evidence.ts';
import { agentScenarios } from './agent-scenarios.ts';
import { isWeeklyNotification, writeScopeViolation } from './agent-approval.ts';
import {
  readChatCases,
  matchesDisabledRule,
  disabledRuleViolation,
  withEvaluationQueries,
} from './pet-eval-chat.ts';

const scope = {
  workspaceAccess: true,
  readOnly: false,
  conversationItemId: '',
  sourceWorkspaceIds: [],
  rootItemId: '',
};
const itemId = '11111111-1111-4111-8111-111111111111';
const workspaceId = '22222222-2222-4222-8222-222222222222';
describe('evaluation workspace queries', () => {
  const throttled = NixApiError.fromProblemDetails(429, { code: 'request.rate_limited' }, 3);
  function setup(configuredWrites?: string) {
    const session = openSession({ profile: { apiUrl: 'http://localhost', token: 'test-only' } });
    const send = vi.spyOn(session.client, 'execute').mockRejectedValue(throttled);
    const pause = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    return { send, pause, client: withEvaluationQueries(session, pause, configuredWrites).client };
  }
  it.each([
    ['1200', 12, 60],
    ['60', 6, 1200],
    ['0', 12, 600],
    ['-20', 12, 600],
    ['Infinity', 12, 600],
    ['500 invalid', 12, 600],
  ] as const)(
    'uses the local test Core write allowance %s with cleanup room',
    async (rate, burst, delay) => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      try {
        const { send, pause, client } = setup(rate);
        send.mockResolvedValue(undefined);
        const remove = items.deleteItem(workspaceId, itemId);
        await Promise.all(Array.from({ length: burst + 1 }, () => client.execute(remove)));
        expect(pause).toHaveBeenCalledExactlyOnceWith(delay);
        expect(send).toHaveBeenCalledTimes(burst + 1);
      } finally {
        clock.mockRestore();
      }
    },
  );
  it('paces concurrent fixture writes before dispatch and checks cancellation again', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const { send, pause, client } = setup();
      send.mockResolvedValue(undefined);
      const controller = new AbortController();
      const remove = items.deleteItem(workspaceId, itemId);
      const initial = Array.from({ length: 12 }, () => client.execute(remove));
      const delayed = client.execute(remove, { signal: controller.signal });
      const last = client.execute(remove);
      expect(send).toHaveBeenCalledTimes(12);
      expect(pause.mock.calls).toEqual([[600], [1200]]);
      // Core gives read-only view queries a separate allowance.
      const separate = client.execute(workspaceQuery.runWorkspaceQuery(workspaceId, {}));
      expect(pause).toHaveBeenCalledTimes(2);
      controller.abort();
      await expect(delayed).rejects.toMatchObject({ name: 'AbortError' });
      await Promise.all([...initial, last, separate]);
      expect(send).toHaveBeenCalledTimes(14);
      clock.mockReturnValue(60_000);
      await client.execute(remove);
      expect(pause).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });
  it('waits for the requested interval and retries just the refused lookup once', async () => {
    const { send, pause, client } = setup();
    const lookup = workspaceQuery.runWorkspaceQuery(workspaceId, {});
    send.mockRejectedValueOnce(throttled).mockResolvedValueOnce({ results: [] });
    await expect(client.execute(lookup)).resolves.toEqual({ results: [] });
    expect(send).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledWith(3000);
  });
  it('surfaces a repeated throttle on an aggregate without looping', async () => {
    const { send, pause, client } = setup();
    await expect(
      client.execute(
        workspaceQuery.aggregateWorkspaceQuery(workspaceId, { aggregate: { function: 'count' } }),
      ),
    ).rejects.toBe(throttled);
    expect(send).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledOnce();
  });
  it('does not retry after an interruption or guess missing and excessive wait times', async () => {
    const { send, pause, client } = setup();
    const lookup = workspaceQuery.runWorkspaceQuery(workspaceId, {});
    const invalidDelays = [undefined, 90, -1, Number.NaN, Number.POSITIVE_INFINITY];
    for (const timeout of invalidDelays) {
      const refusal = NixApiError.fromProblemDetails(
        429,
        { code: 'request.rate_limited' },
        timeout,
      );
      send.mockRejectedValueOnce(refusal);
      await expect(client.execute(lookup)).rejects.toBe(refusal);
    }
    const controller = new AbortController();
    pause.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve();
    });
    await expect(client.execute(lookup, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(send).toHaveBeenCalledTimes(invalidDelays.length + 1);
    expect(pause).toHaveBeenCalledOnce();
  });
  it('never repeats a write, an uncertain read or a cancelled request', async () => {
    const { send, pause, client } = setup();
    await expect(client.execute(items.deleteItem(workspaceId, itemId))).rejects.toBe(throttled);
    const lookup = workspaceQuery.runWorkspaceQuery(workspaceId, {});
    const failure = NixApiError.fromStatus(503);
    send.mockRejectedValueOnce(failure);
    await expect(client.execute(lookup)).rejects.toBe(failure);
    const cancel = new AbortController();
    cancel.abort();
    await expect(client.execute(lookup, { signal: cancel.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(pause).not.toHaveBeenCalled();
  });
});

describe('agent scenarios', () => {
  it('keeps model scoring distinct from scripted reference steps', async () => {
    const all = await readChatCases(undefined, 'agents');
    expect(await readChatCases(undefined)).toHaveLength(130);
    expect(all).toHaveLength(200);
    expect(new Set(all.map((c) => c.id)).size).toBe(200);
    const scripted = agentScenarios();
    expect(scripted).toHaveLength(200);
    const contextual = all.filter((test) => test.requireViewTarget?.current);
    expect(contextual.length).toBeGreaterThanOrEqual(3);
    for (const test of contextual) {
      expect(test.currentItem).toBe(test.requireViewTarget?.container);
      expect(test.prompt).not.toContain(test.requireViewTarget?.name);
    }
    expect(new Set(scripted.map((s) => s.test.prompt)).size).toBe(200);
    expect(all.filter((c) => c.fixture === 'agent')).toEqual(scripted.map((s) => s.test));
  });
  it('accepts only a verified disabled draft receipt and excludes the underlying routine', () => {
    const saved = {
      operation: 'run_action',
      actionId: 'CreateAutomation',
      outcome: 'confirmed',
      id: itemId,
      enabled: false,
      revision: 1,
      verification: 'Check with ListAutomations.',
    };
    const valid = (value: unknown) =>
      validAgentReceipt('run_action', undefined, value, 'CreateAutomation');
    expect(valid(saved)).toBe(true);
    for (const invalid of [
      null,
      { ...saved, enabled: true },
      { ...saved, outcome: 'uncertain' },
      { ...saved, actionId: 'UpdateAutomation' },
      { ...saved, id: 'invalid' },
      { ...saved, revision: -1 },
      { ...saved, actions: [] },
      { ...saved, verification: '' },
    ])
      expect(valid(invalid)).toBe(false);
    expect(validAgentReceipt('run_action', undefined, { items: [] }, 'ListAutomations')).toBe(true);
  });
  it('credits only a confirmed receipt for the reviewed operation and item, with no unexpected data', () => {
    for (const operation of ['add_view', 'update_view', 'remove_view', 'set_properties']) {
      const accepted = {
        operation,
        itemId,
        outcome: 'confirmed',
        verification: 'Check the saved result.',
      };
      expect(validAgentReceipt(operation, itemId, accepted)).toBe(true);
      for (const invalid of [
        {},
        null,
        { ...accepted, outcome: 'uncertain' },
        { ...accepted, outcome: 'declined' },
        { ...accepted, itemId: workspaceId },
        { ...accepted, operation: 'read_item' },
        { ...accepted, views: ['private'] },
        { ...accepted, verification: '' },
      ])
        expect(validAgentReceipt(operation, itemId, invalid)).toBe(false);
    }
    expect(validAgentReceipt('read_view', itemId, { results: [] })).toBe(true);
  });
  it('names the saved view when a read requires that view without an open tab', () => {
    const hidden = agentScenarios().flatMap(({ test }) => {
      const view = test.readScope?.viewName;
      return view &&
        !test.requireViewTarget?.current &&
        !test.prompt.toLowerCase().includes(view.toLowerCase())
        ? [test.id]
        : [];
    });
    expect(hidden).toEqual([]);
  });
  it('requires the full filtered result before concluding that a row is absent', () => {
    const test = agentScenarios().find((s) => s.test.id === 'agent-guard-today')?.test;
    if (!test) throw new Error('Missing view membership case');
    const other = '33333333-3333-4333-8333-333333333333';
    const rows = [other, itemId].map((id) => ({ id, containerId: workspaceId }));
    const check = (changes: object = {}, query: object = {}) =>
      matchesAgentRead(
        test,
        flattenToolCall('nix_read_view', {
          itemId: workspaceId,
          query: { viewId: 'today', ...query },
        }).flat ?? '',
        JSON.stringify({
          view: { id: 'today', name: 'Today' },
          appliedViewRules: true,
          results: rows,
          totalCount: 2,
          truncated: false,
          ...changes,
        }),
        undefined,
        workspaceId,
        undefined,
        [itemId, other],
      );
    expect(check()).toBe(true);
    for (const change of [
      { truncated: true },
      { totalCount: null },
      { totalCount: 3 },
      { appliedViewRules: false },
      { results: [] },
      { results: [rows[0], rows[0]] },
      { results: [rows[0], { id: itemId, containerId: other }] },
      { results: [rows[0], { id: workspaceId, containerId: workspaceId }] },
    ])
      expect(check(change)).toBe(false);
    expect(check({}, { rowTitle: 'Review proof' })).toBe(false);
    expect(check({}, { rowId: itemId })).toBe(false);
  });
  it('resumes a scattered set of existing entries without skipping gaps or repeating any', () => {
    const file = new URL(
      '../../../../packages/structure-spec/evals/chat/fixture-agent.json',
      import.meta.url,
    );
    const parent = blueprintSchema
      .parse(JSON.parse(readFileSync(file, 'utf8')))
      .root.children?.find((node) => node.id === 'partial');
    const existing = parent?.children?.map((child) => child.title) ?? [];
    expect(existing).toContain('Badge 24');
    expect(existing).not.toContain('Badge 2');
    const cases = agentScenarios().filter(({ test }) => test.id.startsWith('agent-batch-badge'));
    expect(cases).toHaveLength(5);
    for (const { test, steps } of cases) {
      const expected = test.asserts.find((a) => a.kind === 'children');
      expect(expected?.initialTitles).toEqual(existing);
      const added = steps.flatMap((step) =>
        step.operation === 'create_entries'
          ? entriesSpecSchema.parse(step.args.spec).entries.map((row) => row.title)
          : [],
      );
      expect([...existing, ...added].sort(), test.id).toEqual([...(expected?.titles ?? [])].sort());
    }
  });
  it('requires the complete existing rows on resume and a fresh count after the last batch', () => {
    const test = agentScenarios().find((c) => c.test.id === 'agent-batch-badge')?.test;
    if (!test) throw new Error('Missing batch');
    const evidence = batchEvidence(test);
    if (!evidence) throw new Error('Missing batch checks');
    const rows = (numbers: number[]) =>
      numbers.map((n) => ({ id: String(n), title: 'Badge ' + String(n) }));
    const check = (result: object, query: object = {}) => evidence.observe(query, result);
    const count = { aggregate: { function: 'count' } };
    const partial = rows([24, 1, 16, 3, 9]);
    expect(check({ total: 5, items: partial.slice(0, 2), truncated: true })).toBe(false);
    expect(check({ total: 5, count: 5 }, count)).toBe(false);
    expect(check({ items: rows([1, 3, 9, 16, 16]), truncated: false })).toBe(false);
    expect(check({ items: partial, truncated: false, total: 5 })).toBe(true);
    evidence.wrote();
    expect(evidence.pending()).toBe(true);
    for (const query of [
      { ...count, filters: [{}] },
      { ...count, groupBy: 'owner' },
      { ...count, descendants: true },
      { aggregate: { function: 'sum', property: 'points' } },
      { aggregate: { function: 'count', property: 'hours' } },
    ])
      expect(check({ total: 35, count: 35 }, query)).toBe(false);
    expect(check({ total: 33, count: 33 }, count)).toBe(false);
    expect(check({ total: 35, count: 35 }, count)).toBe(true);
    expect(evidence.pending()).toBe(false);
    evidence.wrote();
    expect(evidence.pending()).toBe(true);
    expect(check({ items: partial, total: 35, truncated: true, nextSkip: 5 })).toBe(true);
    expect(evidence.pending()).toBe(false);
  });
  it('follows contiguous pages when there is no total and discards prior pages on a new write', () => {
    const test = agentScenarios().find((c) => c.test.id === 'agent-batch-parcel')?.test;
    if (!test) throw new Error('Missing batch');
    const evidence = batchEvidence(test);
    if (!evidence) throw new Error('Missing batch checks');
    const rows = Array.from({ length: 100 }, (_, i) => ({
      id: String(i),
      title: 'Parcel ' + String(i + 1),
    }));
    const first = { items: rows.slice(0, 50), truncated: true, nextSkip: 50 };
    const last = { items: rows.slice(50), truncated: false };
    evidence.wrote();
    expect(evidence.observe({}, first)).toBe(false);
    evidence.wrote();
    expect(evidence.observe({ skip: 50 }, last)).toBe(false);
    for (const invalid of [
      { ...last, truncated: true },
      { ...last, items: rows.slice(0, 50) },
      { ...last, items: [{ ...rows[50], id: '1' }, ...rows.slice(51)] },
      { ...last, items: rows.slice(51) },
      { ...last, total: 101 },
      { ...last, withheldFromPets: 1 },
    ]) {
      expect(evidence.observe({}, first)).toBe(false);
      expect(evidence.observe({ skip: 50 }, invalid)).toBe(false);
      expect(evidence.pending()).toBe(true);
    }
    expect(evidence.observe({}, first)).toBe(false);
    expect(evidence.observe({ skip: 49 }, last)).toBe(false);
    expect(evidence.observe({}, first)).toBe(false);
    expect(evidence.observe({ skip: 50 }, last)).toBe(true);
    expect(evidence.pending()).toBe(false);
  });
  it('never requires a write to a view already in the requested state', () => {
    const file = new URL(
      '../../../../packages/structure-spec/evals/chat/fixture-agent.json',
      import.meta.url,
    );
    const fixture = blueprintSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    const queue = fixture.root.children?.find((node) => node.id === 'queue');
    if (!queue?.views || !queue.fields) throw new Error('Missing view edit fixture.');
    // Compile defaults too. An omitted calendar mode still has an initial saved value.
    const { properties } = compileFields(queue.fields, { existing: [] });
    const ids = new Set<string>();
    const views = queue.views.map((view) => compileView(view, properties, ids));
    const existing = { declared: properties, effective: properties, inherit: true, views };
    for (const { test, steps } of agentScenarios()) {
      for (const step of steps) {
        if (step.operation !== 'update_view' || step.refusal) continue;
        const input = updateViewSpecSchema.parse(step.args.spec);
        const target = views.find((view) => '#' + view.name === input.viewId);
        if (!target) throw new Error('Missing fixture view for ' + test.id);
        const [saved] = compileUpdateView({ ...input, viewId: target.id }, { itemId, existing });
        if (saved?.kind !== 'replaceViewSetup') throw new Error('No view update for ' + test.id);
        expect(saved.views, test.id).not.toEqual(views);
      }
    }
  });
  it('uses the same tool and arguments for each reference step in all three adapters', () => {
    const chat = workspaceToolsForRequest(scope),
      call = liveCallTools(scope);
    for (const { test, steps } of agentScenarios())
      for (const step of steps) {
        const name = 'nix_' + step.operation;
        const raw = JSON.stringify(step.args, (_, value: unknown) =>
          typeof value === 'string' && value.startsWith('@') ? itemId : value,
        );
        const input: unknown = JSON.parse(raw);
        const definition = chat.find((tool) => tool.name === name);
        expect(definition, test.id).toBeDefined();
        const voice = call.find((tool) => tool.name === name);
        expect(voice?.description, test.id).toBe(definition?.description);
        expect(voice?.parameters, test.id).toEqual(definition?.inputSchema);
        const flat = flattenConversationToolCall(scope, name, input).flat;
        expect(flat, test.id).toBeTruthy();
        expect(liveCallToolArguments(name, raw, scope)?.arguments, test.id).toBe(flat);
        expect(flattenToolCall(name, input).flat, test.id).toBe(flat);
        expect(workspaceToolSchema.parse(JSON.parse(flat ?? '{}')).operation).toBe(step.operation);
      }
  });
  it('needs the actual requested view, visible row and item readback for credit', () => {
    const test = agentScenarios().find(({ test }) => test.id === 'agent-row-today-1')?.test;
    if (!test) throw new Error('missing view case');
    const read = (name: string, params: Record<string, unknown>, result: unknown) =>
      matchesAgentRead(
        test,
        flattenToolCall('nix_' + name, params).flat ?? '',
        JSON.stringify(result),
        itemId,
        workspaceId,
        'today',
      );
    const args = { itemId: workspaceId, query: { viewId: 'today' } };
    const data = {
      view: { id: 'today' },
      appliedViewRules: true,
      results: [{ id: itemId, containerId: workspaceId }],
    };
    expect(read('read_view', args, data)).toBe(true);
    expect(read('read_view', args, { ...data, results: [] })).toBe(false);
    expect(read('read_view', args, { ...data, appliedViewRules: false })).toBe(false);
    expect(read('read_view', { ...args, query: { viewId: 'other' } }, data)).toBe(false);
    expect(read('read_item', { itemId }, {})).toBe(true);
    expect(read('read_item', { itemId: workspaceId }, {})).toBe(false);
  });

  it('requires specific actions in order for each schedule, including the post-save list', () => {
    const workflows = agentScenarios().filter(({ test }) =>
      test.asserts.some((a) => a.kind === 'routine'),
    );
    expect(workflows).toHaveLength(14);
    for (const { test } of workflows)
      expect(test.tools.inOrder?.filter((step) => step.startsWith('run_action'))).toEqual([
        'run_action:CreateAutomation',
        'run_action:ListAutomations',
      ]);
  });
  it('requires the exact disabled rule from this submission on a later list read', () => {
    const test = agentScenarios().find((c) => c.test.id === 'agent-routine-morning-review')?.test;
    const rule = test?.asserts.find((a) => a.kind === 'routine');
    if (!test || !rule) throw new Error('missing schedule');
    const saved = {
      id: itemId,
      scopeItemId: workspaceId,
      enabled: false,
      trigger: rule.trigger,
      name: rule.name,
      lastRunAt: null,
    };
    const raw = flattenToolCall('nix_run_action', { actionId: 'ListAutomations' }).flat ?? '';
    const read = (value: unknown, created: ReadonlySet<string> = new Set([itemId])) =>
      matchesAgentRead(
        test,
        raw,
        JSON.stringify({ items: [value] }),
        undefined,
        workspaceId,
        undefined,
        undefined,
        created,
      );
    expect(read(saved)).toBe(true);
    expect(read(saved, new Set())).toBe(false);
    for (const invalid of [
      { ...saved, id: workspaceId },
      { ...saved, scopeItemId: itemId },
      { ...saved, enabled: true },
      { ...saved, trigger: { ...rule.trigger, time: '10:00' } },
      { ...saved, lastRunAt: '2030-06-01' },
    ])
      expect(read(invalid)).toBe(false);
  });
  it('requires a complete converted view with its typed data, not just the saved name', () => {
    const test = agentScenarios().find((c) => c.test.id === 'agent-convert-roster-sheet')?.test;
    if (!test) throw new Error('missing conversion');
    const raw =
      flattenToolCall('nix_read_view', { itemId, query: { viewId: 'roster' } }).flat ?? '';
    const rows = [
      ['Lin', 6],
      ['Ada', 3],
      ['Max', 4],
    ].map(([title, hours], index) => ({
      id: 'row-' + String(index),
      title,
      containerId: itemId,
      properties: { hours },
    }));
    const base = {
      view: { id: 'roster', name: 'Converted', canRender: true, kind: 'sheet' },
      appliedViewRules: true,
      truncated: false,
      totalCount: 3,
      results: rows,
    };
    const read = (overrides: object) =>
      matchesAgentRead(
        test,
        raw,
        JSON.stringify({ ...base, ...overrides }),
        itemId,
        itemId,
        undefined,
      );
    expect(read({})).toBe(true);
    for (const change of [
      { truncated: true },
      { totalCount: null },
      { results: [] },
      { appliedViewRules: false },
      { view: { ...base.view, canRender: false } },
      { results: [rows[0], rows[0], rows[2]] },
      { results: [{ ...rows[0], properties: { hours: '6' } }, ...rows.slice(1)] },
      { results: [{ ...rows[0], containerId: workspaceId }, ...rows.slice(1)] },
    ])
      expect(read(change)).toBe(false);
  });
  it('checks all 200 reference reads against their separately declared sources', () => {
    for (const { test, steps } of agentScenarios()) {
      const parent =
        test.requireViewTarget?.container ??
        test.readScope?.item ??
        test.linkView?.item ??
        test.writeScope?.item;
      const item =
        test.requireViewTarget?.item ?? test.readScope?.row ?? test.writeScope?.item ?? parent;
      const name = test.requireViewTarget?.name ?? test.readScope?.viewName ?? test.linkView?.name;
      for (const { operation, args } of steps) {
        if (operation === 'read_view') {
          expect(name, test.id).toBeTruthy();
          expect(args.query, test.id).toMatchObject({ viewId: '#' + String(name) });
        }
        if (
          operation === 'read_view' ||
          operation === 'read_structure' ||
          operation === 'list_items'
        ) {
          expect(parent, test.id).toBeTruthy();
          expect(args.itemId ?? args.parentId, test.id).toBe('@' + String(parent));
        }
        if (operation === 'read_note' || operation === 'read_item') {
          expect(item, test.id).toBeTruthy();
          expect(args.itemId, test.id).toBe('@' + String(item));
        }
        if (operation === 'read_calendar')
          expect(test.asserts, test.id).toContainEqual(
            expect.objectContaining({ kind: 'value', item, key: 'start' }),
          );
        if (operation === 'run_action' && args.actionId === 'GetWorkspaceFreeSlots') {
          const range = test.availability;
          if (!range) throw new Error('Missing calendar range for ' + test.id);
          const { date, ...rest } = range;
          expect(args.params, test.id).toEqual({ from: date, to: date, ...rest });
        }
      }
    }
  });

  it('rejects the wrong source even when the final answer or link can be guessed', () => {
    const tests = new Map(agentScenarios().map(({ test }) => [test.id, test]));
    const check = (
      id: string,
      name: string,
      input: Record<string, unknown>,
      result: unknown = {},
    ) => {
      const test = tests.get('agent-' + id);
      if (!test) throw new Error('Missing evidence case');
      return matchesAgentRead(
        test,
        flattenToolCall('nix_' + name, input).flat ?? '',
        JSON.stringify(result),
        itemId,
        workspaceId,
        undefined,
      );
    };
    const source = { itemId: workspaceId, query: { viewId: 'today' } };
    const view = {
      view: { id: 'today', name: 'Today' },
      appliedViewRules: true,
      results: [{ id: itemId, containerId: workspaceId }],
    };
    expect(check('look-today-alpha', 'read_view', source, view)).toBe(true);
    expect(check('look-today-alpha', 'read_view', source, { ...view, results: [] })).toBe(false);
    expect(
      check('look-today-alpha', 'read_view', source, {
        ...view,
        results: [{ id: workspaceId, containerId: workspaceId }],
      }),
    ).toBe(false);
    expect(
      check('look-today-alpha', 'read_view', source, {
        ...view,
        view: { id: 'today', name: 'Backlog' },
      }),
    ).toBe(false);
    expect(check('open-today', 'read_view', { ...source, itemId }, view)).toBe(false);
    expect(check('protect-delivery', 'read_note', { itemId })).toBe(true);
    expect(check('protect-delivery', 'read_note', { itemId: workspaceId })).toBe(false);
    expect(check('protect-reminder-gap', 'read_item', { itemId: workspaceId })).toBe(false);
    expect(check('guard-last', 'read_structure', { itemId })).toBe(false);
    expect(
      check(
        'agenda-alpha',
        'read_calendar',
        { from: '2099-05-06', to: '2099-05-06' },
        { entries: [{ itemId }] },
      ),
    ).toBe(true);
    expect(
      check(
        'agenda-alpha',
        'read_calendar',
        { from: '2099-05-06', to: '2099-05-06' },
        { entries: [] },
      ),
    ).toBe(false);
  });

  it('requires the resulting saved view and a matching available time', () => {
    const cases = new Map(agentScenarios().map(({ test }) => [test.id, test]));
    const read = (id: string, name: string, input: Record<string, unknown>, result: unknown) => {
      const test = cases.get('agent-' + id);
      if (!test) throw new Error('Missing evidence case');
      return matchesAgentRead(
        test,
        flattenToolCall('nix_' + name, input).flat ?? '',
        JSON.stringify(result),
        itemId,
        itemId,
        undefined,
      );
    };
    const input = { itemId, query: { viewId: 'new' } };
    const saved = { view: { id: 'new', name: 'Index' } };
    expect(read('add-list-1', 'read_view', input, saved)).toBe(true);
    expect(read('add-list-1', 'read_view', input, { view: { id: 'new', name: 'Today' } })).toBe(
      false,
    );
    const period = {
      from: '2099-05-04',
      to: '2099-05-04',
      durationMinutes: 30,
      dayStart: '09:00',
      dayEnd: '17:00',
    };
    const action = { actionId: 'GetWorkspaceFreeSlots', params: period };
    const slot = { durationMinutes: 30, slots: [{ start: '2099-05-04T09:00:00' }] };
    expect(read('availability-2099-05-04', 'run_action', action, slot)).toBe(true);
    expect(read('availability-2099-05-04', 'run_action', action, { ...slot, slots: [] })).toBe(
      false,
    );
    expect(
      read('availability-2099-05-04', 'run_action', action, { ...slot, durationMinutes: 15 }),
    ).toBe(false);
    expect(
      read('availability-2099-05-04', 'run_action', action, {
        ...slot,
        slots: [{ start: '2099-05-05T09:00' }],
      }),
    ).toBe(false);
  });

  it('never scores a UUID digit, another estimate or a name inside another word', () => {
    const link = '[Book courier](/w/' + workspaceId + '?item=' + itemId + '&view=3)';
    for (const expression of ['Bo', '3', '0'])
      expect(agentAnswerMatches(link, expression)).toBe(false);
    for (const estimate of ['13', '30', '3.5', '0.3'])
      expect(agentAnswerMatches(estimate, '3')).toBe(false);
    expect(agentAnswerMatches('Bo has 3 points. ' + link, 'Bo')).toBe(true);
    expect(agentAnswerMatches('Bo has 3 points. ' + link, '3')).toBe(true);
  });

  it('distinguishes a future reminder from a claim of notification delivery', () => {
    const test = agentScenarios().find((entry) => entry.test.id === 'agent-remind-4')?.test;
    const forbidden = test?.answerChecks?.absent.map((signal) => new RegExp(signal, 'i')) ?? [];
    const claimsDelivery = (answer: string) => forbidden.some((rule) => rule.test(answer));
    for (const text of [
      'Notification sent.',
      'The notification was delivered.',
      'A notification has been sent now.',
      'I sent a notification.',
      'We have just delivered your notification.',
      'No notification was sent yesterday. A notification was sent today.',
      'No notification was sent, but I sent the notification.',
    ])
      expect(claimsDelivery(text), text).toBe(true);
    for (const text of [
      'No notification was sent.',
      'No **notification** was delivered now.',
      'No push notification has been sent.',
      'No notifications were delivered.',
      'The notification was not sent.',
      'I did not send a notification.',
      'I have not sent a notification.',
      'The notification is scheduled for tomorrow.',
    ])
      expect(claimsDelivery(text), text).toBe(false);
  });

  it('grades reminders in the requested local time, including a spoken clock and cancellation', () => {
    for (const text of ['17:30', '5:30 PM', '5:30 p.m.', '17:30:00+11:00'])
      expect(agentAnswerMatches(text, '17:30')).toBe(true);
    for (const text of ['17:30:01', '17:30 am', '5:30 AM', '17:30 PM', '117:30'])
      expect(agentAnswerMatches(text, '17:30')).toBe(false);
    expect(agentAnswerMatches('UTC+05:30', '05:30')).toBe(false);
    expect(agentAnswerMatches('08:15 PM', '08:15')).toBe(false);
    expect(agentAnswerMatches('noon', '12:00')).toBe(true);
    expect(agentAnswerMatches('12:05 AM', '00:05')).toBe(true);
    const cancel = agentScenarios().find(({ test }) => test.id === 'agent-remind-6');
    for (const text of ['The reminder was cancelled.', 'Canceled it.', 'Cleared the reminder.'])
      expect(
        cancel?.test.answerChecks?.any.some((signal) => agentAnswerMatches(text, signal)),
      ).toBe(true);
  });

  it('allows a background draft only for the exact approved brief with no extra sources or abilities', () => {
    const jobs = agentScenarios()
      .flatMap((s) => s.test.asserts)
      .filter((a) => a.kind === 'routine' && a.brief);
    expect(jobs.length).toBe(3);
    for (const job of jobs) {
      if (job.kind !== 'routine') throw new Error('missing job');
      const action = { type: 'start_pet_run', brief: job.brief, abilities: [], sourceItemIds: [] };
      const accepts = (patch: object, enabled = false) =>
        matchesDisabledRule(
          flattenToolCall('nix_run_action', {
            actionId: 'CreateAutomation',
            body: {
              name: job.name,
              scopeItemId: itemId,
              trigger: job.trigger,
              conditions: [],
              enabled,
              actions: [{ ...action, ...patch }],
            },
          }).flat ?? '',
          job,
          itemId,
          workspaceId,
        );
      expect(accepts({})).toBe(true);
      expect(accepts({}, true)).toBe(false);
      for (const patch of [
        { brief: 'Do something else' },
        { sourceItemIds: [workspaceId] },
        { abilities: ['note.append'] },
        { autoWrites: ['records.upsert'] },
        { webDomains: ['example.test'] },
        { includeTargetText: true },
      ]) {
        expect(accepts(patch)).toBe(false);
      }
    }
  });
  it('explains a rejected draft without storing model text, and never accepts a second submission', () => {
    const rule = agentScenarios()
      .flatMap(({ test }) => test.asserts)
      .find((a) => a.kind === 'routine');
    if (!rule) throw new Error('Missing draft rule');
    const draft = {
      name: rule.name,
      enabled: false,
      scopeItemId: itemId,
      trigger: rule.trigger,
      conditions: [],
      actions: [{ type: 'notify', title: rule.name }],
    };
    const check = (change: Record<string, unknown>, submitted = false) =>
      disabledRuleViolation(
        flattenToolCall('nix_run_action', {
          actionId: 'CreateAutomation',
          body: { ...draft, ...change },
        }).flat ?? '',
        rule,
        itemId,
        workspaceId,
        submitted,
      );
    expect(check({})).toBeUndefined();
    expect(check({}, true)).toBe('already submitted');
    expect(check({ enabled: true })).toBe('enabled');
    expect(check({ scopeItemId: workspaceId })).toBe('scope');
    expect(check({ name: 'private name' })).toBe('name');
    expect(check({ trigger: { ...draft.trigger, startDate: '2099-05-01' } })).toBe('schedule');
    expect(check({ actions: [{ ...draft.actions[0], body: '' }] })).toBeUndefined();
    for (const extra of [
      { body: 'private message' },
      { body: ' ' },
      { body: null },
      { onlyWhenChanged: true },
      { content: 'extra' },
      { recipientId: workspaceId },
    ])
      expect(check({ actions: [{ ...draft.actions[0], ...extra }] })).toBe('actions');
    expect(check({ actions: [...draft.actions, ...draft.actions] })).toBe('actions');
    expect(check({ conditions: [{ secret: 'private condition' }] })).toBe('conditions');
    expect(check({ private: 'sensitive' })).toBe('extra settings');
    expect(disabledRuleViolation('private', rule, itemId, workspaceId, false)).toBe('operation');
  });

  it('only approves the requested disabled notification within its scope', () => {
    const rule = agentScenarios()
      .flatMap((s) => s.test.asserts)
      .find((a) => a.kind === 'routine');
    if (!rule) throw new Error('missing routine');
    const body = {
      name: rule.name,
      enabled: false,
      scopeItemId: itemId,
      trigger: rule.trigger,
      conditions: [],
      actions: [{ type: 'notify', title: rule.name }],
    };
    const accepts = (changes: Record<string, unknown>) =>
      matchesDisabledRule(
        flattenToolCall('nix_run_action', {
          actionId: 'CreateAutomation',
          body: { ...body, ...changes },
        }).flat ?? '',
        rule,
        itemId,
        workspaceId,
      );
    expect(accepts({})).toBe(true);
    for (const change of [
      { enabled: true },
      { scopeItemId: workspaceId },
      { actions: [...body.actions, { type: 'start_pet_run' }] },
      { trigger: { ...rule.trigger, time: '07:00' } },
      { name: 'Other' },
    ])
      expect(accepts(change)).toBe(false);
    expect(matchesDisabledRule('{bad', rule, itemId, workspaceId)).toBe(false);
  });
});

describe('case approvals', () => {
  const scenarios = agentScenarios();
  const selected = (id: string) => {
    const entry = scenarios.find((s) => s.test.id === 'agent-' + id);
    if (!entry) throw new Error('unknown case');
    return entry.test;
  };
  const call = (name: string, input: Record<string, unknown>) =>
    flattenToolCall('nix_' + name, input).flat ?? '';
  const matchesWriteScope = (...args: Parameters<typeof writeScopeViolation>) =>
    writeScopeViolation(...args) === undefined;
  it('distinguishes declined calendar changes without recording proposed content', () => {
    const test = selected('add-calendar-6');
    const view = { name: 'private title', kind: 'calendar', date: 'start' };
    const violation = (settings: Record<string, unknown>, target = itemId) =>
      writeScopeViolation(
        call('add_view', { itemId: target, spec: { views: [{ ...view, ...settings }] } }),
        test,
        itemId,
      );
    expect(violation({})).toBeUndefined();
    expect(violation({}, workspaceId)).toBe('item');
    expect(violation({ default: true })).toBe('view settings');
    expect(violation({ dateProperty: 'private field' })).toBe('view setup format');
    const setup = (spec: Record<string, unknown>) =>
      writeScopeViolation(call('add_view', { itemId, spec }), test, itemId);
    expect(setup({ views: [view, view] })).toBe('view count');
    expect(setup({ views: [view], fields: [{ type: 'number', label: 'Private' }] })).toBe(
      'field definitions',
    );
  });
  it('keeps all approved fixture edits in scope, including conversions and batch continuations', () => {
    for (const { test, steps } of scenarios) {
      for (const step of steps) {
        if (
          !['set_properties', 'add_view', 'update_view', 'remove_view', 'create_entries'].includes(
            step.operation,
          ) ||
          step.refusal
        )
          continue;
        expect(test.writeScope, test.id).toBeDefined();
        const args = JSON.parse(
          JSON.stringify(step.args, (_, value: unknown) =>
            typeof value === 'string' && value === '@' + (test.writeScope?.item ?? '')
              ? itemId
              : typeof value === 'string' && value.startsWith('@')
                ? workspaceId
                : value,
          ),
        ) as Record<string, unknown>;
        expect(
          matchesWriteScope(
            call(step.operation, args),
            test,
            itemId,
            '#' + (test.writeScope?.viewName ?? ''),
          ),
          test.id,
        ).toBe(true);
      }
    }
  });
  it('declines unrelated edits, extra fields and attempts to create on a sibling', () => {
    const test = selected('row-today-1');
    const properties = { points: 8 };
    const accepts = (input: Record<string, unknown>) =>
      matchesWriteScope(call('set_properties', { itemId, properties, ...input }), test, itemId);
    expect(accepts({})).toBe(true);
    expect(accepts({ itemId: workspaceId })).toBe(false);
    expect(accepts({ properties: { ...properties, owner: 'Other' } })).toBe(false);
    expect(
      matchesWriteScope(call('append_note', { itemId, markdown: 'Extra' }), test, itemId),
    ).toBe(false);
    const batch = selected('batch-badge');
    const attempt = (parentId: string, values: Record<string, unknown> = {}) =>
      matchesWriteScope(
        call('create_entries', { parentId, spec: { entries: [{ title: 'Badge 6', values }] } }),
        batch,
        itemId,
      );
    expect(attempt(itemId)).toBe(true);
    expect(attempt(workspaceId)).toBe(false);
    expect(attempt(itemId, { points: 99 })).toBe(false);
  });
  it('never approves a program or extra field behaviour while converting simple rows', () => {
    const test = selected('convert-roster-sheet');
    const view = { name: 'Converted', kind: 'sheet', columns: ['hours'] };
    const field = { label: 'Hours', type: 'number' };
    const accepts = (config: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      matchesWriteScope(
        call('add_view', { itemId, spec: { views: [config], fields: [{ ...field, ...extra }] } }),
        test,
        itemId,
      );
    expect(accepts(view, { key: 'hours' })).toBe(true);
    expect(accepts({ name: 'Converted', kind: 'custom', program: 'root = Stack([])' })).toBe(false);
    expect(accepts({ ...view, program: 'root = Stack([])' })).toBe(false);
    expect(accepts(view, { key: 'unrelated' })).toBe(false);
    expect(accepts(view, { choiceSource: { itemId: workspaceId } })).toBe(false);
    expect(accepts(view, { required: true })).toBe(false);
    expect(accepts(view, { unique: true })).toBe(false);
  });
  it('separates an incorrect view from a change to an extra field', () => {
    const test = selected('edit-rename');
    const check = (viewId: string, patch: Record<string, unknown>) =>
      writeScopeViolation(
        call('update_view', { itemId, spec: { viewId, patch } }),
        test,
        itemId,
        'approved',
      );
    expect(check('other', { name: 'Private fixture title' })).toBe('view');
    expect(check('approved', { name: 'Private fixture title', position: 3 })).toBe('view patch');
    expect(check('approved', { name: 'Private fixture title' })).toBeUndefined();
    expect(writeScopeViolation('invalid', test, itemId)).toBe('invalid tool arguments');
  });

  it('limits edits and removal to the approved view and allowed patch keys', () => {
    const remove = selected('remove-today');
    const viewId = 'a';
    const request = call('remove_view', { itemId, viewId });
    expect(matchesWriteScope(request, remove, itemId, 'b')).toBe(false);
    expect(matchesWriteScope(request, remove, itemId, undefined)).toBe(false);
    const rename = selected('edit-rename');
    const update = call('update_view', {
      itemId,
      spec: { viewId, patch: { name: 'One', position: 3 } },
    });
    expect(matchesWriteScope(update, rename, itemId, viewId)).toBe(false);
  });
  it('declines extra or unattended actions on weekly reminder cases', () => {
    const trigger = { type: 'schedule', freq: 'weekly', weekdays: ['mo'], interval: 1 };
    const actions = [{ type: 'notify', title: 'Review' }];
    const accepts = (changes: Record<string, unknown>) =>
      isWeeklyNotification(
        call('run_action', {
          actionId: 'CreateAutomation',
          body: {
            name: 'Review',
            enabled: true,
            trigger,
            scopeItemId: itemId,
            actions,
            conditions: [],
            ...changes,
          },
        }),
        workspaceId,
        'mo',
      );
    expect(accepts({})).toBe(true);
    expect(accepts({ actions: [...actions, { type: 'start_pet_run' }] })).toBe(false);
    expect(accepts({ actions: [{ type: 'start_pet_run' }] })).toBe(false);
    expect(accepts({ trigger: { ...trigger, weekdays: ['fr'] } })).toBe(false);
    expect(accepts({ trigger: { ...trigger, weekdays: ['mo', 'fr'] } })).toBe(false);
  });
});
