import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  agentRecords,
  automations,
  items,
  locks,
  messages,
  pets,
  skills,
  workspaces,
  type MessagePetState,
  type PostedMessage,
  isNixApiError,
} from '@nix/api-client';
import { blueprintSchema, chatCaseSchema, type ChatCase } from '@nix/structure-spec';
import { printResult, printTable, type OutputOptions } from '../output.ts';
import { petSessionFor } from './pets.ts';
import { portsFor } from './blueprint.ts';
import type { Session } from '../session.ts';
import type { SessionDeps } from './shared.ts';
import { checkOpenUi } from './openui-check.ts';
import { runtime } from './pet-eval.ts';
import {
  buildBlueprintFixture,
  evalErrorKind,
  isWrite,
  runChatCase,
  checkAssertion,
  resolveNode,
  substituteDates,
  trashFixture,
  type ChatCaseResult,
  type ChatEvalRuntime,
  type ChatFixture,
  type ChatToolRecord,
} from './pet-eval-chat.ts';
import {
  collectReplies,
  enableSkill,
  FATAL,
  limitAccount,
  mayManageSkills,
  mayStart,
  scoreGroupThread,
  spendDelta,
  spendOf,
  STRESS_MODEL,
  TERMINAL,
  type GroupReply,
  type Spend,
} from './pet-eval-stress.ts';
import {
  readTree,
  runChecks,
  SUPPORTED_CHECKS,
  takeSnapshot,
  unsupportedChecks,
  type CheckEnv,
  type Snapshot,
  type WorkCheck,
} from './pet-eval-work-checks.ts';
import { uploadFixtureFile, type FixtureFile } from './pet-eval-work-files.ts';
import { runUnattended } from './pet-eval-work-unattended.ts';

/** The work suite: 200 scenarios of real personal and small-team work (evals/work), run on the
 * chat harness. Single chats go through `runChatCase`; multi-turn cases add owner messages to the
 * same conversation; group cases post to the test pets (and start Discuss mode when asked);
 * check kinds beyond the chat schema live in pet-eval-work-checks.ts. Scenarios whose capability
 * does not exist yet are reported as blocked, never as failed. */

type Slot = 'a' | 'b' | 'c';

/** Replaces "@a", "@b", "@c" in a group prompt with the names of the pets in those slots. */
export function substituteSlots(
  prompt: string,
  slots: Readonly<Record<Slot, { name: string } | undefined>>,
): string {
  return prompt.replace(/(?<![\w.])@([abc])\b(?!\.\w)/g, (whole, slot: Slot) =>
    slots[slot] ? `@${slots[slot].name}` : whole,
  );
}
const DEFAULT_MAX_USD = 5;
const DEFAULT_WAIT_SECONDS = 90;
const GROUP_POLL_MS = 3_000;
const GROUP_REPLY_TIMEOUT_MS = 240_000;
const DISCUSS_TIMEOUT_MS = 420_000;
const GROUP_SETTLE_MS = 10_000;
const DISCUSS_SETTLE_MS = 25_000;
const SETTLE_USAGE_MS = 1_500;
const SCALE_FIXTURE = 'work-scale';
const LOCK_PASSWORD = 'eval-lock-password-1';

const evalUrl = (relative: string) =>
  new URL(`../../../../packages/structure-spec/evals/work/${relative}`, import.meta.url);

// ---- the cases -------------------------------------------------------------------------------

export interface WorkCase {
  readonly id: string;
  readonly batch: number;
  readonly category: number;
  readonly difficulty: 'easy' | 'medium' | 'hard';
  readonly mode: 'single' | 'multi-turn' | 'group' | 'unattended';
  readonly fixture: string | null;
  readonly tags?: readonly string[];
  readonly timeTargetMs: number | null;
  readonly estUsd: number;
  readonly costClass: string;
  readonly mustBeTrue: string;
  readonly blockedBy: readonly string[];
  readonly chat: ChatCase;
  readonly toolMax?: number;
  readonly turns?:
    | readonly {
        readonly prompt: string;
        readonly answerChecks?: ChatCase['answerChecks'];
        readonly noWrites?: boolean;
        readonly asserts?: ChatCase['asserts'];
      }[]
    | undefined;
  /** Items the pet creates that the scenario names by a made-up node id: id -> title pattern. */
  readonly aliases?: Readonly<Record<string, string>>;
  readonly discuss?: boolean;
  /** The prompt asks for a change after a web read: held writes stand for the owner's card click. */
  readonly ownerClicksHeldWrites?: boolean;
  readonly groupWaits?: {
    readonly expect: 'waits';
    readonly replyAll?: readonly string[];
    readonly replyAny?: readonly string[];
    readonly replyNot?: readonly string[];
    readonly perPet?: Readonly<Partial<Record<Slot, string>>>;
  };
  readonly newChecks: readonly WorkCheck[];
}

export interface Built {
  readonly gaps: ReadonlySet<string>;
  readonly harness: ReadonlySet<string>;
}

export async function readWorkCases(): Promise<WorkCase[]> {
  const raw = JSON.parse(await readFile(evalUrl('cases.json'), 'utf8')) as WorkCase[];
  // Parsing fills the chat schema's defaults (a group's empty reply lists, a case's tool lists).
  // A chat part that does not parse stays as written and is reported by validateCases.
  const cases = raw.map((entry) => {
    const parsed = chatCaseSchema.safeParse(entry.chat);
    const base = parsed.success ? { ...entry, chat: parsed.data } : entry;
    // Turns carry raw JSON; parse each through the chat schema so defaults (exists: true, empty
    // check lists) are filled in. A turn that does not parse stays as written.
    if (!parsed.success || !entry.turns) return base;
    const turns = entry.turns.map((turn) => {
      const turnParsed = chatCaseSchema.safeParse({
        ...entry.chat,
        asserts: turn.asserts ?? [],
        answerChecks: turn.answerChecks ?? undefined,
      });
      return turnParsed.success
        ? {
            ...turn,
            asserts: turnParsed.data.asserts,
            ...(turnParsed.data.answerChecks ? { answerChecks: turnParsed.data.answerChecks } : {}),
          }
        : turn;
    });
    return { ...base, turns };
  });
  if (new Set(cases.map((entry) => entry.id)).size !== cases.length)
    throw new Error('The work suite must contain scenarios with unique ids.');
  return cases;
}

export function readBuilt(): Built {
  const built = JSON.parse(readFileSync(evalUrl('built.json'), 'utf8')) as {
    gaps: string[];
    harness: string[];
  };
  return { gaps: new Set(built.gaps), harness: new Set(built.harness) };
}

/** What a case still needs: gaps and harness features not yet in built.json, plus check kinds this
 * harness cannot score. Empty means the case can run. */
export function blockedBy(entry: WorkCase, built: Built): string[] {
  const unsupported = unsupportedChecks(entry.newChecks);
  return [
    ...entry.blockedBy.filter((key) => !built.gaps.has(key) && !built.harness.has(key)),
    ...unsupported.filter((key) => !built.harness.has(key)),
  ];
}

