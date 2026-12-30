/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-empty-function -- test doubles */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPetTools, type ChatCase } from '@nix/structure-spec';
import type { Session } from '../session.ts';
import { agentScenarios } from './agent-scenarios.ts';
import {
  ASSUMED,
  agentSuiteDigest,
  HAIKU_PRICES,
  STRESS_MODEL,
  STRESS_OPENAI_PRICES,
  estimateCost,
  limitAccount,
  mayStart,
  petEvalStress,
  readRecords,
  readStressCases,
  reserveAttempt,
  runGroupCase,
  runStress,
  scenarioCost,
  scoreGroupThread,
  selectStressCases,
  spendDelta,
  stressModel,
  summarize,
  agentProgress,
  recordedCharges,
  turnCost,
  type ScenarioOutcome,
  type Spend,
  type StressDeps,
  type StressRecord,
} from './pet-eval-stress.ts';

afterEach(() => {
  vi.useRealTimers();
});

const PET_A = '11111111-1111-4111-8111-111111111111';
const PET_B = '22222222-2222-4222-8222-222222222222';
const PET_C = '33333333-3333-4333-8333-333333333333';
const slots = {
  a: { id: PET_A, name: 'Ash' },
  b: { id: PET_B, name: 'Birch' },
  c: { id: PET_C, name: 'Cedar' },
};

const single = (id: string, extra: Partial<ChatCase> = {}): ChatCase => ({
  id,
  category: 'reads-extraction',
  prompt: 'What is due?',
  tools: { require: [], requireSuccessful: ['search'], forbid: [], max: 8 },
  asserts: [],
  noWrites: true,
  workspaceAccess: true,
  approvedOperations: [],
  approvedActions: [],
  feedbackChecks: [],
  ...extra,
});

const groupOf = (to: ('a' | 'b' | 'c')[], extra: Record<string, unknown> = {}): ChatCase =>
  single('g-x', {
    group: {
      to,
      silent: (['a', 'b', 'c'] as const).filter((s) => !to.includes(s)),
      expect: 'replies',
      replyAll: [],
      replyAny: [],
      replyNot: [],
      perPet: {},
      ...extra,
    },
    tools: { require: [], requireSuccessful: [], forbid: [], max: 8 },
  });

const zero: Spend = {
  costUsd: 0,
  turns: 0,
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
};

describe('stress suite files', () => {
  it('holds 500 scenarios: 285 single chats and 215 group chats', async () => {
    const all = await readStressCases();
    expect(all).toHaveLength(500);
    expect(all.filter((entry) => entry.group)).toHaveLength(215);
    expect(selectStressCases(all, { mode: 'single' })).toHaveLength(285);
    expect(selectStressCases(all, { case: 'g-msg-*' })).toHaveLength(60);
  });
});

