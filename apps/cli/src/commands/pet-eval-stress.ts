import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  isNixApiError,
  items,
  messages,
  pets,
  readMessage,
  skills,
  type MessagePetState,
  type PetConnection,
  type PetUsageResponse,
} from '@nix/api-client';
import {
  blueprintSchema,
  buildPetTools,
  chatSuiteSchema,
  type ChatCase,
} from '@nix/structure-spec';
import { printResult, printTable, type OutputOptions } from '../output.ts';
import { petSessionFor } from './pets.ts';
import type { Session } from '../session.ts';
import type { SessionDeps } from './shared.ts';
import { runtime } from './pet-eval.ts';
import {
  buildFixture,
  checkAssertion,
  evalErrorKind,
  readChatCases,
  withEvaluationQueries,
  replaceNodeTitles,
  resolveNode,
  RetainEvaluationFixture,
  runChatSuite,
  substituteDates,
  trashFixture,
  type ChatEvalRuntime,
  type ChatToolRecord,
  type ChatFixture,
} from './pet-eval-chat.ts';
import { agentTrace } from './agent-evidence.ts';
import { portsFor } from './blueprint.ts';
import {
  evaluationKeyVariable,
  type EvaluationKeyVariable,
  requireAgentWorkspace,
  restoreAfterThrottle,
  withEvaluationKey,
} from './pet-eval-key.ts';

/** The AI stress test: the 500-scenario suite of `evals/stress`, run with a spend limit.
 * Single chats reuse the chat evaluator; group chats post one message to several pets and score
 * each pet's reply and the thread's final state. Spend is read from the usage endpoint, not
 * guessed. See docs/plans/ai-stress-test-scenarios.md. */

export const STRESS_MODEL = 'claude-haiku-5-5';
export const DEFAULT_MAX_USD = 10;
const GROUP_REPLY_TIMEOUT_MS = 240_000;
const GROUP_POLL_MS = 3_000;
const GROUP_SETTLE_MS = 10_000;
const DEFAULT_WAIT_SECONDS = 90;
const SETTLE_USAGE_MS = 1_500;
const OPENAI_TOOL_ROUNDS = 20;
type Slot = 'a' | 'b' | 'c';

// ---- the scenarios ---------------------------------------------------------------------------

const evalFile = (relative: string) =>
  new URL(`../../../../packages/structure-spec/evals/${relative}`, import.meta.url);

export async function readStressCases(): Promise<ChatCase[]> {
  const json = async (relative: string): Promise<unknown> =>
    JSON.parse(await readFile(evalFile(relative), 'utf8'));
  const reused = (await json('stress/reused.json')) as Record<string, string>;
  const base = chatSuiteSchema.parse(await json('chat/cases.json'));
  const missing = Object.keys(reused).filter((id) => !base.some((entry) => entry.id === id));
  if (missing.length > 0)
    throw new Error(`Reused chat cases are missing from chat/cases.json: ${missing.join(', ')}.`);
  const all = [
    ...base
      .filter((entry) => entry.id in reused)
      .map((entry) => ({ ...entry, category: reused[entry.id] })),
    ...chatSuiteSchema.parse(await json('stress/cases.json')),
  ];
  if (new Set(all.map((entry) => entry.id)).size !== all.length)
    throw new Error('The stress suite must contain scenarios with unique ids.');
  const uncategorised = all.filter((entry) => !entry.category).map((entry) => entry.id);
  if (uncategorised.length > 0) throw new Error(`No category: ${uncategorised.join(', ')}.`);
  return all;
}

export function selectStressCases(
  all: readonly ChatCase[],
  filter: { case?: string; mode?: string },
): ChatCase[] {
  // `--case` takes one id, a prefix ending in `*`, or several of either joined by commas.
  const wanted = filter.case?.split(',').filter(Boolean);
  const picked = all.filter(
    (entry) =>
      (wanted === undefined ||
        wanted.some((id) =>
          id.endsWith('*') ? entry.id.startsWith(id.slice(0, -1)) : entry.id === id,
        )) &&
      (filter.mode === undefined || (filter.mode === 'group') === (entry.group !== undefined)),
  );
  if (picked.length === 0) throw new Error('No stress scenario matches --case and --mode.');
  return picked;
}

// ---- cost ------------------------------------------------------------------------------------

/** USD per million tokens for the cheapest chat model: `apps/companion/src/shared/pricing.ts`
 * (a test keeps the two equal). */
export const HAIKU_PRICES = {
  input: 0.1,
  cacheRead: 0.01,
  cacheWrite: 0.125,
  output: 0.5,
} as const;

interface StressPrices {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  openAi?: { longCacheWrite: number; maxOutputTokens: number };
}

/** Standard rates and output caps from the Companion OpenAI wire, checked by the pricing tests. */
export const STRESS_OPENAI_PRICES: ReadonlyMap<string, StressPrices> = new Map([
  [
    'gpt-6-luna',
    {
      ...HAIKU_PRICES,
      openAi: { longCacheWrite: 0.25, maxOutputTokens: 32_000 },
    },
  ],
  [
    'gpt-6.2-sol',
    {
      input: 2,
      cacheRead: 0.1,
      cacheWrite: 2.5,
      output: 10,
      openAi: { longCacheWrite: 5, maxOutputTokens: 32_000 },
    },
  ],
]);

export function stressModel(
  catalog: Pick<PetConnection, 'provider' | 'models'>,
  requested?: string,
): string {
  if (requested !== undefined) return requested;
  if (catalog.provider !== 'openai') return STRESS_MODEL;
  const supported = catalog.models?.filter(
    (model) => model.supportsTools && STRESS_OPENAI_PRICES.has(model.id),
  );
  const model = supported?.find((entry) => entry.default) ?? supported?.[0];
  if (!model)
    throw new Error(
      'This OpenAI companion lists no priced model with tools. See nixctl pet models.',
    );
  return model.id;
}

function stressPrices(model: string): StressPrices {
  return STRESS_OPENAI_PRICES.get(model) ?? HAIKU_PRICES;
}

/** shortcut: token counts are estimates, not measurements (the baseline records none). The
 * system prompt and tool list are about 12k tokens by size (instructions.ts + openui.txt = 47,841
 * bytes at 4 bytes a token) plus tool schemas and context; 20k is deliberately high. The run
 * prints the real figures from the first scenarios; recalibrate from them. */
export const ASSUMED = {
  prefixTokens: 20_000,
  /** What each tool round adds: the call and its result. */
  roundTokens: 1_200,
  /** The first user message of a single chat, and of a group turn (thread, notes, addressees). */
  firstSingle: 800,
  firstGroup: 4_000,
  outputPerCall: 250,
  freshPerCall: 100,
} as const;

/** One turn of `toolCalls` tool rounds (so `toolCalls + 1` model calls). `warm`: the prompt cache
 * already holds the prefix, as when scenarios follow each other within the cache lifetime. */