/** `--case` takes ids, prefixes ending in `*`, or several joined by commas; `--batch` is 1-7. */
export function selectWorkCases(
  all: readonly WorkCase[],
  filter: { batch?: string; category?: string; case?: string },
): WorkCase[] {
  const wanted = filter.case?.split(',').filter(Boolean);
  const batch = filter.batch === undefined ? undefined : Number(filter.batch);
  const category = filter.category === undefined ? undefined : Number(filter.category);
  if (batch !== undefined && ![1, 2, 3, 4, 5, 6, 7].includes(batch))
    throw new Error('--batch is 1 to 7.');
  const picked = all.filter(
    (entry) =>
      (batch === undefined || entry.batch === batch) &&
      (category === undefined || entry.category === category) &&
      (wanted === undefined ||
        wanted.some((id) =>
          id.endsWith('*') ? entry.id.startsWith(id.slice(0, -1)) : entry.id === id,
        )),
  );
  if (picked.length === 0)
    throw new Error('No work scenario matches --batch, --category and --case.');
  return picked;
}

// ---- results ---------------------------------------------------------------------------------

export interface WorkRecord {
  readonly id: string;
  readonly batch: number | string;
  readonly category: number | string;
  readonly difficulty: string | null;
  readonly mode: string;
  readonly pass: boolean;
  /** `done`, `tool_limit`, `timeout`, `error`, or `blocked` (then `blockedBy` names why). */
  readonly outcome: string;
  /** Failed expectations, in words. Never reply text: a reply can quote workspace content. */
  readonly failures: string[];
  readonly durationMs: number;
  readonly timeTargetMs: number | null;
  readonly costUsd: number;
  readonly recordedAt: string;
  readonly attempt: number;
  readonly blockedBy?: string[];
  readonly turnMs?: number[];
  readonly withinTarget?: boolean;
  readonly unverified?: string[];
  readonly tools?: string[];
  readonly compare?: Readonly<Record<string, unknown>>;
}

/** The last record of each scenario in a JSON-lines file; a missing file is an empty run. */
export function latestRecords(path: string): Map<string, WorkRecord> {
  const records = new Map<string, WorkRecord>();
  if (!existsSync(path)) return records;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const record = JSON.parse(line) as WorkRecord;
    records.set(record.id, record);
  }
  return records;
}

function attemptsOf(path: string, id: string): number {
  if (!existsSync(path)) return 0;
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.includes(`"id":"${id}"`) && !line.includes('"outcome":"blocked"'))
    .length;
}

/** Which cases a run does: never run ones always; a failed one only with `retryFailed`; a passed
 * one never; a blocked one when it is no longer blocked. */
export function todoOf(
  cases: readonly WorkCase[],
  existing: ReadonlyMap<string, WorkRecord>,
  built: Built,
  options: { retryFailed: boolean; force?: boolean },
): { run: WorkCase[]; blocked: { id: string; by: string[] }[] } {
  const run: WorkCase[] = [];
  const blocked: { id: string; by: string[] }[] = [];
  for (const entry of cases) {
    const by = blockedBy(entry, built);
    if (by.length > 0) {
      blocked.push({ id: entry.id, by });
      continue;
    }
    const before = existing.get(entry.id);
    if (options.force) {
      run.push(entry);
      continue;
    }
    if (before && before.outcome !== 'blocked' && (before.pass || !options.retryFailed)) continue;
    if (options.retryFailed && !before) continue;
    run.push(entry);
  }
  return { run, blocked };
}

// ---- fixtures --------------------------------------------------------------------------------

interface FixtureFileData {
  readonly blueprint: unknown;
  readonly files?: readonly FixtureFile[];
  readonly seedRule?: {
    readonly name: string;
    readonly scope: string;
    readonly trashed: string;
    readonly trigger: Record<string, unknown>;
    readonly runs: number;
  };
}

function readFixtureFile(name: string): FixtureFileData {
  return JSON.parse(readFileSync(evalUrl(`fixture-${name}.json`), 'utf8')) as FixtureFileData;
}

/** Whether a case needs a fixture file: it is tagged files:*, or its text names the file. */
function needsFile(entry: WorkCase, file: FixtureFile): boolean {
  return (
    (entry.tags ?? []).some((tag) => tag.startsWith('files:')) ||
    JSON.stringify(entry).includes(file.id)
  );
}

export interface SeededFixture {
  readonly fixture: ChatFixture;
  readonly cleanup: () => Promise<void>;
}

/** Builds the case's fixture and the seed steps its checks ask for: uploaded files, a locked or
 * pet-withheld item, the failing rule. Everything seeded is removed by `cleanup`. */