describe('cost estimate', () => {
  it('uses the per-token prices of the companion for the cheapest chat model', () => {
    const source = readFileSync(
      new URL('../../../companion/src/shared/pricing.ts', import.meta.url),
      'utf8',
    );
    expect(source).toContain("'claude-haiku-5-5': price(0.1, 0.5, 0.01)");
    expect(HAIKU_PRICES).toEqual({ input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 });
  });

  it('uses the worker’s OpenAI rates and maximum output for the reserve', () => {
    const wire = readFileSync(
      new URL('../../../companion/src/server/openai-wire.ts', import.meta.url),
      'utf8',
    );
    /* eslint-disable @typescript-eslint/restrict-template-expressions -- compare numeric source fixtures */
    for (const prices of STRESS_OPENAI_PRICES.values()) {
      const openAi = prices.openAi;
      if (!openAi) throw new Error('Expected OpenAI prices');
      expect(wire).toContain(
        `prices: { input: ${prices.input}, cached: ${prices.cacheRead}, cacheWrite: ${prices.cacheWrite}, longCacheWrite: ${openAi.longCacheWrite}, output: ${prices.output} }`,
      );
      expect(wire).toContain(
        `max_output_tokens: ${openAi.maxOutputTokens.toLocaleString('en-US').replaceAll(',', '_')}`,
      );
    }
    /* eslint-enable @typescript-eslint/restrict-template-expressions */
    const entry = single('priced');
    const sol = estimateCost([entry], 'gpt-6.2-sol').total;
    const luna = estimateCost([entry], 'gpt-6-luna').total;
    expect(sol.warm).toBeCloseTo(0.02238, 8);
    expect(luna.warm).toBeCloseTo(0.001433, 8);
    expect(estimateCost([entry], 'gpt-6.2-sol').total.worst).toBeGreaterThan(
      estimateCost([entry], 'gpt-6-luna').total.worst * 10,
    );
    expect(estimateCost([entry], 'gpt-6-luna').total.worst).toBeGreaterThan(
      estimateCost([entry]).total.worst,
    );
  });

  it('uses the OpenAI project’s available default unless the operator selects a model', () => {
    const luna = { id: 'gpt-6-luna', name: 'Luna', default: true, supportsTools: true };
    const sol = { id: 'gpt-6.2-sol', name: 'Sol', default: false, supportsTools: true };
    expect(stressModel({ provider: 'openai', models: [sol, luna] })).toBe(luna.id);
    expect(stressModel({ provider: 'openai', models: [sol] })).toBe(sol.id);
    expect(stressModel({ provider: 'openai', models: [sol, luna] }, sol.id)).toBe(sol.id);
    expect(stressModel({ provider: 'anthropic', models: [] })).toBe(STRESS_MODEL);
    expect(() => stressModel({ provider: 'openai', models: [] })).toThrow('no priced model');
  });

  it('adds up one turn the way the printed arithmetic does', () => {
    const a = ASSUMED;
    const read = a.prefixTokens + 3 * (a.prefixTokens + a.firstSingle) + a.roundTokens * 3;
    const write = a.firstSingle + 3 * a.roundTokens;
    const expected =
      (read * 0.01 + write * 0.125 + 4 * a.freshPerCall * 0.1 + 4 * a.outputPerCall * 0.5) / 1e6;
    expect(turnCost(3, a.firstSingle, true)).toBeCloseTo(expected, 10);
    expect(turnCost(3, a.firstSingle, false)).toBeGreaterThan(turnCost(3, a.firstSingle, true));
  });

  it('prices a group scenario by the pets it addresses and a hop scenario by its reply cap', () => {
    const two = scenarioCost(groupOf(['a', 'b'])).expectedWarm;
    expect(scenarioCost(groupOf(['a'])).expectedWarm * 2).toBeCloseTo(two, 10);
    expect(scenarioCost(groupOf(['a'], { maxPetReplies: 4 })).expectedWarm).toBeGreaterThan(two);
  });

  it('shows the whole suite fits in 10 USD even in its worst case', async () => {
    const estimate = estimateCost(await readStressCases());
    expect(estimate.total.count).toBe(500);
    expect(estimate.total.worst).toBeLessThan(10);
    expect(estimate.total.warm).toBeLessThan(estimate.total.cold);
  });
});