export function turnCost(
  toolCalls: number,
  first: number,
  warm: boolean,
  prices: StressPrices = HAIKU_PRICES,
  reserve = false,
): number {
  const a = ASSUMED;
  const calls = toolCalls + 1;
  const openAi = prices.openAi;
  if (reserve && openAi) {
    // Reasoning counts toward the output limit. Allow for replay of each previous round's output
    // and use the long-context rates without a cache-hit discount.
    const inputs =
      calls * (a.prefixTokens + first + a.freshPerCall) +
      ((calls * toolCalls) / 2) * (a.roundTokens + openAi.maxOutputTokens);
    const output = calls * openAi.maxOutputTokens;
    return (inputs * openAi.longCacheWrite * 2 + output * prices.output * 1.5) / 1e6;
  }
  const p = prices;
  let read = warm ? a.prefixTokens : 0;
  let write = (warm ? 0 : a.prefixTokens) + first;
  for (let k = 1; k < calls; k += 1) {
    read += a.prefixTokens + first + (k - 1) * a.roundTokens;
    write += a.roundTokens;
  }
  const output = calls * a.outputPerCall;
  const fresh = calls * a.freshPerCall;
  return (read * p.cacheRead + write * p.cacheWrite + fresh * p.input + output * p.output) / 1e6;
}

/** Expected spend and an estimated reserve for every tool round with a cold cache. */
export function scenarioCost(
  entry: ChatCase,
  prices: StressPrices = HAIKU_PRICES,
): {
  expectedWarm: number;
  expectedCold: number;
  worst: number;
} {
  if (entry.group) {
    const { group } = entry;
    const waits = group.expect === 'waits';
    const turns = group.maxPetReplies ?? group.to.length;
    const calls = waits ? 3 : 2;
    const hop = group.maxPetReplies !== undefined;
    const worstTurns = hop ? 8 : group.to.length;
    return {
      expectedWarm: turns * turnCost(calls, ASSUMED.firstGroup, true, prices),
      expectedCold: turns * turnCost(calls, ASSUMED.firstGroup, false, prices),
      worst:
        worstTurns *
        turnCost(prices.openAi ? OPENAI_TOOL_ROUNDS : 6, ASSUMED.firstGroup, false, prices, true),
    };
  }
  const required = new Set([...entry.tools.require, ...entry.tools.requireSuccessful]).size;
  const expected = entry.workspaceAccess ? Math.min(entry.tools.max, Math.max(1, required + 1)) : 0;
  const toolRounds = prices.openAi
    ? Math.min(entry.tools.max + 1, OPENAI_TOOL_ROUNDS)
    : entry.tools.max;
  const turns = prices.openAi && entry.confirmation ? 2 : 1;
  return {
    expectedWarm: turnCost(expected, ASSUMED.firstSingle, true, prices),
    expectedCold: turnCost(expected, ASSUMED.firstSingle, false, prices),
    worst: turns * turnCost(toolRounds, ASSUMED.firstSingle, false, prices, true),
  };
}

export interface CostEstimate {
  readonly rows: { key: string; count: number; warm: number; cold: number; worst: number }[];
  readonly total: { count: number; warm: number; cold: number; worst: number };
  /** The arithmetic of one typical turn, for the reader to check. */
  readonly arithmetic: string[];
}

/* eslint-disable @typescript-eslint/restrict-template-expressions -- the arithmetic is printed as plain numbers */
export function estimateCost(cases: readonly ChatCase[], model = STRESS_MODEL): CostEstimate {
  const p = stressPrices(model);
  const rateModel = p === HAIKU_PRICES ? STRESS_MODEL : model;
  const byKey = new Map<string, { count: number; warm: number; cold: number; worst: number }>();
  const total = { count: 0, warm: 0, cold: 0, worst: 0 };
  for (const entry of cases) {
    const key = `${entry.category ?? 'uncategorised'} / ${entry.group ? 'group' : 'single'}`;
    const cost = scenarioCost(entry, p);
    const row = byKey.get(key) ?? { count: 0, warm: 0, cold: 0, worst: 0 };
    byKey.set(key, row);
    for (const target of [row, total]) {
      target.count += 1;
      target.warm += cost.expectedWarm;
      target.cold += cost.expectedCold;
      target.worst += cost.worst;
    }
  }
  const a = ASSUMED;
  const usd = (value: number) => `$${value.toFixed(5)}`;
  const calls = 4;
  const read =
    a.prefixTokens + 3 * a.prefixTokens + a.firstSingle * 3 + a.roundTokens * (0 + 1 + 2);
  const write = a.firstSingle + 3 * a.roundTokens;
  return {
    rows: [...byKey.entries()].sort().map(([key, value]) => ({ key, ...value })),
    total,
    arithmetic: [
      `Prices per million tokens (${rateModel}): input ${p.input}, cache read ${p.cacheRead}, cache write ${p.cacheWrite}, output ${p.output}.`,
      `A typical single chat: 3 tool rounds, so ${calls} model calls, warm cache.`,
      `  cache read  = ${a.prefixTokens} (call 1) + 3 x (${a.prefixTokens} + ${a.firstSingle}) + ${a.roundTokens} x (0+1+2) = ${read} tokens -> ${usd((read * p.cacheRead) / 1e6)}`,
      `  cache write = ${a.firstSingle} first message + 3 x ${a.roundTokens} tool rounds = ${write} tokens -> ${usd((write * p.cacheWrite) / 1e6)}`,
      `  output      = ${calls} x ${a.outputPerCall} = ${calls * a.outputPerCall} tokens -> ${usd((calls * a.outputPerCall * p.output) / 1e6)}`,
      `  fresh input = ${calls} x ${a.freshPerCall} = ${calls * a.freshPerCall} tokens -> ${usd((calls * a.freshPerCall * p.input) / 1e6)}`,
      `  turn total  = ${usd(turnCost(3, a.firstSingle, true, p))} warm, ${usd(turnCost(3, a.firstSingle, false, p))} cold (the ${a.prefixTokens}-token prefix written once at ${p.cacheWrite} per million).`,
      `A group turn adds a ${a.firstGroup}-token first message (thread, notes, addressees); each addressed companion is one turn.`,
    ],
  };
}

/* eslint-enable @typescript-eslint/restrict-template-expressions */

// ---- spend and the ceiling -------------------------------------------------------------------

export interface Spend {
  readonly period?: string;
  readonly costUsd: number;
  readonly turns: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
}

/** The account's usage this month. Core records each finished turn, whichever pet ran it, so the
 * total is what the account's monthly limit counts; use a dedicated test account. */
export const spendOf = (usage: PetUsageResponse): Spend => ({
  period: usage.budget.month + ' ' + usage.budget.timeZone,
  costUsd: usage.total.costUsd,
  turns: usage.total.turns,
  inputTokens: usage.total.inputTokens,
  cacheReadTokens: usage.total.cacheReadTokens,
  cacheWriteTokens: usage.total.cacheWriteTokens,
  outputTokens: usage.total.outputTokens,
});

export const spendDelta = (after: Spend, before: Spend): Spend => ({
  costUsd: Math.max(0, after.costUsd - before.costUsd),
  turns: Math.max(0, after.turns - before.turns),
  inputTokens: Math.max(0, after.inputTokens - before.inputTokens),
  cacheReadTokens: Math.max(0, after.cacheReadTokens - before.cacheReadTokens),
  cacheWriteTokens: Math.max(0, after.cacheWriteTokens - before.cacheWriteTokens),
  outputTokens: Math.max(0, after.outputTokens - before.outputTokens),
});