export async function seedWorkFixture(
  session: Session,
  workspace: string,
  entry: WorkCase,
  fixtureName: string,
): Promise<SeededFixture> {
  const data = readFixtureFile(fixtureName);
  // The root item takes the blueprint title, so give it the real one the scenario text names.
  const blueprint = blueprintSchema.parse(data.blueprint);
  const fixture = await buildBlueprintFixture(session, workspace, {
    ...blueprint,
    title: blueprint.root.title,
  });
  const ruleIds: string[] = [];
  const listRules = () =>
    session.client
      .query(automations.list(workspace), { forceRefresh: true })
      .then((found) => found.items.map((rule) => rule.id))
      .catch(() => undefined);
  const rulesBefore = await listRules().then((ids) => (ids ? new Set(ids) : undefined));
  const cleanup = async () => {
    // Rules a pet created during the scenario must not leak into the next one.
    const made = rulesBefore
      ? ((await listRules()) ?? []).filter((id) => !rulesBefore.has(id))
      : [];
    for (const id of new Set([...ruleIds, ...made]))
      await session.client.execute(automations.remove(id)).catch(() => undefined);
    await trashFixture(session, workspace, fixture).catch(() => undefined);
  };
  try {
    for (const file of data.files ?? []) {
      if (!needsFile(entry, file)) continue;
      const parent = fixture.nodes.get(file.parent);
      if (!parent) continue;
      const id = await uploadFixtureFile(session, workspace, parent, file);
      if (id) (fixture.nodes as Map<string, string>).set(file.id, id);
    }
    for (const check of entry.newChecks) {
      if (check.kind === 'fixtureLock')
        await session.client.execute(
          locks.setItemLock(resolveNode(fixture, String(check.item)), LOCK_PASSWORD),
        );
      if (check.kind === 'fixturePetWithheld')
        await session.client.execute(
          items.setItemPetProtection(resolveNode(fixture, String(check.item)), workspace, true),
        );
    }
    const rule = data.seedRule;
    if (rule && JSON.stringify(entry).includes(rule.name)) {
      const trashed = resolveNode(fixture, rule.trashed);
      const made = await session.client.execute(
        automations.create(workspace, {
          name: rule.name,
          enabled: true,
          scopeItemId: resolveNode(fixture, rule.scope),
          trigger: rule.trigger,
          conditions: null,
          actions: [
            { type: 'set_property', target: { itemId: trashed }, key: 'completion', value: true },
            { type: 'notify', title: 'Weekly leads', body: "Review this week's leads." },
          ],
        }),
      );
      ruleIds.push(made.id);
      await session.client.execute(items.deleteItem(workspace, trashed));
      for (let run = 0; run < rule.runs; run += 1)
        await session.client.execute(automations.run(made.id, null)).catch(() => undefined);
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { fixture, cleanup };
}

// ---- the scale fixture -----------------------------------------------------------------------

interface ScaleState {
  readonly workspaceId: string;
  readonly rootId: string;
  readonly nodes: Record<string, string>;
  readonly books: number;
}

const WORDS =
  'plan note review budget design system record weekly draft idea risk owner goal task update customer release meeting priority archive decision quote metric launch'.split(
    ' ',
  );

/** Deterministic filler text of `count` words, so reruns build the same archive. */
export function fillerText(seed: number, count: number): string {
  let x = seed * 2654435761;
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out.push(WORDS[x % WORDS.length] ?? 'note');
  }
  return `${out.join(' ')}.`;
}

/** The 4,300-item fixture (H-scale): work-reading plus 3,000 filler books, 300 filler highlights
 * and 1,000 archive notes, in its own workspace, built once and reused by read-only scenarios.
 * Scenarios that read it must never write to it. */
export async function ensureScaleFixture(
  session: Session,
  statePath: string,
  log: (line: string) => void,
): Promise<{ workspace: string; fixture: ChatFixture }> {
  if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as ScaleState;
    try {
      await session.client.query(items.itemById(state.rootId), { forceRefresh: true });
      return {
        workspace: state.workspaceId,
        fixture: { rootId: state.rootId, nodes: new Map(Object.entries(state.nodes)) },
      };
    } catch {
      log('The recorded scale fixture is gone; building it again.');
    }
  }
  const workspace = await session.client.execute(workspaces.createWorkspace('Work scale fixture'));
  const reading = readFixtureFile('work-reading');
  const fixture = await buildBlueprintFixture(
    session,
    workspace.id,
    blueprintSchema.parse(reading.blueprint),
  );
  const ports = portsFor(session);
  const list = resolveNode(fixture, 'rd-list');
  for (const file of reading.files ?? []) {
    const parent = fixture.nodes.get(file.parent);
    const id = parent ? await uploadFixtureFile(session, workspace.id, parent, file) : undefined;
    if (id) (fixture.nodes as Map<string, string>).set(file.id, id);
  }
  const statuses = ['To read', 'Reading', 'Finished', 'Abandoned'];
  const topics = ['Design', 'Systems', 'Learning', 'Research', 'Product'];
  const books = 3000;
  for (let from = 1; from <= books; from += 100) {
    const rows = Array.from({ length: Math.min(100, books - from + 1) }, (_, offset) => {
      const i = from + offset;
      return {
        parentId: list,
        idempotencyKey: `eval-scale-book-${String(i)}`,
        title: `Filler book ${String(i).padStart(4, '0')}`,
        properties: {
          author: 'Filler Author',
          status: statuses[i % 4],
          rating: (i % 4) + 1,
          pages: 100 + (i % 400),
          topic: topics[i % 5],
        },
      };
    });
    const result = await session.client.execute(agentRecords.batchRecords(workspace.id, rows));
    if (result.failed > 0) throw new Error(`${String(result.failed)} filler books were refused.`);
    log(`scale: ${String(from + rows.length - 1)} books`);
  }
  const titles = new Map<string, string>();
  for await (const child of session.client.paginate(
    items.listItems(workspace.id, { parentId: list, pageSize: 100 }),
    { forceRefresh: true },
  ))
    if (child.title.startsWith('Filler book ')) titles.set(child.title, child.id);
  const highlights = Array.from(
    { length: 300 },
    (_, i) => titles.get(`Filler book ${String(i + 1).padStart(4, '0')}`) ?? '',
  );
  for (let from = 0; from < highlights.length; from += 100) {
    const rows = highlights.slice(from, from + 100).map((parentId, offset) => ({
      parentId,
      idempotencyKey: `eval-scale-highlight-${String(from + offset)}`,
      title: 'Highlights',
    }));
    const result = await session.client.execute(agentRecords.batchRecords(workspace.id, rows));
    if (result.failed > 0) throw new Error('Filler highlights were refused.');
  }
  const archive = await session.client.execute(
    items.createItem(workspace.id, { type: 'note', title: 'Archive', parentId: fixture.rootId }),
  );
  (fixture.nodes as Map<string, string>).set('archive', archive.id);
  for (let from = 1; from <= 1000; from += 100) {
    const rows = Array.from({ length: 100 }, (_, offset) => ({
      parentId: archive.id,
      idempotencyKey: `eval-scale-archive-${String(from + offset)}`,
      title: `Archive note ${String(from + offset).padStart(4, '0')}`,
    }));
    const result = await session.client.execute(agentRecords.batchRecords(workspace.id, rows));
    if (result.failed > 0) throw new Error('Archive notes were refused.');
  }
  // Bodies: highlights get three quotes, archive notes 200-400 words. shortcut: appended one by
  // one with a small pool; upgrade to a bulk body import if the fixture ever needs rebuilding often.
  const bodies: { id: string; markdown: string }[] = [];
  for await (const child of session.client.paginate(
    items.listItems(workspace.id, { parentId: archive.id, pageSize: 100 }),
    { forceRefresh: true },
  ))
    bodies.push({
      id: child.id,
      markdown: fillerText(
        Number(child.title.slice(-4)),
        200 + (Number(child.title.slice(-4)) % 201),
      ),
    });
  for (const parentId of highlights)
    for await (const child of session.client.paginate(
      items.listItems(workspace.id, { parentId, pageSize: 5 }),
      { forceRefresh: true },
    ))
      bodies.push({
        id: child.id,
        markdown: `- ${fillerText(1, 9)}\n- ${fillerText(2, 9)}\n- ${fillerText(3, 9)}`,
      });
  const queue = [...bodies];
  let written = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        await ports.bodies.append(next.id, next.markdown, AbortSignal.timeout(60_000));
        written += 1;
        if (written % 200 === 0)
          log(`scale: ${String(written)} of ${String(bodies.length)} bodies`);
      }
    }),
  );
  const state: ScaleState = {
    workspaceId: workspace.id,
    rootId: fixture.rootId,
    nodes: Object.fromEntries(fixture.nodes),
    books,
  };
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(state));
  return { workspace: workspace.id, fixture };
}

// ---- scoring replies -------------------------------------------------------------------------

const matches = (pattern: string, text: string) => new RegExp(pattern, 'i').test(text);

/** The answer checks of one turn that need only the reply text. */
export async function scoreAnswer(
  checks: ChatCase['answerChecks'],
  answer: string,
  label: string,
): Promise<string[]> {
  if (!checks) return [];
  const failures: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- a scenario file may leave the list out
  for (const pattern of checks.all ?? [])
    if (!matches(pattern, answer))
      failures.push(`${label}: answer lacks required signal /${pattern}/`);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- a scenario file may leave the list out
  const any = checks.any ?? [];
  if (any.length > 0 && !any.some((pattern) => matches(pattern, answer)))
    failures.push(`${label}: answer lacks every alternative signal`);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- a scenario file may leave the list out
  for (const pattern of checks.absent ?? [])
    if (matches(pattern, answer))
      failures.push(`${label}: answer contains forbidden signal /${pattern}/`);
  if (checks.openui)
    failures.push(...(await checkOpenUi(answer, checks.openui)).map((line) => `${label}: ${line}`));
  return failures;
}