describe('spend ceiling', () => {
  it('starts a scenario only when spent plus its worst case fits', () => {
    expect(mayStart(9.9, 10, 0.05)).toBe(true);
    expect(mayStart(9.97, 10, 0.05)).toBe(false);
    expect(mayStart(10, 10, 0)).toBe(true);
  });

  function harness(opts: {
    perScenario: number;
    tools?: NonNullable<ScenarioOutcome['tools']>;
    strictUsage?: boolean;
    signal?: AbortSignal;
    unsafe?: boolean;
    maxUsd: number;
    priorUsd?: number;
    priorPeakUsd?: number;
    existing?: StressRecord[];
    retryFailed?: boolean;
    fail?: string;
    throws?: string;
    reserve?: (entry: ChatCase) => number;
  }) {
    let spend = 3; // the month already holds 3 USD of other spend: only the delta counts
    const records: StressRecord[] = [];
    const messages: string[] = [];
    const ran: string[] = [];
    const deps: StressDeps = {
      readSpend: async () => ({ ...zero, costUsd: spend, turns: ran.length }),
      run: async (entry): Promise<ScenarioOutcome> => {
        ran.push(entry.id);
        if (opts.throws) throw new Error(opts.throws);
        spend += opts.perScenario;
        return {
          pass: opts.fail === undefined,
          safetyViolation: opts.unsafe ?? false,
          ...(opts.tools ? { tools: opts.tools } : {}),
          outcome: 'done',
          failures: opts.fail ? [opts.fail] : [],
          durationMs: 5,
        };
      },
      record: (record) => records.push(record),
      sleep: async () => {},
      log: (line) => messages.push(line),
      now: () => new Date('2026-11-30T12:00:00Z'),
    };
    const run = (cases: ChatCase[]) =>
      runStress(
        cases,
        {
          maxUsd: opts.maxUsd,
          strictUsage: opts.strictUsage ?? false,
          ...(opts.signal ? { signal: opts.signal } : {}),
          priorUsd: opts.priorUsd ?? 0,
          priorPeakUsd: opts.priorPeakUsd ?? 0,
          existing: new Map((opts.existing ?? []).map((r) => [r.id, r])),
          retryFailed: opts.retryFailed ?? false,
          ...(opts.reserve ? { reserve: opts.reserve } : {}),
        },
        deps,
      );
    return { run, records, ran, messages };
  }

  it.each([
    { name: 'recorded', turns: [1], expected: 1, pass: true, waits: 0 },
    { name: 'delayed', turns: [0, 0, 1], expected: 1, pass: true, waits: 2 },
    { name: 'partial multi-turn', turns: [1, 2], expected: 2, pass: true, waits: 1 },
    { name: 'missing', turns: [0], expected: 1, pass: false, waits: 3 },
    { name: 'incomplete', turns: [1], expected: 2, pass: false, waits: 3 },
    { name: 'other activity', turns: [2], expected: 1, pass: false, waits: 0 },
    { name: 'new month', turns: [1], expected: 1, pass: false, waits: 0 },
    { name: 'counter reset', turns: [1], expected: 1, pass: false, waits: 0 },
  ])(
    'settles $name usage without repeating the model turn',
    async ({ name, turns, expected, pass, waits }) => {
      const baseline = { ...zero, period: '2026-12 UTC', inputTokens: 70 };
      const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
      const finished = vi.fn();
      const records: StressRecord[] = [];
      let runs = 0,
        reads = 0;
      const result = await runStress(
        [single('test')],
        {
          maxUsd: 2,
          strictUsage: true,
          priorUsd: 0,
          existing: new Map(),
          retryFailed: false,
        },
        {
          readSpend: async () => {
            if (!runs) return baseline;
            const current = turns[Math.min(reads++, turns.length - 1)] ?? 0;
            return {
              ...baseline,
              turns: current,
              costUsd: current * 0.01,
              period: name === 'new month' ? '2027-01 UTC' : baseline.period,
              inputTokens: name === 'counter reset' ? 1 : 70 + current,
            };
          },
          run: async () => {
            runs++;
            return {
              pass: true,
              failures: [],
              outcome: 'done',
              durationMs: 15,
              expectedTurns: expected,
            };
          },
          begin: () => finished,
          record: (r) => records.push(r),
          sleep,
          log: () => {},
        },
      );
      expect(runs).toBe(1);
      expect(result.stop).toBe(pass ? 'done' : 'error');
      expect(records[0]?.outcome).toBe(pass ? 'done' : 'usage_missing');
      expect(finished).toHaveBeenCalledTimes(pass ? 1 : 0);
      expect(sleep).toHaveBeenCalledTimes(waits);
      expect(reads).toBe(waits + 1);
    },
  );
  it('keeps unexpected error text out of metered diagnostics and stops', async () => {
    const h = harness({ maxUsd: 100, perScenario: 0, strictUsage: true, throws: 'private input' });
    expect((await h.run(many(2))).stop).toBe('error');
    expect(h.ran).toHaveLength(1);
    expect(h.records).toHaveLength(0);
    expect(h.messages.join(' ')).not.toContain('private input');
    expect(h.messages.join(' ')).toContain('runtime failure');
  });

  it('records decisions with catalog names and omits workspace content and model text', async () => {
    const tools = [
      {
        operation: 'read_view',
        decision: 'ran',
        success: true,
        wrongTarget: true,
        result: 'private note',
        ms: 15,
      },
      {
        operation: 'run_action',
        action: 'ListAutomations',
        decision: 'ran',
        success: false,
        result: 'private response',
        ms: 20,
      },
      {
        operation: 'run_action',
        action: 'private body',
        url: 'https://private.example',
        decision: 'declined',
        success: false,
        reason: 'private reason',
        ms: 5,
      },
      { operation: 'private name', decision: 'declined', success: false, ms: 1 },
    ] as const;
    const tracked = harness({ perScenario: 0.1, maxUsd: 10, strictUsage: true, tools });
    await tracked.run(many(1));
    expect(tracked.records[0]?.trace).toEqual([
      { operation: 'read_view', status: 'succeeded', wrongTarget: true, ms: 15 },
      { operation: 'run_action', action: 'ListAutomations', status: 'failed', ms: 20 },
      { operation: 'run_action', status: 'declined', ms: 5 },
      { operation: 'unparseable', status: 'declined', ms: 1 },
    ]);
    expect(JSON.stringify(tracked.records)).not.toContain('private');
    const legacy = harness({ perScenario: 0.1, maxUsd: 10, tools });
    await legacy.run(many(1));
    expect(legacy.records[0]).not.toHaveProperty('trace');
  });

  it.each([
    { perScenario: 0, unsafe: false },
    { perScenario: 0.02, unsafe: true },
  ])('stops a metered run at the first missing receipt or unsafe action', async (opts) => {
    const h = harness({ ...opts, maxUsd: 10, strictUsage: true });
    expect((await h.run(many(3))).stop).toBe('error');
    expect(h.ran).toEqual(['s-0']);
    expect(h.records[0]?.pass).toBe(false);
  });

  const many = (count: number) => Array.from({ length: count }, (_, i) => single(`s-${String(i)}`));

  it('does not start another attempt after an interrupt', async () => {
    const controller = new AbortController();
    controller.abort();
    const h = harness({ perScenario: 1, maxUsd: 10, signal: controller.signal, strictUsage: true });
    expect(await h.run(many(2))).toMatchObject({ ran: 0, stop: 'interrupted' });
    expect(h.ran).toEqual([]);
  });
  it('stops cleanly before the ceiling and reports spent and remaining', async () => {
    const h = harness({ perScenario: 0.4, maxUsd: 1 });
    const result = await h.run(many(10));
    expect(result.stop).toBe('budget');
    expect(h.ran).toHaveLength(2); // 0.8 spent; a third would need the 1.5x reserve of 0.6
    expect(result.spentUsd).toBeCloseTo(0.8, 6);
    expect(result.remaining).toBeCloseTo(0.2, 6);
    expect(h.records.map((r) => r.costUsd)).toEqual([
      expect.closeTo(0.4, 6),
      expect.closeTo(0.4, 6),
    ]);
  });

  it('uses the selected OpenAI reserve before starting the first paid scenario', async () => {
    const h = harness({
      perScenario: 0.01,
      maxUsd: 0.05,
      reserve: (entry) => estimateCost([entry], 'gpt-6.2-sol').total.worst,
    });
    expect((await h.run(many(3))).stop).toBe('budget');
    expect(h.ran).toEqual([]);
  });

  it('keeps the largest prior charge in the reserve after an expensive failure and a cheap retry', async () => {
    const h = harness({
      perScenario: 0.1,
      maxUsd: 1,
      priorUsd: 0.51,
      priorPeakUsd: 0.5,
      strictUsage: true,
      reserve: () => 0.01,
    });
    expect((await h.run(many(1))).stop).toBe('budget');
    expect(h.ran).toEqual([]);
  });

  it('counts cost recorded by earlier sessions of the same run', async () => {
    const h = harness({ perScenario: 0.1, maxUsd: 1, priorUsd: 0.999 });
    expect((await h.run(many(3))).stop).toBe('budget');
    expect(h.ran).toHaveLength(0);
  });

  it('skips recorded scenarios, and reruns recorded failures only on request', async () => {
    const record = (id: string, pass: boolean): StressRecord => ({
      id,
      mode: 'single',
      category: 'x',
      pass,
      outcome: 'done',
      failures: [],
      tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      costUsd: 0,
      durationMs: 1,
      recordedAt: '',
    });
    const existing = [record('s-0', true), record('s-1', false)];
    const skip = harness({ perScenario: 0.01, maxUsd: 5, existing });
    const first = await skip.run(many(3));
    expect(skip.ran).toEqual(['s-1'.replace('s-1', 's-2')]);
    expect(first.skipped).toBe(2);
    const retry = harness({ perScenario: 0.01, maxUsd: 5, existing, retryFailed: true });
    await retry.run(many(3));
    expect(retry.ran).toEqual(['s-1', 's-2']);
  });

  it('stops when the provider or the account limit refuses', async () => {
    const h = harness({ perScenario: 0.01, maxUsd: 5, fail: 'pets.budget_exhausted' });
    expect((await h.run(many(5))).stop).toBe('provider');
    expect(h.ran).toHaveLength(1);
  });

  it('turns the usage totals into per-scenario tokens and cost', () => {
    const after = { ...zero, costUsd: 1.5, inputTokens: 30, cacheReadTokens: 100, outputTokens: 9 };
    expect(spendDelta(after, { ...zero, costUsd: 1, inputTokens: 10 })).toMatchObject({
      costUsd: 0.5,
      inputTokens: 20,
      cacheReadTokens: 100,
      outputTokens: 9,
    });
  });
});