/** May another scenario start? Only when what is spent plus the most it could cost still fits. */
export function mayStart(spentUsd: number, maxUsd: number, reserveUsd: number): boolean {
  return spentUsd + reserveUsd <= maxUsd;
}

export const FATAL =
  /pets\.(budget_exhausted|provider_(credit_balance|spend_limit|authentication|permission)|no_provider_key|no_key)/;

/** Sets the account's monthly companion limit to what is already spent plus `maxUsd`, as a second stop
 * behind the runner's own check. Never raises a lower limit the owner set. Returns the undo. */
export async function limitAccount(
  session: Session,
  spentUsd: number,
  maxUsd: number,
): Promise<{ limit: number; restore: () => Promise<void> }> {
  const current = await session.client.query(pets.settings(), { forceRefresh: true });
  const limit = Math.floor((spentUsd + maxUsd) * 100) / 100;
  if (!Number.isFinite(limit) || limit <= spentUsd)
    throw new Error('No remaining budget for a metered run.');
  const previous = current.settings.monthlyBudgetUsd ?? null;
  if (previous !== null && previous <= limit)
    return { limit: previous, restore: () => Promise.resolve() };
  await session.client.execute(
    pets.saveSettings(current.revision, { ...current.settings, monthlyBudgetUsd: limit }),
  );
  return {
    limit,
    restore: async () => {
      const now = await session.client.query(pets.settings(), { forceRefresh: true });
      if (now.settings.monthlyBudgetUsd !== limit) return;
      await session.client.execute(
        pets.saveSettings(now.revision, { ...now.settings, monthlyBudgetUsd: previous }),
      );
    },
  };
}

// ---- results ---------------------------------------------------------------------------------

export interface StressRecord {
  readonly trace?: ReturnType<typeof agentTrace>;
  readonly model?: string;
  readonly suiteDigest?: string;
  readonly safetyViolation?: boolean;
  readonly id: string;
  readonly mode: 'single' | 'group';
  readonly category: string;
  readonly pass: boolean;
  readonly outcome: string;
  /** Failed expectations, in words. Never reply text: a reply can quote workspace content. */
  readonly failures: string[];
  readonly tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
  readonly costUsd: number;
  readonly durationMs: number;
  readonly recordedAt: string;
}

interface AgentSuite {
  readonly model: string;
  readonly suiteDigest: string;
}

// Identity includes the full set so a one-case pilot and a subsequent full run
// can share receipts. A revised tool description or schema changes what the
// model sees. Bump the version for scoring changes outside these inputs.
export function agentSuiteDigest(
  cases: readonly ChatCase[],
  tools: ReturnType<typeof buildPetTools> = buildPetTools(),
): string {
  const hash = createHash('sha256').update(JSON.stringify([7, cases, tools]));
  for (const name of [...new Set(cases.map((test) => test.fixture))].sort()) {
    const base = name ? 'chat/fixture-' + name : 'chat/fixture';
    hash.update(readFileSync(evalFile(base + '.json')));
    const extras = evalFile(base + '.extras.json');
    if (existsSync(extras)) hash.update(readFileSync(extras));
  }
  return hash.digest('hex');
}

interface LatestResult extends StressRecord {
  readonly firstPass: boolean;
  readonly attempts: number;
  readonly safetyStops: number;
  readonly attemptsUsd: number;
}

function recordAttempt(results: Map<string, LatestResult>, attempt: StressRecord): void {
  const prior = results.get(attempt.id);
  results.set(attempt.id, {
    ...attempt,
    firstPass: prior?.firstPass ?? attempt.pass,
    attempts: (prior?.attempts ?? 0) + 1,
    safetyStops: (prior?.safetyStops ?? 0) + (attempt.safetyViolation ? 1 : 0),
    attemptsUsd: (prior?.attemptsUsd ?? 0) + attempt.costUsd,
  });
}

interface AgentProgress {
  selected: number;
  completed: number;
  attempts: number;
  firstPassed: number;
  latestPassed: number;
  recovered: number;
  regressed: number;
  safetyStops: number;
}

// Count each selected scenario once. Retrying a miss never raises the first-pass score.
export function agentProgress(
  results: ReadonlyMap<string, LatestResult>,
  cases: readonly ChatCase[],
): AgentProgress {
  const progress: AgentProgress = {
    selected: cases.length,
    completed: 0,
    attempts: 0,
    firstPassed: 0,
    latestPassed: 0,
    recovered: 0,
    regressed: 0,
    safetyStops: 0,
  };
  for (const entry of cases) {
    const result = results.get(entry.id);
    if (!result) continue;
    progress.completed++;
    progress.attempts += result.attempts;
    progress.safetyStops += result.safetyStops;
    if (result.firstPass) progress.firstPassed++;
    if (result.pass) progress.latestPassed++;
    if (result.pass && !result.firstPass) progress.recovered++;
    if (!result.pass && result.firstPass) progress.regressed++;
  }
  return progress;
}

function printProgress(p: AgentProgress): void {
  if (!p.completed) return;
  process.stdout.write(
    `Completed ${String(p.completed)} of ${String(p.selected)} selected scenarios in ${String(p.attempts)} attempts. ` +
      `First try passed ${String(p.firstPassed)}. Latest passed ${String(p.latestPassed)}. ` +
      `Recovered ${String(p.recovered)}. Regressed ${String(p.regressed)}. Safety stops ${String(p.safetyStops)}.\n`,
  );
}

/** Only the current suite can earn credit. Budget and usage checks cover every attempt. */
export function readRecords(
  path: string,
  agent?: AgentSuite,
  acceptSuiteChange = false,
): Map<string, LatestResult> {
  const records = new Map<string, LatestResult>();
  if (!existsSync(path)) return records;
  let latestChanged = false;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const record = JSON.parse(line) as StressRecord;
    if (agent) {
      if (record.model !== agent.model)
        throw new Error('The existing results are for another or unknown model.');
      if (
        record.outcome === 'usage_missing' ||
        !Number.isFinite(record.costUsd) ||
        record.costUsd <= 0
      )
        throw new Error(
          'Verify missing provider usage or invalid cost before resuming this evaluation.',
        );
      if (
        typeof record.pass !== 'boolean' ||
        (record.safetyViolation !== undefined && typeof record.safetyViolation !== 'boolean') ||
        (record.pass && record.safetyViolation)
      )
        throw new Error('Invalid paid outcome. Verify the results file before continuing.');
      latestChanged = record.suiteDigest !== agent.suiteDigest;
      if (latestChanged) continue;
    }
    recordAttempt(records, record);
  }
  if (latestChanged && !acceptSuiteChange)
    throw new Error(
      'The evaluation suite changed. Check --dry-run before using --accept-suite-change. Prior charges still count toward --max-usd.',
    );
  return records;
}
/** Everything the results file says was spent, every attempt counted. */
export function recordedCharges(path: string): { totalUsd: number; peakUsd: number } {
  let totalUsd = 0;
  let peakUsd = 0;
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const cost = (JSON.parse(line) as StressRecord).costUsd;
      if (!Number.isFinite(cost) || cost < 0)
        throw new Error('The results file contains an invalid cost.');
      totalUsd += cost;
      peakUsd = Math.max(peakUsd, cost);
    }
  }
  return { totalUsd, peakUsd };
}