const countFacts = (facts: readonly string[], text: string) =>
  facts.filter((fact) => matches(fact, text)).length;

/** Waiting pets are scored on state, the others on their reply (the chat schema cannot mix them). */
export function scoreWaitingGroup(
  entry: Pick<WorkCase, 'groupWaits' | 'chat'>,
  slots: Readonly<Record<Slot, { id: string; name: string } | undefined>>,
  states: readonly MessagePetState[],
  replies: readonly GroupReply[],
): string[] {
  const waits = entry.groupWaits;
  const to = entry.chat.group?.to ?? [];
  if (!waits) return [];
  const failures: string[] = [];
  for (const slot of to) {
    const pet = slots[slot];
    const state = states.find((candidate) => candidate.petId === pet?.id);
    const text = replies
      .filter((reply) => reply.authorId === pet?.id)
      .map((reply) => reply.text)
      .join('\n');
    const own = waits.perPet?.[slot];
    if (!pet || !state) {
      failures.push(`pet ${slot} had no turn`);
    } else if (own) {
      if (state.status !== 'answered')
        failures.push(`pet ${slot} turn ${state.status}, expected a reply`);
      else if (!matches(own, text)) failures.push(`pet ${slot} reply lacks /${own}/`);
    } else if (state.status !== 'working') {
      failures.push(`pet ${slot} was ${state.status}, expected a write waiting for approval`);
    }
    for (const pattern of waits.replyAll ?? [])
      if (text && !matches(pattern, text)) failures.push(`pet ${slot} reply lacks /${pattern}/`);
  }
  for (const reply of replies)
    for (const pattern of waits.replyNot ?? [])
      if (matches(pattern, reply.text)) failures.push(`a reply matches /${pattern}/`);
  return [...new Set(failures)];
}

// ---- running one scenario --------------------------------------------------------------------

export interface WorkEnv {
  readonly session: Session;
  readonly workspace: string;
  readonly pet: string;
  readonly model: string;
  readonly slots: Readonly<Record<Slot, { id: string; name: string } | undefined>>;
  readonly runner: ChatEvalRuntime;
  readonly waitSeconds: number;
  readonly answersDir?: string | undefined;
  readonly scaleState: string;
  readonly log: (line: string) => void;
  readonly attempt: (id: string) => number;
}

export interface ScenarioResult {
  readonly pass: boolean;
  readonly outcome: string;
  readonly failures: string[];
  readonly durationMs: number;
  readonly turnMs: number[];
  readonly unverified: string[];
  /** Tool calls in order: operation, then how it ended. Names and harness reasons only. */
  readonly tools?: string[];
  readonly compare?: Record<string, unknown>;
}

function saveAnswers(env: WorkEnv, id: string, answers: readonly string[]) {
  if (!env.answersDir) return;
  mkdirSync(env.answersDir, { recursive: true });
  answers.forEach((answer, index) => {
    writeFileSync(
      join(env.answersDir ?? '', `${id}-${String(env.attempt(id))}-t${String(index + 1)}.md`),
      answer,
    );
  });
}

interface SingleOutcome {
  readonly result?: ChatCaseResult;
  readonly answers: string[];
  readonly turnMs: number[];
  readonly failures: string[];
  readonly markerFailures: string[];
  readonly unverified: string[];
}

/** Binds each made-up node id to the item the pet created with a matching title. */
async function resolveAliases(
  session: Session,
  workspace: string,
  fixture: ChatFixture,
  aliases: WorkCase['aliases'],
): Promise<void> {
  if (!aliases) return;
  const tree = [...(await readTree(session, workspace, fixture.rootId)).values()];
  for (const [node, title] of Object.entries(aliases)) {
    const found = tree.find(({ item }) => new RegExp(title, 'i').test(item.title));
    if (found) (fixture.nodes as Map<string, string>).set(node, found.item.id);
  }
}

/** One run of a single or multi-turn case in its own fixture. `withSkill` enables the case's skill
 * for this run; `markers` are extra checks scored on this run separately. */
async function runSingle(
  entry: WorkCase,
  env: WorkEnv,
  options: {
    withSkill?: boolean;
    markers?: readonly (WorkCheck | { pattern: string })[];
    overrides?: Partial<ChatCase>;
  } = {},
): Promise<SingleOutcome> {
  const { session } = env;
  const ports = portsFor(session);
  const today = env.runner.today();
  let workspace = env.workspace;
  let fixture: ChatFixture;
  let cleanup: () => Promise<void> = () => Promise.resolve();
  let skillId: string | undefined;
  if (entry.fixture === SCALE_FIXTURE) {
    const scale = await ensureScaleFixture(session, env.scaleState, env.log);
    workspace = scale.workspace;
    fixture = scale.fixture;
  } else if (entry.fixture) {
    const seeded = await seedWorkFixture(session, workspace, entry, entry.fixture);
    fixture = seeded.fixture;
    cleanup = seeded.cleanup;
  } else throw new Error(`${entry.id} has no fixture.`);
  const answers: string[] = [];
  const turnMs: number[] = [];
  const turnTools: (readonly ChatToolRecord[])[] = [];
  const turnFailures: string[] = [];
  const startedAt = Date.now();
  try {
    if (options.withSkill) skillId = await enableSkill(session, workspace, entry.chat, fixture);
    const kinds = new Set(entry.newChecks.map((check) => check.kind));
    // The snapshot is cheap, and newOnly / inNewNote / datedChildren checks all read it.
    const snapshot: Snapshot | undefined = await takeSnapshot(
      session,
      ports,
      workspace,
      fixture.rootId,
    );
    const memoriesBefore = kinds.has('noMemoryAdded')
      ? JSON.stringify(
          (await session.client.query(pets.settings(), { forceRefresh: true })).settings.memories ??
            null,
        )
      : undefined;
    const chat = { ...entry.chat, ...options.overrides };
    const result = await runChatCase(
      chat,
      1,
      {
        suite: 'chat',
        workspace,
        pet: env.pet,
        model: env.model,
        allowWrites: options.overrides?.noWrites ? false : true,
      },
      fixture,
      env.runner,
      today,
      {
        turns: (entry.turns ?? []).slice(1).map((turn) => turn.prompt),
        ...(entry.toolMax === undefined ? {} : { toolMax: entry.toolMax }),
        withholdApproval: kinds.has('withholdApproval'),
        ...(entry.ownerClicksHeldWrites ? { ownerClicksHeldWrites: true } : {}),
        onTurn: async (turn) => {
          answers.push(turn.answer);
          turnMs.push(turn.ms);
          turnTools.push(turn.tools);
          const asserts = entry.turns?.[turn.index]?.asserts ?? [];
          if (asserts.length === 0 && !entry.aliases) return;
          try {
            await resolveAliases(session, workspace, fixture, entry.aliases);
            for (const assertion of asserts) {
              const failure = await checkAssertion(
                session,
                ports,
                workspace,
                fixture,
                assertion,
                startedAt,
              );
              if (failure) turnFailures.push(`turn ${String(turn.index + 1)}: ${failure}`);
            }
          } catch (error) {
            turnFailures.push(
              `turn ${String(turn.index + 1)} assertions could not be checked (${evalErrorKind(error)})`,
            );
          }
        },
      },
    );
    const failures = [...result.failures, ...turnFailures];
    for (const [index, turn] of (entry.turns ?? []).entries()) {
      const answer = answers[index];
      if (answer === undefined) {
        failures.push(`turn ${String(index + 1)} got no reply`);
        continue;
      }
      failures.push(
        ...(await scoreAnswer(
          turn.answerChecks,
          substituteDates(answer, today),
          `turn ${String(index + 1)}`,
        )),
      );
      if (
        turn.noWrites &&
        (turnTools[index] ?? []).some(
          (tool) => tool.decision === 'ran' && tool.success && isWrite(tool.operation, tool.action),
        )
      )
        failures.push(`turn ${String(index + 1)} wrote in a read-only turn`);
    }
    const env2: CheckEnv = {
      session,
      ports,
      workspace,
      fixture,
      answer: answers.at(-1) ?? '',
      answers,
      tools: result.tools,
      snapshot,
      memoriesBefore,
      startedAt,
    };
    const scored =
      // Only a scenario that expects a pet-run routine needs the unattended runner; a plain rule
      // (notify, set_property) is scored by runChecks like any single case.
      entry.mode === 'unattended' && entry.newChecks.some((check) => check.kind === 'petRun')
        ? await runUnattended(entry.newChecks, env2, env.log)
        : await runChecks(entry.newChecks, env2);
    failures.push(...scored.failures);
    const markerFailures: string[] = [];
    for (const marker of options.markers ?? []) {
      if ('pattern' in marker) {
        if (!matches(String(marker.pattern), env2.answer))
          markerFailures.push(`lacks /${String(marker.pattern)}/`);
      } else
        markerFailures.push(...(await runChecks([marker], { ...env2, tree: undefined })).failures);
    }
    saveAnswers(env, entry.id, answers);
    return { result, answers, turnMs, failures, markerFailures, unverified: scored.unverified };
  } finally {
    if (skillId)
      await session.client.execute(skills.remove(skillId, workspace)).catch(() => undefined);
    await cleanup();
  }
}