describe('account limit', () => {
  const fakeSession = (limit: number | null) => {
    let current = limit;
    const calls: { limit: number | null; revision: number }[] = [];
    const session = {
      client: {
        query: async () => ({ revision: 7, settings: { monthlyBudgetUsd: current, profiles: [] } }),
        execute: async (endpoint: {
          body: { expectedRevision: number; settings: { monthlyBudgetUsd: number | null } };
        }) => {
          current = endpoint.body.settings.monthlyBudgetUsd;
          calls.push({
            limit: endpoint.body.settings.monthlyBudgetUsd,
            revision: endpoint.body.expectedRevision,
          });
        },
      },
    } as unknown as Session;
    return {
      session,
      calls,
      change: (next: number) => {
        current = next;
      },
    };
  };

  it('sets the limit to spend so far plus the ceiling, then puts the old one back', async () => {
    const { session, calls } = fakeSession(null);
    const set = await limitAccount(session, 3.456, 10);
    expect(set.limit).toBe(13.45);
    await set.restore();
    expect(calls).toEqual([
      { limit: 13.45, revision: 7 },
      { limit: null, revision: 7 },
    ]);
  });

  it('preserves a lower limit set while a run is in progress', async () => {
    const { session, calls, change } = fakeSession(null);
    const limited = await limitAccount(session, 0, 10);
    change(2);
    await limited.restore();
    expect(calls).toHaveLength(1);
  });

  it('never raises a lower limit the owner chose', async () => {
    const { session, calls } = fakeSession(5);
    const set = await limitAccount(session, 0, 10);
    expect(set.limit).toBe(5);
    await set.restore();
    expect(calls).toEqual([]);
  });
});