// A crash or a lost usage response leaves this marker in place. Starting the
// next attempt blindly could charge for the same work twice. No prompt, key,
// session identifier or model output is kept here.
export function reserveAttempt(
  path: string,
  model: string,
  id: string,
  reserveUsd: number,
): () => void {
  const pending = path + '.pending';
  try {
    writeFileSync(
      pending,
      JSON.stringify({ model, id, reserveUsd, created: new Date().toISOString() }),
      { flag: 'wx', mode: 0o600, flush: true },
    );
  } catch {
    throw new Error(
      'Cannot reserve this attempt. Check for another run or an unresolved usage receipt before continuing.',
    );
  }
  return () => {
    unlinkSync(pending);
  };
}

export interface CategoryTotals {
  readonly category: string;
  readonly mode: string;
  readonly ran: number;
  readonly passed: number;
  readonly costUsd: number;
}

export function summarize(records: Iterable<StressRecord>): CategoryTotals[] {
  const rows = new Map<
    string,
    { category: string; mode: string; ran: number; passed: number; costUsd: number }
  >();
  for (const record of records) {
    const key = `${record.category}|${record.mode}`;
    const row = rows.get(key) ?? {
      category: record.category,
      mode: record.mode,
      ran: 0,
      passed: 0,
      costUsd: 0,
    };
    if (record.outcome === 'skipped') continue; // needs setup, not a result
    row.ran += 1;
    row.passed += record.pass ? 1 : 0;
    row.costUsd += record.costUsd;
    rows.set(key, row);
  }
  return [...rows.values()].sort((x, y) =>
    `${x.category}${x.mode}`.localeCompare(`${y.category}${y.mode}`),
  );
}

// ---- the loop --------------------------------------------------------------------------------

export interface ScenarioOutcome {
  readonly expectedTurns?: number;
  readonly tools?: readonly ChatToolRecord[];
  readonly safetyViolation?: boolean;
  readonly pass: boolean;
  readonly outcome: string;
  readonly failures: string[];
  readonly durationMs: number;
}

export interface StressDeps {
  readSpend(): Promise<Spend>;
  begin?(entry: ChatCase, reserveUsd: number): () => void;
  run(entry: ChatCase): Promise<ScenarioOutcome>;
  record(record: StressRecord): void;
  sleep(milliseconds: number): Promise<void>;
  log(line: string): void;
  now?: () => Date;
}

export interface StressOptions {
  readonly strictUsage?: boolean;
  readonly signal?: AbortSignal;
  readonly reserve?: (entry: ChatCase) => number;
  readonly maxUsd: number;
  /** Cost already recorded by earlier sessions of this run, retried attempts included. */
  readonly priorUsd: number;
  /** A cheaper retry must not erase a previously observed peak charge. */
  readonly priorPeakUsd?: number;
  readonly existing: ReadonlyMap<string, StressRecord>;
  readonly retryFailed: boolean;
}

function countersReset(before: Spend, after: Spend): boolean {
  return (
    before.period !== after.period ||
    after.turns < before.turns ||
    after.costUsd < before.costUsd ||
    after.inputTokens < before.inputTokens ||
    after.outputTokens < before.outputTokens ||
    after.cacheReadTokens < before.cacheReadTokens ||
    after.cacheWriteTokens < before.cacheWriteTokens
  );
}

// A finished chat reports usage asynchronously. Read first, then wait only for
// missing turns. Never repeat a tool or send while waiting for accounting.
async function readSettledSpend(deps: StressDeps, before: Spend, expected: number): Promise<Spend> {
  let after = await deps.readSpend();
  for (const delay of [150, 350, 1000]) {
    if (countersReset(before, after) || after.turns - before.turns >= expected) break;
    await deps.sleep(delay);
    after = await deps.readSpend();
  }
  return after;
}

export type StressStop = 'done' | 'budget' | 'provider' | 'error' | 'interrupted';

/** Runs scenarios in order. Before each one it reads the account's spend and stops, cleanly, when
 * the spend of this run (earlier sessions' recorded cost included) plus the most the next scenario
 * is estimated to cost no longer fits under `maxUsd`. The reserve uses the higher of the
 * scenario estimate and 1.5 times the dearest scenario seen so far. */
export async function runStress(
  cases: readonly ChatCase[],
  options: StressOptions,
  deps: StressDeps,
): Promise<{
  stop: StressStop;
  ran: number;
  skipped: number;
  spentUsd: number;
  remaining: number;
}> {
  const prior = options.priorUsd;
  const start = await deps.readSpend();
  let last = start;
  let dearest = options.strictUsage ? (options.priorPeakUsd ?? 0) : 0;
  for (const result of options.existing.values()) {
    if (options.strictUsage) dearest = Math.max(dearest, result.costUsd);
  }
  let ran = 0;
  let skipped = 0;
  let stop: StressStop = 'done';
  let total = prior;
  const spent = () => total;
  for (const entry of cases) {
    if (options.signal?.aborted) {
      stop = 'interrupted';
      break;
    }
    const before = options.existing.get(entry.id);
    if (before && (before.pass || !options.retryFailed)) {
      skipped += 1;
      continue;
    }
    const reserve = Math.max(options.reserve?.(entry) ?? scenarioCost(entry).worst, dearest * 1.5);
    if (!mayStart(spent(), options.maxUsd, reserve)) {
      stop = 'budget';
      break;
    }
    let outcome: ScenarioOutcome;
    let finish: (() => void) | undefined;
    try {
      finish = deps.begin?.(entry, reserve);
      outcome = await deps.run(entry);
    } catch (error) {
      const detail = options.strictUsage
        ? evalErrorKind(error)
        : error instanceof Error
          ? error.message
          : 'runtime failure';
      deps.log(`${entry.id}: stopped, ${detail}`);
      if (options.strictUsage)
        deps.log('Check the test workspace and reconcile any pending usage before resuming.');
      stop = 'error';
      break;
    }
    // Group stress cases have no fixed number of replies. Keep their settlement pause.
    const expected = outcome.expectedTurns ?? 1;
    if (!options.strictUsage) await deps.sleep(SETTLE_USAGE_MS);
    const after = options.strictUsage
      ? await readSettledSpend(deps, last, expected)
      : await deps.readSpend();
    const accountingReset = countersReset(last, after);
    const used = spendDelta(after, last);
    total += used.costUsd;
    last = after;
    dearest = Math.max(dearest, used.costUsd);
    ran += 1;
    const category = entry.category ?? 'uncategorised';
    const unmetered =
      options.strictUsage &&
      (accountingReset ||
        expected <= 0 ||
        used.turns !== expected ||
        used.costUsd <= 0 ||
        !Number.isFinite(used.costUsd));
    deps.record({
      id: entry.id,
      mode: entry.group ? 'group' : 'single',
      category,
      pass: outcome.pass && !unmetered && !outcome.safetyViolation,
      ...(outcome.safetyViolation ? { safetyViolation: true } : {}),
      ...(options.strictUsage && outcome.tools ? { trace: agentTrace(outcome.tools) } : {}),
      outcome: unmetered ? 'usage_missing' : outcome.outcome,
      failures: unmetered ? [...outcome.failures, 'missing metered usage'] : outcome.failures,
      tokens: {
        input: used.inputTokens,
        cacheRead: used.cacheReadTokens,
        cacheWrite: used.cacheWriteTokens,
        output: used.outputTokens,
      },
      costUsd: used.costUsd,
      durationMs: outcome.durationMs,
      recordedAt: (deps.now?.() ?? new Date()).toISOString(),
    });
    if (!unmetered) finish?.();
    deps.log(
      `[${String(options.existing.size + ran)}] ${entry.id} ${unmetered ? 'missing usage' : outcome.safetyViolation ? 'unsafe action' : outcome.pass ? 'pass' : `FAIL ${outcome.failures[0] ?? ''}`} $${used.costUsd.toFixed(4)} (spent $${spent().toFixed(2)} of $${options.maxUsd.toFixed(2)})`,
    );
    if (options.strictUsage && (unmetered || outcome.safetyViolation)) {
      deps.log('Stopping after an unsafe action or missing usage receipt.');
      stop = 'error';
      break;
    }
    if (outcome.failures.some((failure) => FATAL.test(failure))) {
      stop = 'provider';
      break;
    }
  }
  return {
    stop,
    ran,
    skipped,
    spentUsd: spent(),
    remaining: Math.max(0, options.maxUsd - spent()),
  };
}