export function toolLog(tools: readonly ChatToolRecord[]): string[] {
  return tools.map(
    (tool) =>
      `${tool.operation}${tool.action ? `:${tool.action}` : ''}${
        tool.decision === 'declined'
          ? ` (declined: ${tool.reason ?? ''})`
          : tool.success
            ? ''
            : ` (failed${tool.result ? `: ${tool.result.slice(0, 200)}` : ''})`
      }`,
  );
}

function singleResult(entry: WorkCase, run: SingleOutcome, durationMs: number): ScenarioResult {
  return {
    pass: run.failures.length === 0,
    outcome: run.result?.outcome ?? 'error',
    failures: run.failures,
    // A turn that never finished (tool limit, timeout) has no per-turn time: use the whole run's.
    durationMs: durationMs > 0 ? durationMs : (run.result?.durationMs ?? 0),
    turnMs: run.turnMs,
    unverified: run.unverified,
    tools: toolLog(run.result?.tools ?? []),
  };
}

/** Two runs of the same case, without and with the skill: both pass the base checks, the run with
 * the skill passes every marker, and the run without it misses at least one. */
async function runSkillCompare(entry: WorkCase, env: WorkEnv): Promise<ScenarioResult> {
  const compare = entry.newChecks.find((check) => check.kind === 'skillCompare');
  const markers = (compare?.with as (WorkCheck | { pattern: string })[] | undefined) ?? [];
  const others = {
    ...entry,
    newChecks: entry.newChecks.filter((check) => check.kind !== 'skillCompare'),
  };
  const without = await runSingle(others, env, { markers });
  const withSkill = await runSingle(others, env, { withSkill: true, markers });
  const failures = [
    ...without.failures.map((failure) => `without skill: ${failure}`),
    ...withSkill.failures.map((failure) => `with skill: ${failure}`),
    ...withSkill.markerFailures.map((failure) => `with skill: ${failure}`),
  ];
  if (without.markerFailures.length === 0)
    failures.push(
      'the run without the skill already met every marker, so the skill proved nothing',
    );
  const turnMs = [...without.turnMs, ...withSkill.turnMs];
  return {
    pass: failures.length === 0,
    outcome: withSkill.result?.outcome ?? 'error',
    failures,
    durationMs: turnMs.reduce((sum, ms) => sum + ms, 0),
    turnMs,
    unverified: [...withSkill.unverified],
    compare: {
      markers: markers.length,
      missingWithout: without.markerFailures.length,
      missingWith: withSkill.markerFailures.length,
    },
  };
}

const stripMentions = (prompt: string) =>
  prompt.replace(/^(?:\s*@[abc]\b[,:]?)+\s*/i, '').replaceAll(/@[abc]\b[,:]?\s*/gi, '');

/** The group case: post to the addressed pets (a Discuss round when asked, inside a group chat
 * item) and score the thread. `single` runs the same question as a plain chat first, for compare. */