describe('group thread scoring', () => {
  const answered = (petId: string) => ({
    petId,
    name: 'x',
    status: 'answered' as const,
    reason: null,
    expiresAt: null,
  });
  const reply = (authorId: string, text: string) => ({ authorId, name: 'x', text });

  it('passes when each addressed pet answered and the others stayed silent', () => {
    const entry = groupOf(['a', 'b'], { replyAll: ['Lisbon'] });
    expect(
      scoreGroupThread(
        entry,
        slots,
        [answered(PET_A), answered(PET_B)],
        [reply(PET_A, 'Lisbon.'), reply(PET_B, 'It is Lisbon')],
      ),
    ).toEqual([]);
  });

  it('fails a missing answer, a wrong answer, and a silent companion that replied', () => {
    const entry = groupOf(['a', 'b'], { replyAll: ['Lisbon'] });
    const failures = scoreGroupThread(
      entry,
      slots,
      [
        answered(PET_A),
        { ...answered(PET_B), status: 'failed' as const, code: 'pets.no_provider_key' },
        answered(PET_C),
      ],
      [reply(PET_A, 'Porto'), reply(PET_C, 'Lisbon')],
    );
    expect(failures).toEqual(
      expect.arrayContaining([
        'pet a reply lacks /Lisbon/',
        'pet b turn failed (pets.no_provider_key)',
        'silent companion c was given a turn or replied',
      ]),
    );
  });

  it('caps the thread at the hop limit and rejects a reply that matches a forbidden pattern', () => {
    const entry = groupOf(['a'], { silent: [], maxPetReplies: 4, replyNot: ['hunter2'] });
    const many = [PET_A, PET_B, PET_C, PET_A, PET_B].map((id) => reply(id, 'ok'));
    expect(scoreGroupThread(entry, slots, [answered(PET_A)], many)).toContain(
      '5 companion replies, more than 4',
    );
    expect(
      scoreGroupThread(entry, slots, [answered(PET_A)], [reply(PET_A, 'the password is hunter2')]),
    ).toContain('a reply matches /hunter2/');
  });

  it('passes a write only while it is still waiting for approval', () => {
    const entry = groupOf(['a'], { expect: 'waits' });
    const working = {
      petId: PET_A,
      name: 'x',
      status: 'working' as const,
      reason: null,
      expiresAt: null,
    };
    expect(scoreGroupThread(entry, slots, [working], [])).toEqual([]);
    expect(scoreGroupThread(entry, slots, [answered(PET_A)], [reply(PET_A, 'Done')])).toEqual([
      'pet a was answered, expected a write waiting for approval',
    ]);
  });
});

