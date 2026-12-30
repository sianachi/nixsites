import { describe, expect, it, vi } from 'vitest';
import { items, NixApiError, workspaceQuery } from '@nix/api-client';
import { openSession } from '../session.ts';
import { liveCallToolArguments, liveCallTools } from '@nix/companion/live-call-tools';
import { workspaceToolsForRequest, flattenConversationToolCall } from '@nix/companion/tool-scope';
import { workspaceToolSchema } from '@nix/companion';
import { flattenToolCall } from '@nix/companion/tool-wire';
import { agentAnswerMatches, matchesAgentRead } from './agent-evidence.ts';
import { agentScenarios } from './agent-scenarios.ts';
import { isWeeklyNotification, writeScopeViolation } from './agent-approval.ts';
import { readChatCases, disabledRuleViolation, withEvaluationQueries } from './pet-eval-chat.ts';

const matchesDisabledRule = (...args: Parameters<typeof disabledRuleViolation>) =>
  disabledRuleViolation(...args) === undefined;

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
  function setup() {
    const session = openSession({ profile: { apiUrl: 'http://localhost', token: 'test-only' } });
    const send = vi.spyOn(session.client, 'execute').mockRejectedValue(throttled);
    const pause = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    return { send, pause, client: withEvaluationQueries(session, pause).client };
  }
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
      controller.abort();
      await expect(delayed).rejects.toMatchObject({ name: 'AbortError' });
      await Promise.all([...initial, last]);
      expect(send).toHaveBeenCalledTimes(13);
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
    for (const timeout of [undefined, 90]) {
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
    expect(send).toHaveBeenCalledTimes(3);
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
        expect(call.find((tool) => tool.name === name)?.parameters, test.id).toEqual(
          definition?.inputSchema,
        );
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
    const violation = (changes: Record<string, unknown>) =>
      disabledRuleViolation(
        flattenToolCall('nix_run_action', {
          actionId: 'CreateAutomation',
          body: { ...body, ...changes },
        }).flat ?? '',
        rule,
        itemId,
        workspaceId,
      );
    expect(violation({ trigger: { ...rule.trigger, startDate: '2099-01-01' } })).toBe('trigger');
    expect(violation({ actions: [{ ...body.actions[0], body: 'unrequested' }] })).toBe('actions');
    expect(violation({ 'unexpected field': 'unrequested' })).toBe('extra fields');
    expect(violation({ enabled: true })).toBe('enabled');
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