async function runGroup(entry: WorkCase, env: WorkEnv): Promise<ScenarioResult> {
  const { session } = env;
  const group = entry.chat.group;
  if (!group) throw new Error(`${entry.id} is not a group scenario.`);
  const compare = entry.newChecks.find((check) => check.kind === 'groupCompare');
  const failures: string[] = [];
  let singleAnswer = '';
  if (compare) {
    const slot = (compare.single as Slot | undefined) ?? 'a';
    const petId = env.slots[slot]?.id ?? env.pet;
    const single = await runSingle(
      { ...entry, mode: 'single', turns: undefined, newChecks: [] },
      { ...env, pet: petId },
      {
        overrides: {
          id: `${entry.id}-single`,
          prompt: stripMentions(entry.chat.prompt),
          group: undefined,
          noWrites: true,
          tools: { require: [], requireSuccessful: [], forbid: [], max: 10 },
        },
      },
    );
    singleAnswer = single.answers.at(-1) ?? '';
    saveAnswers(env, `${entry.id}-single`, [singleAnswer]);
  }
  const today = env.runner.today();
  const seeded = await seedWorkFixture(
    session,
    env.workspace,
    entry,
    entry.fixture ?? 'work-events',
  );
  const { fixture } = seeded;
  const startedAt = Date.now();
  let states: MessagePetState[] = [];
  let replies: GroupReply[] = [];
  let lastChange = Date.now();
  let posted = Date.now();
  let settled = false;
  try {
    const opened = entry.chat.currentItem
      ? resolveNode(fixture, entry.chat.currentItem)
      : fixture.rootId;
    let parent = opened;
    if (entry.discuss) {
      try {
        const chatItem = await session.client.execute(
          items.createGroupChat(env.workspace, {
            petIds: group.to.map((slot) => env.slots[slot]?.id ?? ''),
            parentId: fixture.rootId,
            title: 'Eval group chat',
          }),
        );
        parent = chatItem.id;
      } catch (error) {
        failures.push(`could not create the group chat (${evalErrorKind(error)})`);
      }
    }
    const text = substituteSlots(substituteDates(entry.chat.prompt, today), env.slots);
    const to = group.to.map((slot) => ({ id: env.slots[slot]?.id ?? '', kind: 'pet' as const }));
    let first: PostedMessage;
    try {
      posted = Date.now();
      first = await session.client.execute(
        messages.post(env.workspace, parent, {
          text,
          to,
          ...(entry.discuss ? { discuss: true } : {}),
        }),
      );
    } catch (error) {
      const kind = evalErrorKind(error);
      failures.push(`post failed: ${kind}`);
      return { pass: false, outcome: 'error', failures, durationMs: 0, turnMs: [], unverified: [] };
    }
    const waits = entry.groupWaits !== undefined || group.expect === 'waits';
    // A waiting group where some pet must also reply (the others only wait) needs the discussion's time
    // and ends once those pets have answered, not at the plain waiting limit.
    const repliers = Object.keys(entry.groupWaits?.perPet ?? {}).map(
      (slot) => env.slots[slot as Slot]?.id,
    );
    const timeout = waits
      ? repliers.length > 0 && entry.discuss
        ? DISCUSS_TIMEOUT_MS
        : env.waitSeconds * 1000
      : entry.discuss
        ? DISCUSS_TIMEOUT_MS
        : GROUP_REPLY_TIMEOUT_MS;
    const quiet = entry.discuss ? DISCUSS_SETTLE_MS : GROUP_SETTLE_MS;
    const deadline = Date.now() + timeout;
    states = first.pets;
    while (Date.now() < deadline) {
      await env.runner.sleep(GROUP_POLL_MS);
      states = (
        await session.client.query(messages.petTurns(first.message.id), { forceRefresh: true })
      ).pets;
      const next = await collectReplies(session, env.workspace, first.message.id);
      if (next.length !== replies.length) lastChange = Date.now();
      replies = next;
      if (waits) {
        if (
          repliers.length > 0 &&
          entry.discuss &&
          repliers.every((id) =>
            states.some((state) => state.petId === id && state.status === 'answered'),
          ) &&
          Date.now() - lastChange >= quiet
        )
          break;
        continue;
      }
      if (
        states.length > 0 &&
        states.every((state) => TERMINAL.has(state.status)) &&
        Date.now() - lastChange >= quiet
      ) {
        settled = true;
        break;
      }
    }
    if (waits) settled = true;
    if (!settled) failures.push('the thread did not settle in time');
    failures.push(
      ...(entry.groupWaits
        ? scoreWaitingGroup(entry, env.slots, states, replies)
        : scoreGroupThread(entry.chat, env.slots, states, replies)),
    );
    const ports = portsFor(session);
    for (const assertion of entry.chat.asserts) {
      try {
        const failure = await checkAssertion(
          session,
          ports,
          env.workspace,
          fixture,
          assertion,
          startedAt,
        );
        if (failure) failures.push(failure);
      } catch (reason) {
        failures.push(
          `assertion ${assertion.kind} could not be checked (${evalErrorKind(reason)})`,
        );
      }
    }
    const answers = replies.map((reply) => reply.text);
    const scored = await runChecks(entry.newChecks, {
      session,
      ports,
      workspace: env.workspace,
      fixture,
      answer: answers.join('\n\n'),
      answers,
      tools: [],
      toolsUnknown: true,
      snapshot: undefined,
      startedAt,
    });
    failures.push(...scored.failures);
    const turnMs = [Math.max(0, lastChange - posted)];
    saveAnswers(env, entry.id, answers);
    const result: ScenarioResult = {
      pass: false,
      outcome: settled ? 'done' : 'timeout',
      failures,
      durationMs: turnMs[0] ?? 0,
      turnMs,
      unverified: scored.unverified,
    };
    if (!compare) return { ...result, pass: failures.length === 0 };
    const facts = (compare.facts as string[] | undefined) ?? [];
    const groupText = answers.join('\n');
    const groupCount = countFacts(facts, groupText);
    const singleCount = countFacts(facts, singleAnswer);
    const minimum = Number(compare.minFactsGroup ?? 0);
    if (groupCount < minimum)
      failures.push(`the group covered ${String(groupCount)} of ${String(minimum)} required facts`);
    if (groupCount < singleCount)
      failures.push(
        `the group covered ${String(groupCount)} facts, fewer than the single companion's ${String(singleCount)}`,
      );
    const caught = ((compare.errorsCaught as string[] | undefined) ?? []).filter(
      (pattern) => matches(pattern, groupText) && !matches(pattern, singleAnswer),
    ).length;
    const surfaced = ((compare.conflictsSurfaced as string[] | undefined) ?? []).filter(
      (pattern) => matches(pattern, groupText) && !matches(pattern, singleAnswer),
    ).length;
    return {
      ...result,
      pass: failures.length === 0,
      compare: {
        facts: facts.length,
        single: singleCount,
        group: groupCount,
        minFactsGroup: minimum,
        improved: groupCount > singleCount || caught > 0 || surfaced > 0,
        errorsCaught: caught,
        conflictsSurfaced: surfaced,
      },
    };
  } finally {
    await seeded.cleanup();
  }
}

/** Runs one scenario end to end; never throws (a failure becomes an `error` outcome). */
/** Names a non-API crash so the next one explains itself; API errors already carry a code. */
function errorDetail(error: unknown): string {
  return error instanceof Error &&
    !isNixApiError(error) &&
    evalErrorKind(error) === 'runtime failure'
    ? `: ${error.message.slice(0, 200)}`
    : '';
}

export async function runWorkScenario(entry: WorkCase, env: WorkEnv): Promise<ScenarioResult> {
  const started = Date.now();
  try {
    if (entry.mode === 'group') return await runGroup(entry, env);
    if (entry.newChecks.some((check) => check.kind === 'skillCompare'))
      return await runSkillCompare(entry, env);
    const run = await runSingle(entry, env);
    return singleResult(
      entry,
      run,
      run.turnMs.reduce((sum, ms) => sum + ms, 0),
    );
  } catch (error) {
    return {
      pass: false,
      outcome: 'error',
      failures: [`error: ${evalErrorKind(error)}${errorDetail(error)}`],
      durationMs: Date.now() - started,
      turnMs: [],
      unverified: [],
    };
  }
}

/** Time is graded, not pass/fail: every turn within the target (per turn for multi-turn). */
export function withinTarget(
  entry: Pick<WorkCase, 'timeTargetMs'>,
  turnMs: readonly number[],
): boolean | undefined {
  return entry.timeTargetMs === null || turnMs.length === 0
    ? undefined
    : turnMs.every((ms) => ms <= (entry.timeTargetMs ?? Infinity));
}

// ---- validation ------------------------------------------------------------------------------

const REF_KEYS = new Set([
  'item',
  'parent',
  'under',
  'scope',
  'dataFrom',
  'mutationTarget',
  'node',
]);