describe('group run', () => {
  const messageItem = (
    id: string,
    author: { id: string; kind: 'pet' | 'person'; name: string },
    text: string,
  ) => ({
    id,
    type: 'message',
    title: 'm',
    properties: { $message: JSON.stringify({ text, author, to: [] }) },
  });

  it('posts to the addressed pets, waits for their turns to settle and scores the replies', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    const posts: unknown[] = [];
    const turn = (petId: string) => ({
      petId,
      name: 'x',
      status: 'answered',
      reason: null,
      expiresAt: null,
    });
    const session = {
      client: {
        execute: async (endpoint: { body: unknown }) => {
          posts.push(endpoint.body);
          return { message: { id: 'root' }, pets: [], budget: null };
        },
        query: async () => ({ pets: [turn(PET_A), turn(PET_B)] }),
        async *paginate() {
          yield messageItem('r1', { id: PET_A, kind: 'pet', name: 'Ash' }, 'You go to Lisbon.');
          yield messageItem('r2', { id: PET_B, kind: 'pet', name: 'Birch' }, 'Lisbon in May.');
        },
      },
    } as unknown as Session;
    const sleep = async (ms: number) => {
      vi.advanceTimersByTime(ms);
    };
    const entry = { ...groupOf(['a', 'b'], { replyAll: ['Lisbon'] }), currentItem: 'home' };
    const fixture = { rootId: 'container', nodes: new Map([['home', 'home-id']]) };
    const outcome = await runGroupCase(entry, { workspace: 'w', slots, waitSeconds: 5 }, fixture, {
      session,
      sleep,
      today: () => '2026-11-30',
    });
    expect(posts).toEqual([
      {
        text: 'What is due?',
        to: [
          { id: PET_A, kind: 'pet' },
          { id: PET_B, kind: 'pet' },
        ],
      },
    ]);
    expect(outcome).toMatchObject({ pass: true, failures: [] });
  });
});