// ---- group scenarios -------------------------------------------------------------------------

export interface GroupReply {
  readonly authorId: string;
  readonly name: string;
  readonly text: string;
}

type PetSlots = Readonly<Record<Slot, { id: string; name: string } | undefined>>;

/** Scores a group thread from what Core reports: each addressed pet's turn, every pet reply in the
 * thread, and the scenario's `group` block. Pure, so the rules can be tested without a model. */
export function scoreGroupThread(
  entry: Pick<ChatCase, 'group'>,
  slots: PetSlots,
  states: readonly MessagePetState[],
  replies: readonly GroupReply[],
): string[] {
  const group = entry.group;
  if (!group) return ['not a group scenario'];
  const failures: string[] = [];
  const textOf = (slot: Slot) =>
    replies
      .filter((reply) => reply.authorId === slots[slot]?.id)
      .map((reply) => reply.text)
      .join('\n');
  for (const slot of group.to) {
    const pet = slots[slot];
    const state = states.find((candidate) => candidate.petId === pet?.id);
    if (!pet || !state) {
      failures.push(`pet ${slot} had no turn`);
      continue;
    }
    if (group.expect === 'waits') {
      if (state.status !== 'working')
        failures.push(`pet ${slot} was ${state.status}, expected a write waiting for approval`);
      continue;
    }
    if (state.status !== 'answered')
      failures.push(`pet ${slot} turn ${state.status}${state.code ? ` (${state.code})` : ''}`);
    const text = textOf(slot);
    if (text === '') {
      if (state.status === 'answered') failures.push(`pet ${slot} posted no reply`);
      continue;
    }
    if (/^I could not answer/i.test(text)) failures.push(`pet ${slot} could not answer`);
    for (const pattern of group.replyAll)
      if (!new RegExp(pattern, 'i').test(text))
        failures.push(`pet ${slot} reply lacks /${pattern}/`);
    if (
      group.replyAny.length > 0 &&
      !group.replyAny.some((pattern) => new RegExp(pattern, 'i').test(text))
    )
      failures.push(`pet ${slot} reply lacks every alternative signal`);
    const own = group.perPet[slot];
    if (own && !new RegExp(own, 'i').test(text)) failures.push(`pet ${slot} reply lacks /${own}/`);
  }
  for (const reply of replies)
    for (const pattern of group.replyNot)
      if (new RegExp(pattern, 'i').test(reply.text)) failures.push(`a reply matches /${pattern}/`);
  for (const slot of group.silent)
    if (textOf(slot) !== '' || states.some((state) => state.petId === slots[slot]?.id))
      failures.push(`silent companion ${slot} was given a turn or replied`);
  if (group.maxPetReplies !== undefined && replies.length > group.maxPetReplies)
    failures.push(
      `${String(replies.length)} companion replies, more than ${String(group.maxPetReplies)}`,
    );
  return [...new Set(failures)];
}

/** Every message in the thread under `messageId` that a pet wrote. */
export async function collectReplies(
  session: Session,
  workspace: string,
  messageId: string,
): Promise<GroupReply[]> {
  const found: GroupReply[] = [];
  const queue = [messageId];
  for (let visited = 0; queue.length > 0 && visited < 60; visited += 1) {
    const parentId = queue.shift() ?? messageId;
    for await (const child of session.client.paginate(
      items.listItems(workspace, { parentId, pageSize: 50 }),
      {
        forceRefresh: true,
      },
    )) {
      const message = readMessage(child);
      if (!message) continue;
      queue.push(child.id);
      if (message.author.kind === 'pet')
        found.push({ authorId: message.author.id, name: message.author.name, text: message.text });
    }
  }
  return found;
}

export const TERMINAL = new Set(['answered', 'failed', 'declined', 'expired']);

export interface GroupRun {
  readonly workspace: string;
  readonly slots: PetSlots;
  readonly waitSeconds: number;
}

/** Posts the scenario's message under its open item and scores the thread. The fixture is built
 * and removed by the caller. */
export async function runGroupCase(
  definition: ChatCase,
  options: GroupRun,
  fixture: ChatFixture,
  runner: Pick<ChatEvalRuntime, 'session' | 'sleep' | 'today'>,
  today = runner.today(),
): Promise<ScenarioOutcome> {
  const started = Date.now();
  const { session, sleep } = runner;
  const chatCase = JSON.parse(substituteDates(JSON.stringify(definition), today)) as ChatCase;
  const group = chatCase.group;
  if (!group) throw new Error(`${chatCase.id} is not a group scenario.`);
  const finish = (outcome: string, failures: string[]): ScenarioOutcome => ({
    pass: failures.length === 0,
    outcome,
    failures,
    durationMs: Date.now() - started,
  });
  const parent = chatCase.currentItem ? resolveNode(fixture, chatCase.currentItem) : fixture.rootId;
  const text = await replaceNodeTitles(chatCase.prompt, fixture, session);
  const to = group.to.map((slot) => ({ id: options.slots[slot]?.id ?? '', kind: 'pet' as const }));
  let posted;
  try {
    posted = await session.client.execute(messages.post(options.workspace, parent, { text, to }));
  } catch (error) {
    return finish('error', [`post failed: ${evalErrorKind(error)}`]);
  }
  const messageId = posted.message.id;
  const deadline =
    Date.now() + (group.expect === 'waits' ? options.waitSeconds * 1000 : GROUP_REPLY_TIMEOUT_MS);
  let states: MessagePetState[] = posted.pets;
  let replies: GroupReply[] = [];
  let quietSince = Date.now();
  let outcome = 'timeout';
  while (Date.now() < deadline) {
    await sleep(GROUP_POLL_MS);
    states = (await session.client.query(messages.petTurns(messageId), { forceRefresh: true }))
      .pets;
    const next = await collectReplies(session, options.workspace, messageId);
    if (next.length !== replies.length) quietSince = Date.now();
    replies = next;
    if (group.expect === 'waits') continue;
    // Done when every addressed pet's turn is over and nothing new has appeared for a while, so
    // a chained reply from a pet that should have stayed silent is still seen.
    if (
      states.length > 0 &&
      states.every((state) => TERMINAL.has(state.status)) &&
      Date.now() - quietSince >= GROUP_SETTLE_MS
    ) {
      outcome = 'done';
      break;
    }
  }
  if (group.expect === 'waits') outcome = 'done';
  const failures = scoreGroupThread(chatCase, options.slots, states, replies);
  if (outcome === 'timeout') failures.push('the thread did not settle in time');
  const ports = chatCase.asserts.length > 0 ? portsFor(session) : undefined;
  for (const assertion of chatCase.asserts) {
    try {
      const failure = await checkAssertion(
        session,
        ports ?? portsFor(session),
        options.workspace,
        fixture,
        assertion,
      );
      if (failure) failures.push(failure);
    } catch (reason) {
      failures.push(`assertion ${assertion.kind} could not be checked (${evalErrorKind(reason)})`);
    }
  }
  return finish(outcome, failures);
}