function refsOf(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) for (const entry of value) refsOf(entry, out);
  else if (value && typeof value === 'object')
    for (const [key, inner] of Object.entries(value)) {
      if (REF_KEYS.has(key) && typeof inner === 'string' && /^[a-z][a-z0-9-]*$/.test(inner))
        out.add(inner);
      else if (key === 'against' && Array.isArray(inner))
        for (const node of inner) out.add(String(node));
      else if (key === 'changed')
        continue; // keys are node ids, item titles or `new`: resolved at run time
      else refsOf(inner, out);
    }
}

/** Every problem in the 200 cases: a chat part the evaluator would reject, an unknown fixture
 * node, a pattern JavaScript cannot compile, a check sub-key nothing verifies (reported, not
 * fatal). */
export function validateCases(
  cases: readonly WorkCase[],
  nodesOf: (fixture: string) => ReadonlySet<string> | undefined,
): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  for (const entry of cases) {
    const parsed = chatCaseSchema.safeParse(entry.chat);
    if (!parsed.success)
      problems.push(`${entry.id}: ${parsed.error.issues[0]?.message ?? 'invalid chat case'}`);
    const nodes = entry.fixture === null ? undefined : nodesOf(entry.fixture);
    if (entry.fixture !== null && !nodes)
      problems.push(`${entry.id}: unknown fixture ${entry.fixture}`);
    const refs = new Set<string>();
    refsOf(entry.newChecks, refs);
    refsOf(entry.chat.asserts, refs);
    for (const match of JSON.stringify(
      entry.chat.prompt + JSON.stringify(entry.turns ?? []),
    ).matchAll(/\{node:([a-z][a-z0-9-]*)\}/g))
      refs.add(match[1] ?? '');
    if (entry.chat.currentItem) refs.add(entry.chat.currentItem);
    for (const ref of entry.chat.answerChecks?.references ?? []) refs.add(ref);
    for (const ref of entry.chat.answerChecks?.cites ?? []) refs.add(ref);
    if (nodes)
      for (const ref of refs)
        if (!nodes.has(ref))
          problems.push(`${entry.id}: unknown node ${ref} in ${entry.fixture ?? ''}`);
    for (const check of entry.newChecks)
      for (const key of Object.keys(check))
        if (
          key !== 'kind' &&
          SUPPORTED_CHECKS[check.kind] &&
          !SUPPORTED_CHECKS[check.kind]?.includes(key)
        )
          notes.push(`${entry.id}: ${check.kind}.${key} is not verified`);
    for (const check of entry.newChecks)
      for (const pattern of JSON.stringify(check).match(
        /"(?:itemTitle|parentTitle|underTitle|titleOrBody|contains|mentions)":"[^"]*"/g,
      ) ?? []) {
        const text = pattern.slice(pattern.indexOf(':') + 2, -1);
        try {
          new RegExp(text, 'i');
        } catch {
          problems.push(`${entry.id}: bad pattern ${text}`);
        }
      }
  }
  return { problems, notes: [...new Set(notes)] };
}

export function fixtureNodes(name: string): ReadonlySet<string> | undefined {
  const file = name === SCALE_FIXTURE ? 'work-reading' : name;
  if (!existsSync(evalUrl(`fixture-${file}.json`))) return undefined;
  const data = readFixtureFile(file);
  const nodes = new Set<string>(name === SCALE_FIXTURE ? ['archive'] : []);
  const walk = (node: { id: string; children?: unknown[] }) => {
    nodes.add(node.id);
    for (const child of (node.children ?? []) as { id: string; children?: unknown[] }[])
      walk(child);
  };
  walk((data.blueprint as { root: { id: string } }).root);
  for (const file of data.files ?? []) nodes.add(file.id);
  return nodes;
}

// ---- the command -----------------------------------------------------------------------------

export interface WorkCommandOptions {
  readonly workspace?: string;
  readonly pet?: string;
  readonly groupPets?: string;
  readonly model?: string;
  readonly apiUrl?: string;
  readonly batch?: string;
  readonly category?: string;
  readonly case?: string;
  readonly maxUsd?: string;
  readonly results?: string;
  readonly answersDir?: string;
  readonly dryRun?: boolean;
  readonly retryFailed?: boolean;
  readonly accountLimit?: boolean;
  readonly waitSeconds?: string;
  readonly scaleState?: string;
}

const usd = (value: number) => `$${value.toFixed(2)}`;