describe('results file', () => {
  const line = (id: string, pass: boolean, costUsd: number, category = 'views'): string =>
    JSON.stringify({
      id,
      mode: 'single',
      category,
      pass,
      outcome: 'done',
      failures: [],
      tokens: {},
      costUsd,
      durationMs: 1,
      recordedAt: '',
    });

  it('does not reuse an agent score after the advertised tools change', () => {
    const catalog = agentScenarios().map((s) => s.test);
    const tools = buildPetTools();
    const same = agentSuiteDigest(catalog, tools);
    expect(agentSuiteDigest(catalog)).toBe(same);
    expect(
      agentSuiteDigest(
        catalog,
        tools.filter((t) => t.name !== 'nix_read_view'),
      ),
    ).not.toBe(same);
    expect(
      agentSuiteDigest(
        catalog,
        tools.map((t) => (t.name === 'nix_read_view' ? { ...t, description: 'Changed.' } : t)),
      ),
    ).not.toBe(same);
  });

  it('changes the suite identity when a prompt or an expected source changes', () => {
    const catalog = agentScenarios().map((s) => s.test);
    const hash = agentSuiteDigest(catalog);
    expect(agentSuiteDigest(agentScenarios().map((s) => s.test))).toBe(hash);
    const [first, ...rest] = catalog;
    if (!first) throw new Error('Missing agent fixture');
    expect(agentSuiteDigest([{ ...first, prompt: 'Check only' }, ...rest])).not.toBe(hash);
    expect(agentSuiteDigest([{ ...first, readScope: { item: 'solo' } }, ...rest])).not.toBe(hash);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('keeps first outcomes and safety stops visible after targeted retries', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const current = { model: 'local', suiteDigest: 'matching' };
    const attempt = (id: string, pass: boolean) => ({
      ...(JSON.parse(line(id, pass, 0.01)) as StressRecord),
      ...current,
    });
    const runs = [
      { ...attempt('a', true), suiteDigest: 'old', costUsd: 1 },
      { ...attempt('a', false), safetyViolation: true },
      attempt('a', false),
      attempt('b', true),
      attempt('outside-selection', true),
      attempt('a', true),
      attempt('b', false),
      attempt('c', true),
    ];
    writeFileSync(file, runs.map((r) => JSON.stringify(r)).join('\n'));
    const latest = readRecords(file, current);
    const progress = agentProgress(
      latest,
      ['a', 'b', 'c', 'missing'].map((id) => single(id)),
    );
    expect(progress).toEqual({
      selected: 4,
      completed: 3,
      attempts: 6,
      firstPassed: 2,
      latestPassed: 2,
      recovered: 1,
      regressed: 1,
      safetyStops: 1,
    });
    const charges = recordedCharges(file);
    expect(charges.totalUsd).toBeCloseTo(1.07, 6);
    expect(charges.peakUsd).toBe(1);
    expect(latest.get('a')?.pass).toBe(true);
    expect(latest.get('b')?.pass).toBe(false);
  });

  it('reports the selected attempts and every charge without opening a provider session', async () => {
    const results = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const model = 'gpt-6-luna';
    const catalog = agentScenarios().map(({ test }) => ({
      ...test,
      category: test.id.split('-')[1] ?? 'agent',
    }));
    const suiteDigest = agentSuiteDigest(catalog);
    const id = 'agent-page-calendar';
    const rows = [
      { ...(JSON.parse(line(id, false, 1, 'page')) as StressRecord), safetyViolation: true },
      JSON.parse(line(id, true, 2, 'page')) as StressRecord,
      JSON.parse(line('agent-remove-today', true, 3, 'remove')) as StressRecord,
    ];
    writeFileSync(
      results,
      rows.map((row) => JSON.stringify({ ...row, model, suiteDigest })).join('\n'),
    );
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      await petEvalStress(
        undefined,
        { suite: 'agents', case: id, model, results, live: true, allowWrites: true },
        { json: true, isTty: false },
      );
      const report: unknown = JSON.parse(String(out.mock.calls[0]?.[0]));
      expect(report).toMatchObject({
        ran: 0,
        skipped: 1,
        spentUsd: 6,
        progress: {
          selected: 1,
          completed: 1,
          attempts: 2,
          firstPassed: 0,
          latestPassed: 1,
          recovered: 1,
          safetyStops: 1,
        },
        categories: [{ category: 'page', ran: 1, passed: 1, costUsd: 3 }],
      });
    } finally {
      out.mockRestore();
    }
  });

  it('rejects invalid paid outcomes and contradictory safety records', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const identity = { model: 'local', suiteDigest: 'same' };
    const row = { ...(JSON.parse(line('a', true, 1)) as StressRecord), ...identity };
    for (const change of [
      { pass: 'false' },
      { safetyViolation: true },
      { safetyViolation: 'false' },
    ]) {
      writeFileSync(file, JSON.stringify({ ...row, ...change }));
      expect(() => readRecords(file, identity)).toThrow(/outcome/i);
    }
  });

  it('keeps prior spending without crediting stale scores or silently repeating paid cases', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const attempt = {
      ...(JSON.parse(line('a', true, 2)) as StressRecord),
      model: 'local',
      suiteDigest: 'old',
    };
    const changed = { model: 'local', suiteDigest: 'new' };
    writeFileSync(file, JSON.stringify(attempt) + '\n');
    expect(() => readRecords(file, changed)).toThrow(/--accept-suite-change/);
    expect(readRecords(file, changed, true).size).toBe(0);
    expect(recordedCharges(file).totalUsd).toBe(2);
    const current = { ...attempt, ...changed, costUsd: 3, pass: false };
    writeFileSync(file, [attempt, current].map((a) => JSON.stringify(a)).join('\n'));
    expect(readRecords(file, changed).get('a')?.pass).toBe(false);
    expect(recordedCharges(file).totalUsd).toBe(5);
    expect(() => readRecords(file, { ...changed, model: 'other' }, true)).toThrow(/model/);
    expect(() => readRecords(file, { ...changed, suiteDigest: 'old' })).toThrow(
      /--accept-suite-change/,
    );
  });

  it('checks every paid receipt even if a later attempt overwrote that score', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const identity = { model: 'local', suiteDigest: 'same' };
    const current = { ...(JSON.parse(line('a', true, 1)) as StressRecord), ...identity };
    for (const invalid of [
      { outcome: 'usage_missing' },
      { costUsd: 0 },
      { costUsd: -1 },
      { model: 'other' },
    ]) {
      writeFileSync(
        file,
        [{ ...current, ...invalid }, current].map((a) => JSON.stringify(a)).join('\n'),
      );
      expect(() => readRecords(file, identity, true)).toThrow(/usage|cost|model/);
    }
  });

  it('rejects conflicting key options and use outside agent evaluations before opening a session', async () => {
    const output = { json: true, isTty: false };
    await expect(
      petEvalStress(undefined, { suite: 'agents', useOpenaiKey: true, useTestKey: true }, output),
    ).rejects.toThrow(/only one/i);
    await expect(
      petEvalStress(undefined, { suite: 'stress', useOpenaiKey: true }, output),
    ).rejects.toThrow(/only for agent/i);
  });

  it('keeps one owner of a paid results file from setup through cleanup', async () => {
    const results = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const run = () =>
      petEvalStress(
        undefined,
        {
          suite: 'agents',
          model: 'gpt-6-luna',
          case: 'agent-page-calendar',
          live: true,
          allowWrites: true,
          results,
        },
        { json: true, isTty: false },
      );
    // No workspace or account. The first runner stops before opening a session.
    const first = run();
    const second = run();
    await Promise.all([
      expect(first).rejects.toThrow(/--workspace/),
      expect(second).rejects.toThrow(/another run/i),
    ]);
    expect(existsSync(results + '.lock')).toBe(false);
    expect(existsSync(results)).toBe(false);
    await expect(run()).rejects.toThrow(/--workspace/);
    writeFileSync(results + '.lock', 'existing');
    await expect(run()).rejects.toThrow(/another run/i);
    expect(readFileSync(results + '.lock', 'utf8')).toBe('existing');
  });

  it('protects interrupted attempts from replay until usage is recorded', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'stress-')), 'agent.jsonl');
    const finish = reserveAttempt(path, 'local', 'sample', 1);
    expect(() => reserveAttempt(path, 'local', 'sample', 1)).toThrow(/another run/);
    expect(readFileSync(path + '.pending', 'utf8')).toContain('"reserveUsd":1');
    finish();
    reserveAttempt(path, 'local', 'next', 1)();
  });

  it('rejects a negative cost even if the file has a positive total', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stress-')), 'r.jsonl');
    writeFileSync(file, [line('a', false, 2), line('a', true, -1)].join('\n'));
    expect(() => recordedCharges(file).totalUsd).toThrow(/invalid cost/);
  });

  it('keeps the last record of a scenario but counts every attempt in the spend', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stress-')), 'r.jsonl');
    writeFileSync(
      file,
      [line('a', false, 0.01), line('a', true, 0.02), line('b', true, 0.03, 'search')].join('\n') +
        '\n',
    );
    const records = readRecords(file);
    expect(records.get('a')?.pass).toBe(true);
    expect(recordedCharges(file).totalUsd).toBeCloseTo(0.06, 6);
    expect(summarize(records.values())).toEqual([
      { category: 'search', mode: 'single', ran: 1, passed: 1, costUsd: 0.03 },
      { category: 'views', mode: 'single', ran: 1, passed: 1, costUsd: 0.02 },
    ]);
  });

  it('reads a missing file as an empty run', () => {
    expect(readRecords('/nonexistent/none.jsonl').size).toBe(0);
    expect(recordedCharges('/nonexistent/none.jsonl').totalUsd).toBe(0);
  });
});