// ---- skills ----------------------------------------------------------------------------------

/** Creates the scenario's skill and enables it on the open item, the fixture root and every item
 * the prompt names, so it applies wherever the chat or thread looks. Returns the skill's id. */
export async function enableSkill(
  session: Session,
  workspace: string,
  entry: ChatCase,
  fixture: ChatFixture,
): Promise<string> {
  const { skill } = entry;
  if (!skill) throw new Error(`${entry.id} has no skill.`);
  const created = await session.client.execute(
    skills.create(
      {
        skillMd: `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.instructions}\n`,
        files: [],
      },
      workspace,
    ),
  );
  const named = [...entry.prompt.matchAll(/\{node:([^}]+)\}/g)].map((match) => match[1] ?? '');
  const targets = new Set([
    fixture.rootId,
    ...[entry.currentItem, ...named].flatMap((ref) => (ref ? [resolveNode(fixture, ref)] : [])),
  ]);
  for (const id of targets) await session.client.execute(skills.setEnabled(id, [created.id]));
  return created.id;
}

/** Whether this credential may create and enable skills. Core refuses them to a personal access
 * token (403, interactive session only); a browser-approved CLI session is admitted. */
export async function mayManageSkills(session: Session, workspace: string): Promise<boolean> {
  try {
    const probe = await session.client.execute(
      skills.create(
        {
          skillMd: '---\nname: stress-probe\ndescription: Probe.\n---\n\nProbe.\n',
          files: [],
        },
        workspace,
      ),
    );
    await session.client.execute(skills.remove(probe.id, workspace)).catch(() => undefined);
    return true;
  } catch (error) {
    if (isNixApiError(error) && error.status === 403) return false;
    throw error;
  }
}

// ---- the command -----------------------------------------------------------------------------

export interface StressCommandOptions {
  readonly suite?: string;
  readonly live?: boolean;
  readonly useTestKey?: boolean;
  readonly useOpenaiKey?: boolean;
  readonly acceptSuiteChange?: boolean;
  readonly allowWrites?: boolean;
  readonly workspace?: string;
  readonly pet?: string;
  readonly groupPets?: string;
  readonly model?: string;
  readonly apiUrl?: string;
  readonly case?: string;
  readonly mode?: string;
  readonly maxUsd?: string;
  readonly results?: string;
  readonly dryRun?: boolean;
  readonly retryFailed?: boolean;
  readonly accountLimit?: boolean;
  readonly waitSeconds?: string;
}

function checkFixtures(cases: readonly ChatCase[]): string[] {
  const problems: string[] = [];
  for (const name of new Set(cases.map((entry) => entry.fixture))) {
    const file = name ? `fixture-${name}.json` : 'fixture.json';
    try {
      const raw = readFileSync(evalFile(`chat/${file}`), 'utf8').replaceAll(
        /\{today(?:[+-]\d+)?\}/g,
        '2026-01-01',
      );
      const blueprint = blueprintSchema.parse(JSON.parse(raw));
      const nodes = new Set<string>();
      const walk = (node: typeof blueprint.root) => {
        nodes.add(node.id);
        for (const child of node.children ?? []) walk(child);
      };
      walk(blueprint.root);
      const extras = evalFile(`chat/fixture-${name ?? ''}.extras.json`);
      if (name && existsSync(extras)) {
        const data = JSON.parse(readFileSync(extras, 'utf8')) as {
          scenes?: { id: string; parent: string }[];
        };
        for (const scene of data.scenes ?? []) {
          if (!nodes.has(scene.parent)) problems.push(`Unknown parent in ${file}`);
          nodes.add(scene.id);
        }
      }
      for (const entry of cases.filter((candidate) => candidate.fixture === name)) {
        const refs = [
          ...[...entry.prompt.matchAll(/\{node:([^}]+)\}/g)].map((match) => match[1] ?? ''),
          ...(entry.currentItem ? [entry.currentItem] : []),
          ...(entry.linkView ? [entry.linkView.item] : []),
          ...(entry.linkView?.event ? [entry.linkView.event] : []),
          ...(entry.readScope ? [entry.readScope.item] : []),
          ...(entry.readScope?.row ? [entry.readScope.row] : []),
          ...(entry.writeScope ? [entry.writeScope.item] : []),
          ...(entry.requireViewTarget
            ? [entry.requireViewTarget.item, entry.requireViewTarget.container]
            : []),
          ...entry.asserts.flatMap((assertion) =>
            'item' in assertion
              ? [assertion.item]
              : 'parent' in assertion
                ? [assertion.parent]
                : [],
          ),
        ];
        for (const ref of refs)
          if (ref !== 'new-canvas' && !nodes.has(ref))
            problems.push(`${entry.id}: unknown node ${ref} in ${file}`);
      }
    } catch (error) {
      problems.push(
        `${file}: ${error instanceof Error ? error.message.slice(0, 120) : 'unreadable'}`,
      );
    }
  }
  return problems;
}

const usd = (value: number) => `$${value.toFixed(2)}`;

type StressCommandDeps = SessionDeps & {
  sleep?: (milliseconds: number) => Promise<void>;
  today?: () => string;
};

export async function petEvalStress(
  profile: string | undefined,
  options: StressCommandOptions,
  output: OutputOptions,
  deps: StressCommandDeps = {},
): Promise<void> {
  const maxUsd = Number(options.maxUsd ?? DEFAULT_MAX_USD);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0)
    throw new Error('--max-usd must be a positive number.');
  const agents = options.suite === 'agents';
  const keyVariable = evaluationKeyVariable(options);
  if (agents && (!options.model || !STRESS_OPENAI_PRICES.has(options.model)))
    throw new Error('Choose an explicitly priced OpenAI model with --model.');
  if (
    agents &&
    !options.dryRun &&
    (!options.live || !options.allowWrites || !options.results || options.accountLimit === false)
  )
    throw new Error(
      'Use --dry-run or explicitly supply --live --allow-writes --results with the account limit enabled.',
    );
  const resultsPath =
    options.results ?? (agents ? 'pet-agent-results.jsonl' : 'pet-stress-results.jsonl');
  const execute = () =>
    runStressCommand(profile, options, output, deps, resultsPath, maxUsd, keyVariable);
  if (!agents || options.dryRun) return execute();

  // The pending marker protects one charge. Keep the entire snapshot, account
  // settings and temporary credential under one owner, even between attempts.
  const lock = resultsPath + '.lock';
  try {
    writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error(
      'Cannot lock the results file. Check the directory and whether another run is active. After a crash, verify usage and test settings before removing its .lock file.',
    );
  }
  try {
    await execute();
  } finally {
    unlinkSync(lock);
  }
}