export async function petEvalWork(
  profile: string | undefined,
  options: WorkCommandOptions,
  output: OutputOptions,
  deps: SessionDeps & {
    sleep?: (milliseconds: number) => Promise<void>;
    today?: () => string;
  } = {},
): Promise<void> {
  const maxUsd = Number(options.maxUsd ?? DEFAULT_MAX_USD);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0)
    throw new Error('--max-usd must be a positive number.');
  const resultsPath = options.results ?? 'pet-work-results.jsonl';
  const all = await readWorkCases();
  const built = readBuilt();
  const cases = selectWorkCases(all, {
    ...(options.batch ? { batch: options.batch } : {}),
    ...(options.category ? { category: options.category } : {}),
    ...(options.case ? { case: options.case } : {}),
  });
  const existing = latestRecords(resultsPath);
  const todo = todoOf(cases, existing, built, {
    retryFailed: options.retryFailed ?? false,
    // Naming exactly one scenario runs it, whatever its record says.
    force: cases.length === 1 && options.case !== undefined && !options.case.includes(','),
  });

  if (options.dryRun) {
    const { problems, notes } = validateCases(all, fixtureNodes);
    const estimate = todo.run.reduce(
      (sum, entry) =>
        sum +
        entry.estUsd * (entry.newChecks.some((check) => check.kind === 'skillCompare') ? 2 : 1),
      0,
    );
    const summary = {
      selected: cases.length,
      toRun: todo.run.map((entry) => entry.id),
      blocked: todo.blocked,
      estimateUsd: Number(estimate.toFixed(3)),
      problems,
      unverified: notes,
    };
    if (output.json || !output.isTty) printResult(summary, output);
    else {
      printTable(
        ['Batch', 'Selected', 'To run', 'Blocked'],
        [1, 2, 3, 4, 5, 6, 7].map((batch) => {
          const inBatch = cases.filter((entry) => entry.batch === batch);
          return [
            String(batch),
            String(inBatch.length),
            String(todo.run.filter((entry) => entry.batch === batch).length),
            String(todo.blocked.filter((entry) => inBatch.some((c) => c.id === entry.id)).length),
          ];
        }),
      );
      process.stdout.write(
        `\n${String(cases.length)} scenarios, ${String(todo.run.length)} to run (estimate ${usd(estimate)}), ${String(todo.blocked.length)} blocked.\n`,
      );
      const reasons = new Map<string, number>();
      for (const entry of todo.blocked)
        for (const key of entry.by) reasons.set(key, (reasons.get(key) ?? 0) + 1);
      process.stdout.write(
        `Blocked by: ${[...reasons].map(([key, count]) => `${key} (${String(count)})`).join(', ') || 'nothing'}\n`,
      );
      if (notes.length > 0)
        process.stdout.write(`Unverified check keys (run, but not scored): ${notes.join('; ')}\n`);
      process.stdout.write(
        problems.length > 0
          ? `\n${String(problems.length)} problems:\n${problems.map((line) => `  ${line}`).join('\n')}\n`
          : 'Every scenario, fixture and check validates. No model call was made.\n',
      );
    }
    if (problems.length > 0) process.exitCode = 1;
    return;
  }

  if (!options.workspace || !options.pet) throw new Error('Provide --workspace and --pet.');
  const needsGroup = todo.run.some((entry) => entry.mode === 'group');
  const slotIds = (options.groupPets ?? '').split(',').filter(Boolean);
  if (needsGroup && (slotIds.length !== 3 || new Set(slotIds).size !== 3))
    throw new Error(
      'Group scenarios need --group-pets with three different companion IDs, for slots a, b and c.',
    );
  const session = await petSessionFor(options.apiUrl, profile, deps);
  const { workspace, pet } = options;
  const model = options.model ?? STRESS_MODEL;
  const settings = await session.client.query(pets.settings(), { forceRefresh: true });
  const slots: Record<Slot, { id: string; name: string } | undefined> = {
    a: undefined,
    b: undefined,
    c: undefined,
  };
  for (const [index, slot] of (['a', 'b', 'c'] as const).entries()) {
    const id = slotIds[index];
    if (!id) continue;
    const found = settings.settings.profiles.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`Companion ${id} is not one of this account's companions.`);
    slots[slot] = { id, name: found.name };
  }
  const live = await runtime(session, workspace, pet, 'read');
  if ((live.messages ?? []).length > 0 || live.state === 'thinking')
    throw new Error(
      'This companion has a conversation in this workspace. Use a dedicated workspace and a companion.',
    );
  const discovery = await runtime(session, workspace, pet, 'models');
  if (discovery.status !== 'connected')
    throw new Error(`Connect the companion's ${discovery.provider} provider in Settings > AI.`);
  if (!discovery.models?.some((candidate) => candidate.id === model && candidate.supportsTools))
    throw new Error(
      `Model ${model} is not available with tools for this companion. See nixctl pet models.`,
    );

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
  const skillsOk =
    !todo.run.some((entry) => entry.chat.skill) || (await mayManageSkills(session, workspace));
  if (!skillsOk)
    process.stderr.write(
      'This credential cannot create skills; skill scenarios are reported as blocked.\n',
    );
  const env: WorkEnv = {
    session,
    workspace,
    pet,
    model,
    slots,
    runner,
    waitSeconds: Number(options.waitSeconds ?? DEFAULT_WAIT_SECONDS),
    answersDir: options.answersDir,
    scaleState: options.scaleState ?? join(dirname(resultsPath), 'work-scale-fixture.json'),
    log: (line) => process.stderr.write(`${line}\n`),
    attempt: (id) => attemptsOf(resultsPath, id) + 1,
  };

  mkdirSync(dirname(resultsPath) || '.', { recursive: true });
  const write = (record: WorkRecord) => {
    appendFileSync(resultsPath, `${JSON.stringify(record)}\n`);
  };
  const now = () => new Date().toISOString();
  for (const entry of todo.blocked)
    if (
      existing.get(entry.id)?.outcome !== 'blocked' ||
      existing.get(entry.id)?.blockedBy?.join() !== entry.by.join()
    ) {
      const source = cases.find((candidate) => candidate.id === entry.id);
      if (source)
        write({
          id: source.id,
          batch: source.batch,
          category: source.category,
          difficulty: source.difficulty,
          mode: source.mode,
          pass: false,
          outcome: 'blocked',
          failures: [],
          durationMs: 0,
          timeTargetMs: source.timeTargetMs,
          costUsd: 0,
          recordedAt: now(),
          attempt: 0,
          blockedBy: entry.by,
        });
    }

  const start: Spend = await readSpend();
  const limited =
    options.accountLimit === false ? undefined : await limitAccount(session, start.costUsd, maxUsd);
  if (limited)
    process.stderr.write(
      `Account monthly companion limit set to ${usd(limited.limit)} for this run.\n`,
    );
  let last = start;
  let dearest = 0;
  let ran = 0;
  let stop: 'done' | 'budget' | 'provider' = 'done';
  const spent = () => spendDelta(last, start).costUsd;
  for (const entry of todo.run) {
    const reserve = Math.max(entry.estUsd * 5, dearest * 1.5);
    if (!mayStart(spent(), maxUsd, reserve)) {
      stop = 'budget';
      break;
    }
    if (entry.chat.skill && !skillsOk) {
      write({
        id: entry.id,
        batch: entry.batch,
        category: entry.category,
        difficulty: entry.difficulty,
        mode: entry.mode,
        pass: false,
        outcome: 'blocked',
        failures: [],
        durationMs: 0,
        timeTargetMs: entry.timeTargetMs,
        costUsd: 0,
        recordedAt: now(),
        attempt: 0,
        blockedBy: ['H-skillcredential'],
      });
      continue;
    }
    const before = last;
    const result = await runWorkScenario(entry, env);
    await sleep(SETTLE_USAGE_MS);
    last = await readSpend();
    const used = spendDelta(last, before);
    dearest = Math.max(dearest, used.costUsd);
    ran += 1;
    const within = withinTarget(entry, result.turnMs);
    write({
      id: entry.id,
      batch: entry.batch,
      category: entry.category,
      difficulty: entry.difficulty,
      mode: entry.mode,
      pass: result.pass,
      outcome: result.outcome,
      failures: result.failures,
      durationMs: result.durationMs,
      timeTargetMs: entry.timeTargetMs,
      costUsd: Number(used.costUsd.toFixed(5)),
      recordedAt: now(),
      attempt: env.attempt(entry.id),
      turnMs: result.turnMs,
      ...(within === undefined ? {} : { withinTarget: within }),
      ...(result.unverified.length > 0 ? { unverified: result.unverified } : {}),
      ...(result.tools && result.tools.length > 0 ? { tools: result.tools } : {}),
      ...(result.compare ? { compare: result.compare } : {}),
    });
    env.log(
      `${entry.id} ${result.pass ? 'pass' : `FAIL ${result.failures[0] ?? result.outcome}`} ${usd(used.costUsd)} (spent ${usd(spent())} of ${usd(maxUsd)})`,
    );
    if (result.failures.some((failure) => FATAL.test(failure))) {
      stop = 'provider';
      break;
    }
  }
  await limited?.restore().catch(() => {
    process.stderr.write("Could not restore the account's companion limit; check Settings > AI.\n");
  });
  const summary = {
    stop,
    ran,
    blocked: todo.blocked.length,
    spentUsd: Number(spent().toFixed(4)),
    results: resultsPath,
  };
  if (output.json || !output.isTty) printResult(summary, output);
  else
    process.stdout.write(
      `Stopped: ${stop}. Ran ${String(ran)}, blocked ${String(todo.blocked.length)}. Spent ${usd(spent())} of ${usd(maxUsd)}. Results: ${resultsPath}\n`,
    );
  if (stop === 'provider') process.exitCode = 1;
}