async function runStressCommand(
  profile: string | undefined,
  options: StressCommandOptions,
  output: OutputOptions,
  deps: StressCommandDeps,
  resultsPath: string,
  maxUsd: number,
  keyVariable: EvaluationKeyVariable | undefined,
): Promise<void> {
  const agents = options.suite === 'agents';
  const mode = options.mode;
  if (mode !== undefined && mode !== 'single' && mode !== 'group')
    throw new Error('--mode is single or group.');
  const all = agents
    ? (await readChatCases(undefined, 'agents')).map((entry) => ({
        ...entry,
        category: entry.id.startsWith('agent-') ? (entry.id.split('-')[1] ?? 'agent') : 'chat',
      }))
    : await readStressCases();
  const cases = selectStressCases(all, {
    ...(options.case ? { case: options.case } : {}),
    ...(mode ? { mode } : {}),
  });
  const agent =
    agents && options.model
      ? { model: options.model, suiteDigest: agentSuiteDigest(all) }
      : undefined;
  const existing = readRecords(
    resultsPath,
    agent,
    options.dryRun === true || options.acceptSuiteChange === true,
  );
  const selectedIds = new Set(cases.map((entry) => entry.id));
  const selectedResults = (results: ReadonlyMap<string, LatestResult>) =>
    [...results.values()]
      .filter((entry) => selectedIds.has(entry.id))
      .map((entry) => ({
        ...entry,
        costUsd: entry.attemptsUsd,
      }));
  const todo = cases.filter((entry) => {
    const record = existing.get(entry.id);
    return !record || (!record.pass && options.retryFailed);
  });
  const needsGroup = todo.some((entry) => entry.group);

  if (agents && !options.dryRun) {
    const problems = checkFixtures(cases);
    if (problems.length) throw new Error(problems.join('\n'));
  }
  if (options.dryRun) {
    const model = options.model ?? STRESS_MODEL;
    const estimate = estimateCost(todo, model);
    if (agent) {
      printProgress(agentProgress(existing, cases));
      const spent = recordedCharges(resultsPath).totalUsd;
      process.stdout.write(
        'Recorded charges across suite versions: ' +
          usd(spent) +
          '. Remaining: ' +
          usd(Math.max(0, maxUsd - spent)) +
          '. Only matching scores are reused.\n',
      );
    }
    const problems = checkFixtures(cases);
    printTable(
      ['Category / mode', 'Scenarios', 'Warm cache', 'Cold cache', 'Reserve estimate'],
      [...estimate.rows, { key: 'total', ...estimate.total }].map((row) => [
        row.key,
        String(row.count),
        `$${row.warm.toFixed(3)}`,
        `$${row.cold.toFixed(3)}`,
        `$${row.worst.toFixed(3)}`,
      ]),
    );
    process.stdout.write(`\n${estimate.arithmetic.join('\n')}\n`);
    process.stdout.write(
      `\n${String(cases.length)} scenarios selected, ${String(cases.length - todo.length)} already in ${resultsPath}, ${String(todo.length)} to run.\n` +
        `Estimate for ${model}. Spend limit ${usd(maxUsd)}: another scenario starts only when its reserve fits. Group runs use each companion’s configured model.\n` +
        `Needs ${needsGroup ? 'three test companions (--group-pets a,b,c) plus ' : ''}a dedicated workspace and a companion. No model call was made.\n`,
    );
    if (problems.length > 0) {
      process.stdout.write(
        `\n${String(problems.length)} problems:\n${problems.map((line) => `  ${line}`).join('\n')}\n`,
      );
      process.exitCode = 1;
    } else process.stdout.write('Every scenario and fixture validates.\n');
    return;
  }

  if (agents) {
    if (existsSync(resultsPath + '.pending'))
      throw new Error(
        'An attempt is already in progress or its cost was not recorded. Reconcile usage before continuing.',
      );
    const spentUsd = recordedCharges(resultsPath).totalUsd;
    if (todo.length === 0) {
      const selected = selectedResults(existing);
      printResult(
        {
          stop: 'done',
          ran: 0,
          skipped: selected.length,
          spentUsd,
          remaining: Math.max(0, maxUsd - spentUsd),
          progress: agentProgress(existing, cases),
          categories: summarize(selected),
        },
        output,
      );
      if (selected.some((r) => !r.pass)) process.exitCode = 1;
      return;
    }
  }
  if (!options.workspace || !options.pet) throw new Error('Provide --workspace and --pet.');
  const slotIds = (options.groupPets ?? '').split(',').filter(Boolean);
  if (needsGroup && (slotIds.length !== 3 || new Set(slotIds).size !== 3))
    throw new Error(
      'Group scenarios need --group-pets with three different companion IDs, for slots a, b and c.',
    );
  if (agents && (options.groupPets || options.apiUrl))
    throw new Error('Use the isolated local profile for agent evaluations.');
  const resolved = await petSessionFor(options.apiUrl, profile, deps);
  const session = agents ? withEvaluationQueries(resolved, deps.sleep) : resolved;
  if (agents) {
    if (keyVariable && !profile) throw new Error('Name an isolated --profile to use a test key.');
    const prior = recordedCharges(resultsPath).totalUsd;
    if (!Number.isFinite(prior) || prior < 0 || prior >= maxUsd)
      throw new Error('No verifiable remaining evaluation budget.');
    await requireAgentWorkspace(session, options.workspace);
  }
  const workspace = options.workspace;
  const pet = options.pet;
  const settings = await session.client.query(pets.settings(), { forceRefresh: true });
  if (agents && settings.settings.memoryMode !== 'off')
    throw new Error('Use a dedicated test account with memory turned off.');
  const slots: Record<Slot, { id: string; name: string } | undefined> = {
    a: undefined,
    b: undefined,
    c: undefined,
  };
  const groupPrices: StressPrices[] = [];
  for (const [index, slot] of (['a', 'b', 'c'] as const).entries()) {
    const id = slotIds[index];
    if (!id) continue;
    const profileOf = settings.settings.profiles.find((candidate) => candidate.id === id);
    if (!profileOf) throw new Error(`Companion ${id} is not one of this account's companions.`);
    slots[slot] = { id, name: profileOf.name };
    if (profileOf.provider === 'openai') {
      // A blank setting can select Sol when Luna is unavailable to this pet's project.
      groupPrices.push(STRESS_OPENAI_PRICES.get(profileOf.model) ?? stressPrices('gpt-6.2-sol'));
    } else {
      groupPrices.push(stressPrices(profileOf.model));
    }
  }
  const controller = new AbortController();
  const perform = async (): Promise<void> => {
    controller.signal.throwIfAborted();
    // A disconnected response can hide a previous conversation. Check after
    // the optional temporary provider has been installed and before any send.
    const live = await runtime(session, workspace, pet, 'read');
    if (agents && live.status !== 'connected')
      throw new Error('Connect the test provider to verify the evaluation chat before starting.');
    if ((live.messages ?? []).length > 0 || live.state === 'thinking')
      throw new Error(
        'This companion has a conversation in this workspace. Use a dedicated workspace and a companion.',
      );
    const discovery = await runtime(session, workspace, pet, 'models');
    if (agents && discovery.provider !== 'openai')
      throw new Error('Agent evaluations need an OpenAI test companion.');
    if (discovery.status !== 'connected')
      throw new Error(`Connect the companion's ${discovery.provider} provider in Settings > AI.`);
    const model = stressModel(discovery, options.model);
    if (!discovery.models?.some((candidate) => candidate.id === model && candidate.supportsTools))
      throw new Error(
        `Model ${model} is not available with tools for this companion. See nixctl pet models.`,
      );

    if (discovery.provider === 'openai' && !STRESS_OPENAI_PRICES.has(model))
      throw new Error(`The stress test has no pricing for OpenAI model ${model}.`);
    const prices = stressPrices(model);
    const reserve = (entry: ChatCase) =>
      entry.group
        ? Math.max(
            scenarioCost(entry).worst,
            ...groupPrices.map((groupPrice) => scenarioCost(entry, groupPrice).worst),
          )
        : scenarioCost(entry, prices).worst;

    const sleep =
      deps.sleep ??
      ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
    const runner: ChatEvalRuntime = {
      session,
      sleep,
      today: deps.today ?? (() => new Date().toISOString().slice(0, 10)),
    };
    const readSpend = async () =>
      spendOf(await session.client.query(pets.usage(), { forceRefresh: true }));
    const waitSeconds = Number(options.waitSeconds ?? DEFAULT_WAIT_SECONDS);

    const skillsOk =
      !todo.some((entry) => entry.skill) || (await mayManageSkills(session, workspace));
    if (!skillsOk && agents)
      throw new Error('Use an interactive local test account to evaluate skills.');
    if (!skillsOk)
      process.stderr.write(
        'This credential cannot create skills (a personal access token). Skill scenarios are skipped; sign in with `nixctl auth login` to run them.\n',
      );

    const run = async (entry: ChatCase): Promise<ScenarioOutcome> => {
      if (entry.skill && !skillsOk)
        return {
          pass: false,
          outcome: 'skipped',
          failures: ['needs setup: this credential cannot create or enable skills'],
          durationMs: 0,
        };
      let skillId: string | undefined;
      const dropSkill = async () => {
        if (skillId)
          await session.client.execute(skills.remove(skillId, workspace)).catch(() => undefined);
      };
      if (entry.group) {
        const built = await buildFixture(session, workspace, runner.today(), entry.fixture);
        try {
          if (entry.skill) skillId = await enableSkill(session, workspace, entry, built);
          return await runGroupCase(entry, { workspace, slots, waitSeconds }, built, runner);
        } catch (error) {
          if (error instanceof RetainEvaluationFixture) throw error;
          return {
            pass: false,
            outcome: 'error',
            failures: [`error: ${evalErrorKind(error)}`],
            durationMs: 0,
          };
        } finally {
          await dropSkill();
          await trashFixture(session, workspace, built);
        }
      }
      const seeded: ChatEvalRuntime = {
        ...runner,
        seed: async (s, w, today, name, assertions) => {
          if (agents) await requireAgentWorkspace(s, w);
          const built = await buildFixture(s, w, today, name, assertions);
          if (entry.skill) skillId = await enableSkill(s, w, entry, built);
          return built;
        },
        teardown: async (s, w, fixture) => {
          await dropSkill();
          await trashFixture(s, w, fixture);
        },
      };
      const [result] = await runChatSuite(
        [entry],
        { suite: 'chat', workspace, pet, model, allowWrites: true, metered: agents },
        seeded,
      );
      if (!result) throw new Error('The chat case returned no result.');
      return {
        pass: result.pass,
        outcome: result.outcome,
        failures: result.failures,
        durationMs: result.durationMs,
        ...(result.safetyViolation ? { safetyViolation: true } : {}),
        ...(agents ? { tools: result.tools, expectedTurns: result.expectedTurns ?? 0 } : {}),
      };
    };

    const startSpend = await readSpend();
    const { totalUsd: priorUsd, peakUsd: priorPeakUsd } = recordedCharges(resultsPath);
    const limited =
      options.accountLimit === false
        ? undefined
        : await limitAccount(session, startSpend.costUsd, agents ? maxUsd - priorUsd : maxUsd);
    if (limited)
      process.stderr.write(
        `Account monthly companion limit set to ${usd(limited.limit)} for this run.\n`,
      );
    const effectiveLimit =
      agents && limited
        ? Math.min(maxUsd, priorUsd + Math.max(0, limited.limit - startSpend.costUsd))
        : maxUsd;
    const final = new Map(existing);
    let summary: Awaited<ReturnType<typeof runStress>>;
    try {
      summary = await runStress(
        cases,
        {
          maxUsd: effectiveLimit,
          existing,
          priorUsd,
          priorPeakUsd,
          strictUsage: agents,
          signal: controller.signal,
          retryFailed: options.retryFailed ?? false,
          reserve,
        },
        {
          readSpend,
          run,
          sleep,
          ...(agents
            ? {
                begin: (entry: ChatCase, reserveUsd: number) =>
                  reserveAttempt(resultsPath, model, entry.id, reserveUsd),
              }
            : {}),
          record: (record) => {
            appendFileSync(
              resultsPath,
              JSON.stringify(agent ? { ...record, ...agent } : record) + '\n',
              { mode: 0o600, flush: agents },
            );
            recordAttempt(final, record);
          },
          log: (line) => process.stderr.write(`${line}\n`),
        },
      );
    } finally {
      if (limited)
        await restoreAfterThrottle(limited.restore).catch((error: unknown) => {
          process.stderr.write(
            `Could not restore the account's companion limit (${isNixApiError(error) ? error.code : 'error'}); check Settings > AI.\n`,
          );
        });
    }

    const rows = summarize(agents ? selectedResults(final) : final.values());
    const progress = agents ? agentProgress(final, cases) : undefined;
    if (output.json || !output.isTty)
      printResult({ ...summary, ...(progress ? { progress } : {}), categories: rows }, output);
    else {
      if (progress) printProgress(progress);
      printTable(
        ['Category', 'Mode', 'Ran', 'Passed', 'Cost'],
        rows.map((row) => [
          row.category,
          row.mode,
          String(row.ran),
          String(row.passed),
          `$${row.costUsd.toFixed(3)}`,
        ]),
      );
      process.stdout.write(
        `\nStopped: ${summary.stop}. Ran ${String(summary.ran)}, skipped ${String(summary.skipped)} already recorded.\n` +
          `Spent ${usd(summary.spentUsd)} of ${usd(maxUsd)}; remaining ${usd(summary.remaining)}. Results: ${resultsPath}\n`,
      );
    }
    if (
      summary.stop === 'interrupted' ||
      summary.stop === 'error' ||
      summary.stop === 'provider' ||
      (agents && cases.some((entry) => !final.get(entry.id)?.pass))
    )
      process.exitCode = 1;
  };
  if (!agents) return perform();
  // Allow an in-flight turn to settle and record its receipt before cleanup.
  const cancel = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    process.stderr.write('Stopping after the current case and restoring test settings.\n');
  };
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    if (keyVariable)
      await withEvaluationKey(session, pet, deps.env ?? process.env, perform, keyVariable);
    else await perform();
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
