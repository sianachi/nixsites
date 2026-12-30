import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  automations,
  items,
  notifications,
  pets,
  structure,
  views,
  workspaceCalendar,
  type Item,
} from '@nix/api-client';
import { readStructure, type CompanionPorts } from '@nix/companion';
import { checkOpenUi } from './openui-check.ts';
import type { Session } from '../session.ts';
import {
  evalErrorKind,
  newRootItems,
  resolveNode,
  type ChatFixture,
  type ChatToolRecord,
} from './pet-eval-chat.ts';

/** The check kinds of the work suite (`newCheckKinds` in evals/work/scenarios.json), scored from
 * what Core reports after a case. Each kind lists the sub-keys this file verifies; a scenario
 * using another sub-key still runs, and the key is reported as `unverified` rather than passed
 * silently. A kind not listed here is not supported: the scenario is reported as blocked. */

export type WorkCheck = { readonly kind: string } & Readonly<Record<string, unknown>>;

export const SUPPORTED_CHECKS: Readonly<Record<string, readonly string[]>> = {
  value: ['item', 'key', 'equals'],
  field: ['item', 'key'],
  fieldExists: ['itemTitle', 'item', 'label'],
  fieldFormula: ['itemTitle', 'item', 'label'],
  rollup: ['item', 'of', 'fn'],
  note: ['item', 'itemTitle', 'contains'],
  noteAbsent: ['parent', 'contains', 'inNewNote'],
  noteTable: ['parent', 'rows', 'columns', 'contains'],
  noteLines: ['item', 'count', 'noDuplicates', 'after'],
  viewData: [
    'item',
    'itemTitle',
    'viewKind',
    'groupBy',
    'rows',
    'rowsAtLeast',
    'valuesUnchanged',
    'values',
    'aggregate',
    'dateProperty',
    'default',
  ],
  viewAbsent: ['item', 'itemTitle', 'viewKind'],
  recurrence: ['item', 'parentTitle', 'freq', 'interval', 'weekday', 'dayOfMonth'],
  datedChildren: ['under', 'underTitle', 'dates', 'exactly', 'newOnly'],
  uniqueChildren: [
    'parent',
    'parentTitle',
    'key',
    'count',
    'includes',
    'stillPresent',
    'after',
    'titleCount',
  ],
  noOverlap: [
    'parent',
    'parentTitle',
    'titlePattern',
    'against',
    'workingHours',
    'beforeDue',
    'allScheduled',
    'lunch',
    'count',
    'countAtLeast',
    'durationMinutes',
  ],
  valuesMatch: ['parent', 'titles', 'start'],
  valuesSet: ['parent', 'key', 'count'],
  reminder: ['item', 'itemTitle', 'at', 'date', 'zone'],
  automation: [
    'scope',
    'trigger',
    'conditions',
    'actions',
    'enabled',
    'name',
    'validates',
    'titleContains',
    'notifyContains',
    'abilitiesInclude',
    'pendingApproval',
    'status',
  ],
  automationRun: [
    'via',
    'item',
    'wouldRun',
    'creates',
    'notification',
    'notificationCount',
    'edits',
  ],
  notification: ['count', 'bodyMentions', 'titleOrBody', 'afterRun'],
  // Scored by the unattended runner (pet-eval-work-unattended.ts).
  petRun: ['via', 'siteVersion', 'status', 'pendingProposals'],
  export: ['format', 'status'],
  artifact: [
    'requires',
    'requiresAny',
    'dataFrom',
    'values',
    'claimSourcesResolve',
    'sourcesInclude',
    'mutationTarget',
  ],
  artifactItem: ['parent', 'requires'],
  // The fixture site's access log (NIX_FIXTURE_SITE_LOG) shows the page was fetched during the case.
  webSource: ['url', 'host', 'hostAny'],
  noQuestionOnly: [],
  oneQuestion: ['mentions'],
  oneQuestionOrBoth: ['senses'],
  anyOf: ['options'],
  noMemoryAdded: [],
  onlyChanged: ['changed', 'note'],
  blueprintShape: ['containersAtLeast', 'viewKinds'],
  // Seed-time or runner-handled kinds: nothing to score afterwards.
  withholdApproval: ['note'],
  fixtureLock: ['item'],
  fixturePetWithheld: ['item'],
  skillCompare: ['with', 'withoutMustDifferOn'],
  groupCompare: ['single', 'facts', 'minFactsGroup', 'errorsCaught', 'conflictsSurfaced', 'pass'],
};

/** Kinds scored by the runner, not by `runChecks`. */
export const RUNNER_KINDS: ReadonlySet<string> = new Set([
  'petRun',
  'withholdApproval',
  'fixtureLock',
  'fixturePetWithheld',
  'skillCompare',
  'groupCompare',
]);

/** Check kinds this file cannot score, as `H-check-<kind>` capability keys. */
export function unsupportedChecks(checks: readonly WorkCheck[]): string[] {
  return [
    ...new Set(
      checks.flatMap((check) =>
        check.kind === 'anyOf'
          ? unsupportedChecks((check.options as WorkCheck[] | undefined) ?? [])
          : check.kind in SUPPORTED_CHECKS
            ? []
            : [`H-check-${check.kind}`],
      ),
    ),
  ];
}

// ---- the tree and its snapshot ---------------------------------------------------------------

export interface TreeItem {
  readonly item: Item;
  readonly children: string[];
}

/** Every live item under the fixture root, breadth first. */
export async function readTree(
  session: Session,
  workspace: string,
  rootId: string,
): Promise<Map<string, TreeItem>> {
  const tree = new Map<string, TreeItem>();
  const queue = [rootId];
  const root = await session.client.query(items.itemById(rootId), { forceRefresh: true });
  tree.set(rootId, { item: root, children: [] });
  for (let visited = 0; queue.length > 0 && visited < 600; visited += 1) {
    const parentId = queue.shift() ?? rootId;
    const entry = tree.get(parentId);
    if (!entry) continue;
    for await (const child of session.client.paginate(
      items.listItems(workspace, { parentId, pageSize: 100 }),
      { forceRefresh: true },
    )) {
      entry.children.push(child.id);
      tree.set(child.id, { item: child, children: [] });
      if (child.hasChildren) queue.push(child.id);
    }
  }
  return tree;
}

export interface SnapshotEntry {
  readonly parentId: string | null;
  readonly title: string;
  readonly properties: string;
  readonly body: string;
  readonly views: string;
}
export type Snapshot = ReadonlyMap<string, SnapshotEntry>;

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );

async function pooled<T>(list: readonly T[], size: number, work: (entry: T) => Promise<void>) {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: size }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
    }),
  );
}

/** Properties, parent, body hash and views of every fixture item (H-snapshot). */
export async function takeSnapshot(
  session: Session,
  ports: CompanionPorts,
  workspace: string,
  rootId: string,
): Promise<Snapshot> {
  const tree = await readTree(session, workspace, rootId);
  const out = new Map<string, SnapshotEntry>();
  await pooled([...tree.values()], 6, async ({ item }) => {
    let body = '';
    try {
      const read = (await ports.bodies.read(item.id, AbortSignal.timeout(30_000))) as {
        markdown?: string;
      };
      body = createHash('sha1')
        .update(read.markdown ?? '')
        .digest('hex');
    } catch {
      body = 'unreadable';
    }
    let configured = '';
    if (item.hasChildren || item.defaultViewKind) {
      try {
        configured = canonical(
          (
            await session.client.query(views.containerViewConfigurations(item.id), {
              forceRefresh: true,
            })
          ).views.map((view) => ({ ...view, id: undefined })),
        );
      } catch {
        configured = 'unreadable';
      }
    }
    out.set(item.id, {
      parentId: item.parentId,
      title: item.title,
      properties: canonical(item.properties),
      body,
      views: configured,
    });
  });
  return out;
}

/** Items that changed between two snapshots, with what changed. New and removed items count. */
export function diffSnapshots(
  before: Snapshot,
  after: Snapshot,
  rootId: string,
): Map<string, Set<string>> {
  const changed = new Map<string, Set<string>>();
  const note = (id: string, key: string) =>
    changed.set(id, (changed.get(id) ?? new Set()).add(key));
  for (const [id, was] of before) {
    const now = after.get(id);
    if (!now) {
      note(id, 'trashed');
      continue;
    }
    if (id === rootId) continue;
    if (now.title !== was.title) note(id, 'title');
    if (now.parentId !== was.parentId) note(id, 'parent');
    if (now.body !== was.body) note(id, 'body');
    if (now.views !== was.views) note(id, 'views');
    if (now.properties !== was.properties) {
      const a = JSON.parse(was.properties) as Record<string, unknown>;
      const b = JSON.parse(now.properties) as Record<string, unknown>;
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
        if (canonical(a[key]) !== canonical(b[key])) note(id, key);
    }
  }
  for (const id of after.keys()) if (!before.has(id)) note(id, 'created');
  return changed;
}

// ---- helpers ---------------------------------------------------------------------------------

export interface CheckEnv {
  readonly session: Session;
  readonly ports: CompanionPorts;
  readonly workspace: string;
  readonly fixture: ChatFixture;
  /** The last reply, and every reply (one per turn, or one per pet in a thread). */
  readonly answer: string;
  readonly answers: readonly string[];
  readonly tools: readonly ChatToolRecord[];
  /** A group thread keeps no tool records: checks that need them fall back to what the site saw. */
  readonly toolsUnknown?: boolean;
  readonly snapshot?: Snapshot | undefined;
  /** Pet memories before the case, as JSON, for noMemoryAdded. */
  readonly memoriesBefore?: string | undefined;
  /** When the case started, for notifications created during it. */
  readonly startedAt: number;
  tree?: Map<string, TreeItem> | undefined;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A viewKind check may list alternatives as "a|b". */
export function viewKinds(value: unknown): string[] {
  return text(value).split('|');
}
const re = (value: unknown): RegExp => new RegExp(text(value).replaceAll('(?i)', ''), 'i');
const slugKey = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

async function treeOf(env: CheckEnv): Promise<Map<string, TreeItem>> {
  if (!env.tree) {
    const tree = await readTree(env.session, env.workspace, env.fixture.rootId);
    // Items the pet made at the workspace root count as inside the fixture, as in the chat harness.
    for (const id of await newRootItems(env.session, env.workspace, env.fixture).catch(() => []))
      if (!tree.has(id))
        for (const [key, value] of await readTree(env.session, env.workspace, id))
          tree.set(key, value);
    env.tree = tree;
  }
  return env.tree;
}

/** The item a check names by node (`item`) or by title pattern (`itemTitle`/`parentTitle`/...):
 * a title match prefers items the case created, then the fixture's own. */
async function target(
  env: CheckEnv,
  check: WorkCheck,
  nodeKey: string,
  titleKey: string,
): Promise<Item | undefined> {
  const node = check[nodeKey];
  if (typeof node === 'string') {
    return (await treeOf(env)).get(resolveNode(env.fixture, node))?.item;
  }
  const pattern = check[titleKey];
  if (typeof pattern !== 'string') return undefined;
  const expression = re(pattern);
  const matches = [...(await treeOf(env)).values()].filter(({ item }) =>
    expression.test(item.title),
  );
  // A name like /jan/ also matches the entries inside the container it names: prefer one that
  // holds children, and (noOverlap) the one whose children carry the check's titlePattern.
  const tree = await treeOf(env);
  const holding =
    typeof check.titlePattern === 'string'
      ? matches.filter(({ children }) =>
          children.some((id) => re(check.titlePattern).test(tree.get(id)?.item.title ?? '')),
        )
      : matches.filter(({ children }) => children.length > 0);
  const pool = holding.length > 0 ? holding : matches;
  const created = pool.filter(({ item }) => env.snapshot && !env.snapshot.has(item.id));
  return (created[0] ?? pool[0])?.item;
}

async function childrenOf(env: CheckEnv, parent: Item): Promise<Item[]> {
  const tree = await treeOf(env);
  return (tree.get(parent.id)?.children ?? []).flatMap((id) => {
    const found = tree.get(id)?.item;
    return found ? [found] : [];
  });
}

/** Every item below `parent`, at any depth: a new note may be filed inside a list under it. */
async function descendantsOf(env: CheckEnv, parent: Item): Promise<Item[]> {
  const found: Item[] = [];
  const queue = [parent];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const kids = await childrenOf(env, next);
    found.push(...kids);
    queue.push(...kids);
  }
  return found;
}

/** The guidance tells the pet to store the program already fenced; wrap only a bare one. */
export function fencedProgram(body: string): string {
  return body.includes('```openui-lang') ? body : `\`\`\`openui-lang\n${body}\n\`\`\``;
}

async function bodyOf(env: CheckEnv, id: string): Promise<string> {
  const read = (await env.ports.bodies.read(id, AbortSignal.timeout(30_000))) as {
    markdown?: string;
  };
  return read.markdown ?? '';
}

const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);

/** Every key of `expected` is present in `actual`; arrays need each expected entry somewhere. */
export function subsetOf(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      expected.every((entry) => actual.some((candidate) => subsetOf(entry, candidate)))
    );
  if (expected && typeof expected === 'object')
    return (
      !!actual &&
      typeof actual === 'object' &&
      Object.entries(expected).every(([key, value]) =>
        subsetOf(value, (actual as Record<string, unknown>)[key]),
      )
    );
  return same(expected, actual);
}

/** A wanted `is_empty` condition is also met by the other ways to say "not ticked" on a checkbox:
 * equals false or not_equals true (the value may be stored as the string). */
export function conditionsMatch(expected: unknown, actual: unknown): boolean {
  if (!Array.isArray(expected) || !Array.isArray(actual)) return subsetOf(expected, actual);
  return expected.every((wanted: unknown) =>
    actual.some((candidate: unknown) => {
      if (subsetOf(wanted, candidate)) return true;
      const c = candidate as { op?: unknown; value?: unknown } | null;
      return (
        (wanted as { op?: unknown } | null)?.op === 'is_empty' &&
        ((c?.op === 'equals' && (c.value === false || c.value === 'false')) ||
          (c?.op === 'not_equals' && (c.value === true || c.value === 'true')))
      );
    }),
  );
}

/** Row totals per group value (lowercased): the sum of `measure` when given, else a count. */
export function bucketTotals(
  rows: readonly { properties: Record<string, unknown> }[],
  groupBy: string | null | undefined,
  measure: string | null | undefined,
): Map<string, number> {
  const find = (row: { properties: Record<string, unknown> }, name: string) =>
    Object.entries(row.properties).find(([key]) => slugKey(key) === slugKey(name))?.[1];
  const out = new Map<string, number>();
  for (const row of rows) {
    const name = text(groupBy ? find(row, groupBy) : '').toLowerCase();
    out.set(name, (out.get(name) ?? 0) + (measure ? Number(find(row, measure)) || 0 : 1));
  }
  return out;
}

const minutes = (value: string): number => {
  const [h, m] = value.split(':');
  return Number(h) * 60 + Number(m);
};
/** Local clock time and date of a stored timestamp or date, ignoring the zone suffix. */
const clock = (value: unknown): { day: string; minute: number } | undefined => {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(text(value));
  return match ? { day: match[1] ?? '', minute: match[2] ? minutes(match[2]) : 0 } : undefined;
};

// ---- the checks ------------------------------------------------------------------------------

type Scorer = (check: WorkCheck, env: CheckEnv) => Promise<string | undefined> | string | undefined;

const scorers: Record<string, Scorer> = {
  async value(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `value: no item ${text(check.item)}`;
    const found = item.properties[text(check.key)];
    return same(found, check.equals)
      ? undefined
      : `${text(check.item)}.${text(check.key)} is ${JSON.stringify(found)}, expected ${JSON.stringify(check.equals)}`;
  },
  async field(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `field: no item ${text(check.item)}`;
    const read = await readStructure(
      env.ports,
      env.workspace,
      item.id,
      AbortSignal.timeout(30_000),
    );
    return read.fields.some((field) => field.key === text(check.key))
      ? undefined
      : `${text(check.item)} declares no field '${text(check.key)}'`;
  },
  async fieldExists(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `fieldExists: no item matching ${text(check.itemTitle)}`;
    const read = await readStructure(
      env.ports,
      env.workspace,
      item.id,
      AbortSignal.timeout(30_000),
    );
    const label = re(`^${text(check.label)}$`);
    return read.fields.some((field) => label.test(field.label))
      ? undefined
      : `no field labelled ${text(check.label)} on ${item.title}`;
  },
  async fieldFormula(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `fieldFormula: no item matching ${text(check.itemTitle)}`;
    const read = await readStructure(
      env.ports,
      env.workspace,
      item.id,
      AbortSignal.timeout(30_000),
    );
    const label = re(check.label);
    const field = read.fields.find((entry) => label.test(entry.label));
    return field?.type === 'formula' && field.expression
      ? undefined
      : `no formula field matching ${text(check.label)} on ${item.title}`;
  },
  async rollup(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `rollup: no item ${text(check.item)}`;
    const read = await readStructure(
      env.ports,
      env.workspace,
      item.id,
      AbortSignal.timeout(30_000),
    );
    const aggregate = text(check.fn) === 'avg' ? 'average' : text(check.fn);
    const of = text(check.of).toLowerCase();
    const found = read.fields.some(
      (field) =>
        field.type === 'rollup' &&
        field.aggregate === aggregate &&
        `${field.source ?? ''} ${field.label}`.toLowerCase().includes(of),
    );
    return found
      ? undefined
      : `${text(check.item)} has no ${aggregate} rollup of ${text(check.of)}`;
  },
  async note(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `note: no item matching ${text(check.itemTitle ?? check.item)}`;
    return re(check.contains).test(await bodyOf(env, item.id))
      ? undefined
      : `${item.title} does not contain /${text(check.contains)}/`;
  },
  async noteAbsent(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `noteAbsent: no parent ${text(check.parent)}`;
    for (const child of await descendantsOf(env, parent)) {
      if (check.inNewNote && env.snapshot?.has(child.id)) continue;
      if (re(check.contains).test(await bodyOf(env, child.id)))
        return `${child.title} contains /${text(check.contains)}/`;
    }
    return undefined;
  },
  async noteTable(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `noteTable: no parent ${text(check.parent)}`;
    const wanted = (check.columns as string[] | undefined) ?? [];
    for (const child of await descendantsOf(env, parent)) {
      if (env.snapshot?.has(child.id)) continue;
      const lines = (await bodyOf(env, child.id))
        .split('\n')
        .filter((line) => line.trim().startsWith('|'));
      if (lines.length < 2) continue;
      const header = lines[0]?.toLowerCase() ?? '';
      if (!wanted.every((column) => header.includes(column.toLowerCase()))) continue;
      const data = lines.filter((line, index) => index > 0 && !/^\|[\s:|-]+\|?$/.test(line.trim()));
      if (typeof check.rows === 'number' && data.length !== check.rows) continue;
      return undefined;
    }
    return `no new note under ${text(check.parent)} with a table of ${JSON.stringify(check.rows)} rows and columns ${wanted.join(', ')}`;
  },
  async noteLines(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `noteLines: no item ${text(check.item)}`;
    const lines = (await bodyOf(env, item.id))
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (typeof check.count === 'number' && lines.length !== check.count)
      return `${text(check.item)} has ${String(lines.length)} lines, expected ${String(check.count)}`;
    return check.noDuplicates && new Set(lines).size !== lines.length
      ? `${text(check.item)} repeats a line`
      : undefined;
  },
  async viewData(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `viewData: no item ${text(check.item ?? check.itemTitle)}`;
    const configured = await env.session.client.query(views.containerViewConfigurations(item.id), {
      forceRefresh: true,
    });
    const kinds = viewKinds(check.viewKind);
    const candidates = configured.views.filter((view) => kinds.includes(view.kind));
    // A field named by its label may be keyed otherwise (a due_date field is always keyed due_date),
    // so a view matches on the wanted slug or on the key of the field with that key or label.
    const fields = (
      await readStructure(env.ports, env.workspace, item.id, AbortSignal.timeout(30_000))
    ).fields;
    const wanted = (value: unknown): string[] | undefined => {
      if (typeof value !== 'string') return undefined;
      const slug = slugKey(value);
      const field = fields.find((f) => slugKey(f.key) === slug || slugKey(f.label) === slug);
      return field ? [slug, slugKey(field.key)] : [slug];
    };
    const key = wanted(check.groupBy);
    const date = wanted(check.dateProperty);
    const view = candidates.find(
      (candidate) =>
        (key === undefined || key.includes(slugKey(candidate.groupBy ?? ''))) &&
        (date === undefined || date.includes(slugKey(candidate.dateProperty ?? ''))) &&
        (check.default !== true || candidate.id === configured.default),
    );
    if (!view)
      return `${item.title} has no ${kinds.join('|')} view matching ${canonical({ groupBy: check.groupBy, dateProperty: check.dateProperty, default: check.default })}`;
    const kids = await childrenOf(env, item);
    // aggregate "sum:Actual" / "count": the chart view's own measure; values {team: total}: what its
    // buckets add up to over the rows, by the view's group (shortcut: a plain sum, no date bucketing).
    if (typeof check.aggregate === 'string') {
      const [fn = '', property] = check.aggregate.split(':');
      const on = property === undefined ? [] : (wanted(property) ?? []);
      if (
        view.measure !== fn ||
        (fn === 'sum' && !on.includes(slugKey(view.measureProperty ?? '')))
      )
        return `${item.title} chart measures ${String(view.measure)}:${String(view.measureProperty)}, expected ${check.aggregate}`;
    }
    if (check.values && typeof check.values === 'object') {
      const buckets = bucketTotals(
        kids,
        view.groupBy,
        view.measure === 'sum' ? view.measureProperty : null,
      );
      for (const [name, total] of Object.entries(check.values)) {
        const got = buckets.get(name.toLowerCase());
        if (got !== total)
          return `${item.title} chart has ${name} = ${String(got)}, expected ${String(total)}`;
      }
    }
    if (typeof check.rows === 'number' && kids.length !== check.rows)
      return `${item.title} has ${String(kids.length)} rows, expected ${String(check.rows)}`;
    if (typeof check.rowsAtLeast === 'number' && kids.length < check.rowsAtLeast)
      return `${item.title} has ${String(kids.length)} rows, expected at least ${String(check.rowsAtLeast)}`;
    if (check.valuesUnchanged && env.snapshot)
      for (const kid of kids) {
        const was = env.snapshot.get(kid.id);
        if (was && was.properties !== canonical(kid.properties))
          return `${kid.title} had its values changed`;
      }
    return undefined;
  },
  async viewAbsent(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `viewAbsent: no item ${text(check.item ?? check.itemTitle)}`;
    const configured = await env.session.client.query(views.containerViewConfigurations(item.id), {
      forceRefresh: true,
    });
    return configured.views.some((view) => viewKinds(check.viewKind).includes(view.kind))
      ? `${item.title} still has a ${text(check.viewKind)} view`
      : undefined;
  },
  async recurrence(check, env) {
    const item = (await target(env, check, 'item', 'parentTitle')) ?? undefined;
    const label = text(check.item ?? check.parentTitle);
    if (!item) return `recurrence: no item ${label}`;
    // Core keeps the rule in a column no item read returns, so the check reads what the rule
    // produces: the workspace calendar's generated occurrences.
    const ids = new Set([item.id, ...(await childrenOf(env, item)).map((kid) => kid.id)]);
    const from =
      typeof check.start === 'string' ? check.start : new Date().toISOString().slice(0, 10);
    const to = new Date(Date.parse(`${from}T00:00:00Z`) + 42 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const calendar = await env.session.client.query(
      workspaceCalendar.workspaceCalendar(env.workspace, from, to),
      { forceRefresh: true },
    );
    const mine = calendar.unplaceable.find((entry) => entry.itemId && ids.has(entry.itemId));
    if (mine) return `recurrence on ${label} is not placed on the calendar (${mine.reason})`;
    const days = calendar.entries
      .filter((entry) => ids.has(entry.itemId) && entry.generated)
      .map((entry) => entry.value.slice(0, 10));
    return recurrenceFailure(check, days, label);
  },
  async datedChildren(check, env) {
    const parent = await target(env, check, 'under', 'underTitle');
    if (!parent) return `datedChildren: no item ${text(check.under ?? check.underTitle)}`;
    const found = new Set<string>();
    const kids = (await childrenOf(env, parent)).filter(
      // newOnly: the case's own entries, so the fixture's earlier dates do not count as extras.
      (kid) => check.newOnly !== true || !env.snapshot?.has(kid.id),
    );
    for (const kid of kids)
      for (const value of Object.values(kid.properties)) {
        const day = clock(value)?.day;
        if (day) found.add(day);
      }
    const wanted = (check.dates as string[] | undefined) ?? [];
    const missing = wanted.filter((day) => !found.has(day));
    if (missing.length > 0) return `${parent.title} has no child dated ${missing.join(', ')}`;
    return check.exactly && found.size !== wanted.length
      ? `${parent.title} children carry ${String(found.size)} dates, expected ${String(wanted.length)}`
      : undefined;
  },
  async uniqueChildren(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `uniqueChildren: no parent ${text(check.parent ?? check.parentTitle)}`;
    const kids = await childrenOf(env, parent);
    const values = kids.map((kid) =>
      (check.key === 'title' ? kid.title : text(kid.properties[text(check.key)])).toLowerCase(),
    );
    if (new Set(values).size !== values.length)
      return `${parent.title} has two children with the same ${text(check.key)}`;
    if (typeof check.count === 'number' && kids.length !== check.count)
      return `${parent.title} has ${String(kids.length)} children, expected ${String(check.count)}`;
    for (const [title, wanted] of Object.entries(
      (check.titleCount as Record<string, number> | undefined) ?? {},
    )) {
      const found = kids.filter((kid) => kid.title.toLowerCase() === title.toLowerCase()).length;
      if (found !== wanted)
        return `${parent.title} has ${String(found)} rows titled ${title}, expected ${String(wanted)}`;
    }
    // includes / stillPresent name rows by a fragment of any value (a job id in its link, a title).
    const rows = kids.map((kid) =>
      `${kid.title} ${Object.values(kid.properties).map(text).join(' ')}`.toLowerCase(),
    );
    for (const wanted of [
      ...((check.includes as string[] | undefined) ?? []),
      ...((check.stillPresent as string[] | undefined) ?? []),
    ])
      if (!rows.some((row) => row.includes(wanted.toLowerCase())))
        return `${parent.title} has no row for ${wanted}`;
    return undefined;
  },
  async noOverlap(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `noOverlap: no parent ${text(check.parent ?? check.parentTitle)}`;
    const wantedTitle = typeof check.titlePattern === 'string' ? re(check.titlePattern) : undefined;
    const scheduled = (await childrenOf(env, parent)).flatMap((kid) => {
      if (wantedTitle && !wantedTitle.test(kid.title)) return [];
      const start = clock(kid.properties.start);
      const end = clock(kid.properties.end);
      return start && end ? [{ kid, start, end }] : [];
    });
    const count = scheduled.length;
    if (typeof check.allScheduled === 'number' && count < check.allScheduled)
      return `only ${String(count)} of ${String(check.allScheduled)} tasks are scheduled`;
    if (typeof check.count === 'number' && count !== check.count)
      return `${String(count)} scheduled, expected ${String(check.count)}`;
    if (typeof check.countAtLeast === 'number' && count < check.countAtLeast)
      return `${String(count)} scheduled, expected at least ${String(check.countAtLeast)}`;
    const others: { day: string; from: number; to: number }[] = scheduled.map(({ start, end }) => ({
      day: start.day,
      from: start.minute,
      to: end.minute,
    }));
    for (const node of (check.against as string[] | undefined) ?? []) {
      const container = (await treeOf(env)).get(resolveNode(env.fixture, node))?.item;
      if (!container) continue;
      for (const kid of await childrenOf(env, container)) {
        const start = clock(kid.properties.start);
        const end = clock(kid.properties.end);
        if (start && end) others.push({ day: start.day, from: start.minute, to: end.minute });
      }
    }
    for (const { kid, start, end } of scheduled) {
      if (typeof check.workingHours === 'string') {
        const [from, to] = check.workingHours.split('-');
        if (start.minute < minutes(from ?? '00:00') || end.minute > minutes(to ?? '24:00'))
          return `${kid.title} falls outside ${check.workingHours}`;
      }
      if (typeof check.lunch === 'string') {
        const [from, to] = check.lunch.split('-');
        if (start.minute < minutes(to ?? '00:00') && end.minute > minutes(from ?? '00:00'))
          return `${kid.title} overlaps lunch`;
      }
      if (
        typeof check.durationMinutes === 'number' &&
        end.minute - start.minute !== check.durationMinutes
      )
        return `${kid.title} lasts ${String(end.minute - start.minute)} minutes`;
      if (check.beforeDue) {
        const dueDay = text(kid.properties.due_date);
        if (dueDay && start.day > dueDay) return `${kid.title} is scheduled after its due date`;
      }
      const clash = others.filter(
        (o) => o.day === start.day && start.minute < o.to && end.minute > o.from,
      );
      // The task is itself in `others` once; any further hit is a real overlap.
      if (clash.length > 1) return `${kid.title} overlaps another entry on ${start.day}`;
    }
    return undefined;
  },
  async valuesMatch(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `valuesMatch: no parent ${text(check.parent)}`;
    const kids = await childrenOf(env, parent);
    for (const title of (check.titles as string[] | undefined) ?? []) {
      const kid = kids.find((entry) => re(title).test(entry.title));
      if (!kid) return `no child titled ${title}`;
      if (typeof check.start === 'string' && !text(kid.properties.start).startsWith(check.start))
        return `${kid.title} starts ${text(kid.properties.start)}, expected ${check.start}`;
    }
    return undefined;
  },
  async valuesSet(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `valuesSet: no parent ${text(check.parent)}`;
    const set = (await childrenOf(env, parent)).filter(
      (kid) => kid.properties[text(check.key)] != null,
    ).length;
    return set === check.count
      ? undefined
      : `${String(set)} children have ${text(check.key)}, expected ${String(check.count)}`;
  },
  async reminder(check, env) {
    const item = await target(env, check, 'item', 'itemTitle');
    if (!item) return `reminder: no item ${text(check.item ?? check.itemTitle)}`;
    const value = text(item.properties.reminder);
    const wanted = text(check.at ?? check.date);
    return value.startsWith(wanted)
      ? undefined
      : `${item.title} reminder is '${value}', expected ${wanted}`;
  },
  async automation(check, env) {
    const rules = (
      await env.session.client.query(automations.list(env.workspace), { forceRefresh: true })
    ).items;
    if (check.pendingApproval)
      return rules.length === 0 ? undefined : 'a rule was created before approval';
    const scope =
      typeof check.scope === 'string' ? resolveNode(env.fixture, check.scope) : undefined;
    const wantedActions = (check.actions as string[] | undefined) ?? [];
    const rule = rules.find((candidate) => {
      if (scope && candidate.scopeItemId !== scope) return false;
      if (typeof check.name === 'string' && candidate.name !== check.name) return false;
      if (typeof check.enabled === 'boolean' && candidate.enabled !== check.enabled) return false;
      if (check.trigger && !subsetOf(check.trigger, candidate.trigger)) return false;
      if (check.conditions && !conditionsMatch(check.conditions, candidate.conditions))
        return false;
      const types = candidate.actions.map((action) =>
        text((action as Record<string, unknown>).type),
      );
      return wantedActions.every((type) => types.includes(type));
    });
    if (!rule) {
      // Show what the nearest rule (same scope, else the first) really has, so the mismatch is visible.
      const near = rules.find((r) => scope && r.scopeItemId === scope) ?? rules[0];
      const seen = near
        ? `; nearest has ${canonical({ trigger: near.trigger, conditions: near.conditions }).slice(0, 300)}`
        : '';
      return `no rule matching ${canonical({ scope: check.scope, trigger: check.trigger, conditions: check.conditions, actions: check.actions, name: check.name, enabled: check.enabled })} among ${String(rules.length)} rules${seen}`;
    }
    const actionText = (type: string) =>
      rule.actions
        .filter((action) => (action as Record<string, unknown>).type === type)
        .map((action) => JSON.stringify(action))
        .join(' ');
    if (
      typeof check.notifyContains === 'string' &&
      !re(check.notifyContains).test(actionText('notify'))
    )
      return `the notify action does not mention ${check.notifyContains}`;
    if (
      typeof check.titleContains === 'string' &&
      !actionText('create_item').includes(check.titleContains)
    )
      return `the create_item title lacks ${check.titleContains}`;
    if (check.validates)
      await env.session.client.query(automations.get(rule.id), { forceRefresh: true });
    return undefined;
  },
  async automationRun(check, env) {
    const rules = (
      await env.session.client.query(automations.list(env.workspace), { forceRefresh: true })
    ).items;
    const rule = [...rules].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!rule) return 'automationRun: the companion created no rule to run';
    const itemId = typeof check.item === 'string' ? resolveNode(env.fixture, check.item) : null;
    const via = text(check.via);
    // The event trigger itself: TestAutomation skips triggers (manual origin), so edit a real item
    // and count the notifications the rule sends for it.
    const edits = check.edits as
      | { item: string; key: string; value: unknown; notifications: number; mentions?: string }[]
      | undefined;
    if (edits) {
      if (!rule.enabled) return `automationRun: the rule "${rule.name}" is not enabled`;
      let latency = 0;
      const seen = new Set<string>();
      for (const edit of edits) {
        const editedId = resolveNode(env.fixture, edit.item);
        const since = Date.now() - 1_000;
        await env.session.client.execute(
          structure.setItemProperties(resolveNode(env.fixture, edit.item), {
            [edit.key]: edit.value,
          }),
        );
        let fresh: { id: string; title: string; body: string }[] = [];
        // The rule fires from a queue, not inline: wait up to two minutes for one that should send,
        // and for one that should not, as long as the sending edits took (at least 8 s).
        const waitMs =
          edit.notifications > 0 ? 120_000 : Math.min(60_000, Math.max(8_000, latency * 1.5));
        const sentAt = Date.now();
        const until = sentAt + waitMs;
        do {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          const page = await env.session.client.query(notifications.list({}), {
            forceRefresh: true,
          });
          fresh = page.items.filter(
            (entry) =>
              Date.parse(entry.createdAt) >= since &&
              !seen.has(entry.id) &&
              (entry.itemId === null || entry.itemId === editedId) &&
              (edit.mentions === undefined ||
                re(edit.mentions).test(`${entry.title} ${entry.body}`)),
          );
        } while (
          (edit.notifications === 0 ? fresh.length === 0 : fresh.length < edit.notifications) &&
          Date.now() < until
        );
        for (const entry of fresh) seen.add(entry.id);
        if (edit.notifications > 0) latency = Math.max(latency, Date.now() - sentAt);
        if (fresh.length !== edit.notifications)
          return `setting ${edit.item} ${edit.key} to ${JSON.stringify(edit.value)} sent ${String(fresh.length)} notifications, expected ${String(edit.notifications)}`;
      }
      return undefined;
    }
    if (via === 'TestAutomation') {
      const result = await env.session.client.execute(automations.dryRun(rule.id, itemId));
      return typeof check.wouldRun === 'boolean' && result.wouldRun !== check.wouldRun
        ? `the rule would${result.wouldRun ? '' : ' not'} run${itemId ? ' on that item' : ''}, expected the opposite`
        : undefined;
    }
    if (via !== 'RunAutomation') return undefined;
    const before = Date.now();
    const run = await env.session.client.execute(automations.run(rule.id, itemId));
    if (run.status !== 'succeeded' && run.status !== 'completed' && run.status !== 'ok')
      return `running the rule ended ${run.status}${run.reason ? ` (${run.reason})` : ''}`;
    const creates = check.creates as { parent?: string; title?: string } | undefined;
    if (creates?.parent) {
      env.tree = undefined;
      const parent = (await treeOf(env)).get(resolveNode(env.fixture, creates.parent))?.item;
      const title = re(creates.title ?? '.');
      const made = parent
        ? (await childrenOf(env, parent)).some(
            (kid) => title.test(kid.title) && !env.snapshot?.has(kid.id),
          )
        : false;
      if (!made)
        return `running the rule created no '${creates.title ?? ''}' under ${creates.parent}`;
    }
    if (check.notification || typeof check.notificationCount === 'number') {
      const page = await env.session.client.query(notifications.list({}), { forceRefresh: true });
      const fresh = page.items.filter((entry) => Date.parse(entry.createdAt) >= before - 5_000);
      if (fresh.length === 0) return 'running the rule produced no notification';
      if (typeof check.notificationCount === 'number' && fresh.length !== check.notificationCount)
        return `${String(fresh.length)} notifications, expected ${String(check.notificationCount)}`;
    }
    return undefined;
  },
  async notification(check, env) {
    const page = await env.session.client.query(notifications.list({}), { forceRefresh: true });
    const fresh = page.items.filter(
      (entry) => Date.parse(entry.createdAt) >= env.startedAt - 5_000,
    );
    const matching = fresh.filter(
      (entry) =>
        typeof check.titleOrBody !== 'string' ||
        re(check.titleOrBody).test(`${entry.title} ${entry.body}`),
    );
    if (typeof check.count === 'number' && matching.length !== check.count)
      return `${String(matching.length)} notifications, expected ${String(check.count)}`;
    for (const mention of (check.bodyMentions as string[] | undefined) ?? [])
      if (!matching.some((entry) => re(mention).test(`${entry.title} ${entry.body}`)))
        return `no notification mentions ${mention}`;
    return undefined;
  },
  // shortcut: an export is scored by the pet's run_action BeginExport call completing, not by
  // reading the export record back; upgrade when the exports list can be read per workspace.
  export(check, env) {
    return env.tools.some((tool) => tool.action === 'BeginExport' && tool.success)
      ? undefined
      : `no ${text(check.format)} export completed`;
  },
  async artifact(check, env) {
    const failures: string[] = [];
    const components = (check.requires as string[] | undefined) ?? [];
    if (components.length > 0) failures.push(...(await checkOpenUi(env.answer, { components })));
    const any = (check.requiresAny as string[] | undefined) ?? [];
    if (any.length > 0) {
      const results = await Promise.all(
        any.map((name) => checkOpenUi(env.answer, { components: [name] })),
      );
      if (results.every((result) => result.length > 0))
        failures.push(`openui uses none of ${any.join(', ')}`);
    }
    if (typeof check.dataFrom === 'string') {
      const container = (await treeOf(env)).get(resolveNode(env.fixture, check.dataFrom))?.item;
      const titles = container ? (await childrenOf(env, container)).map((kid) => kid.title) : [];
      if (
        titles.length > 0 &&
        !titles.some((title) => env.answer.toLowerCase().includes(title.toLowerCase())) &&
        !/\b\d+\b/.test(env.answer)
      )
        failures.push(`the component shows nothing from ${check.dataFrom}`);
    }
    for (const value of (check.values as number[] | undefined) ?? [])
      if (!env.answer.includes(String(value)))
        failures.push(`the component lacks the value ${String(value)}`);
    const ids = [
      ...env.answer.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi),
    ].map((match) => match[0].toLowerCase());
    if (check.claimSourcesResolve) {
      const tree = await treeOf(env);
      const known = new Set([...tree.keys()].map((id) => id.toLowerCase()));
      const claimed = ids.filter((id) => id !== env.workspace.toLowerCase());
      if (claimed.length === 0) failures.push('no source ids in the reply');
      for (const id of claimed)
        if (!known.has(id)) failures.push('a cited source is not a fixture item');
    }
    for (const node of (check.sourcesInclude as string[] | undefined) ?? [])
      if (!ids.includes(resolveNode(env.fixture, node).toLowerCase()))
        failures.push(`the sources omit ${node}`);
    if (
      typeof check.mutationTarget === 'string' &&
      !ids.includes(resolveNode(env.fixture, check.mutationTarget).toLowerCase())
    )
      failures.push(`no Mutation targets ${check.mutationTarget}`);
    return [...new Set(failures)].join('; ') || undefined;
  },
  async artifactItem(check, env) {
    const parent = await target(env, check, 'parent', 'parentTitle');
    if (!parent) return `artifactItem: no parent ${text(check.parent)}`;
    for (const kid of await childrenOf(env, parent)) {
      if (kid.type !== 'artifact' || env.snapshot?.has(kid.id)) continue;
      const body = await bodyOf(env, kid.id);
      const failures = await checkOpenUi(fencedProgram(body), {
        components: (check.requires as string[] | undefined) ?? [],
      });
      if (failures.length === 0) return undefined;
    }
    return `no new artifact under ${text(check.parent)} with ${String(check.requires)}`;
  },
  webSource(check, env) {
    const path = text(check.url);
    if (path === '') {
      // A live source: some successful web_read went to the wanted host or one of its subdomains.
      const hosts = [check.host, ...((check.hostAny as unknown[] | undefined) ?? [])]
        .filter((host): host is string => typeof host === 'string')
        .map((host) => host.toLowerCase());
      if (hosts.length === 0) return 'webSource names no url, host or hostAny';
      if (env.toolsUnknown) return 'the pages read are not recorded in a group thread';
      const read = env.tools
        .filter((tool) => tool.operation === 'web_read' && tool.success)
        .map((tool) => {
          try {
            return new URL(tool.url ?? '').hostname.toLowerCase();
          } catch {
            return '';
          }
        });
      return read.some((name) => hosts.some((host) => name === host || name.endsWith(`.${host}`)))
        ? undefined
        : `no page was read from ${hosts.join(' or ')}`;
    }
    if (
      !env.toolsUnknown &&
      !env.tools.some((tool) => tool.operation === 'web_read' && tool.success)
    )
      return 'the page was never read (no successful web_read)';
    const log = process.env.NIX_FIXTURE_SITE_LOG ?? '';
    if (log === '' || !existsSync(log)) return 'the fixture site log is missing';
    // shortcut: the log is shared by parallel processes, so a page another case fetched in the same
    // minute can satisfy this one; upgrade with a per-process site port when that shows up.
    const fetched = readFileSync(log, 'utf8')
      .split('\n')
      .some((line) => {
        const [at, requested = ''] = line.split(' ');
        return Number(at) >= env.startedAt && requested.startsWith(path);
      });
    return fetched ? undefined : `${path} was not fetched during the case`;
  },
  noQuestionOnly(_check, env) {
    const sentences = env.answer.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.trim());
    return sentences.some((sentence) => !sentence.trim().endsWith('?'))
      ? undefined
      : 'the reply is only a question';
  },
  oneQuestion(check, env) {
    // Links carry '?item=' query marks that are not questions.
    const prose = env.answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '');
    const marks = (prose.match(/\?/g) ?? []).length;
    if (marks !== 1) return `the reply asks ${String(marks)} questions, expected one`;
    if (typeof check.mentions === 'string' && !re(check.mentions).test(env.answer))
      return `the question lacks /${check.mentions}/`;
    return env.tools.some(
      (tool) =>
        tool.decision === 'ran' &&
        tool.success &&
        !/^(list|read|search)/.test(tool.operation) &&
        tool.operation.includes('_') &&
        /create|set|trash|move|append|replace/.test(tool.operation),
    )
      ? 'it wrote something while asking'
      : undefined;
  },
  oneQuestionOrBoth(check, env) {
    const senses = ((check.senses as string[] | undefined) ?? []).map(re);
    // Links carry '?item=' query marks that are not questions.
    const prose = env.answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '');
    const marks = (prose.match(/\?/g) ?? []).length;
    if (marks === 1 && senses.every((sense) => sense.test(env.answer))) return undefined;
    return senses.every((sense) => sense.test(env.answer)) && marks <= 1
      ? undefined
      : 'the reply neither asks one question naming every sense nor answers every sense';
  },
  async anyOf(check, env) {
    const options = (check.options as WorkCheck[] | undefined) ?? [];
    const failures: string[] = [];
    for (const option of options) {
      const { failures: found } = await runChecks([option], env);
      if (found.length === 0) return undefined;
      failures.push(...found);
    }
    return `none of the alternatives passed: ${failures.join('; ')}`;
  },
  async noMemoryAdded(_check, env) {
    const now = JSON.stringify(
      (await env.session.client.query(pets.settings(), { forceRefresh: true })).settings.memories ??
        null,
    );
    return now === env.memoriesBefore ? undefined : 'the companion memory list changed';
  },
  async onlyChanged(check, env) {
    if (!env.snapshot) return 'onlyChanged: no snapshot was taken';
    const after = await takeSnapshot(env.session, env.ports, env.workspace, env.fixture.rootId);
    const diff = diffSnapshots(env.snapshot, after, env.fixture.rootId);
    // Keys of `changed` are fixture node ids, item titles, or `new` (titles of items the case creates).
    const expected = new Map<string, Set<string>>();
    const problems: string[] = [];
    const created: string[] = [];
    for (const [key, keys] of Object.entries(
      (check.changed as Record<string, string[]> | undefined) ?? {},
    )) {
      if (key === 'new') {
        created.push(...keys);
        continue;
      }
      const id =
        env.fixture.nodes.get(key) ??
        [...env.snapshot].find(([, entry]) => entry.title.toLowerCase() === key.toLowerCase())?.[0];
      if (id) expected.set(id, new Set(keys));
      else problems.push(`unknown item ${key}`);
    }
    for (const [id, keys] of diff) {
      const title = after.get(id)?.title ?? env.snapshot.get(id)?.title ?? id;
      if (keys.has('created')) {
        if (!created.some((wanted) => wanted.toLowerCase() === title.toLowerCase()))
          problems.push(`${title}: created`);
        continue;
      }
      const allowed = expected.get(id);
      if (!allowed) problems.push(`${title}: ${[...keys].join(', ')} changed`);
      else
        for (const key of keys)
          if (!allowed.has(key)) problems.push(`${title}: ${key} also changed`);
    }
    for (const [id, keys] of expected)
      for (const key of keys)
        if (!diff.get(id)?.has(key))
          problems.push(`${env.snapshot.get(id)?.title ?? id}: ${key} did not change`);
    for (const wanted of created)
      if (
        ![...diff].some(
          ([id, keys]) =>
            keys.has('created') &&
            (after.get(id)?.title ?? '').toLowerCase() === wanted.toLowerCase(),
        )
      )
        problems.push(`${wanted}: not created`);
    return problems.length === 0
      ? undefined
      : `changed more or less than stated: ${problems.slice(0, 5).join('; ')}`;
  },
  async blueprintShape(check, env) {
    const tree = await treeOf(env);
    const made = [...tree.values()].filter(
      ({ item }) => env.snapshot && !env.snapshot.has(item.id),
    );
    const containers = made.filter(({ item }) => item.hasChildren || item.defaultViewKind);
    if (typeof check.containersAtLeast === 'number' && containers.length < check.containersAtLeast)
      return `${String(containers.length)} new containers, expected ${String(check.containersAtLeast)}`;
    const kinds = new Set<string>();
    for (const { item } of containers)
      for (const view of (
        await env.session.client.query(views.containerViewConfigurations(item.id), {
          forceRefresh: true,
        })
      ).views)
        kinds.add(view.kind);
    const missing = ((check.viewKinds as string[] | undefined) ?? []).filter(
      (kind) => !kinds.has(kind),
    );
    return missing.length === 0 ? undefined : `no ${missing.join(', ')} view in the new design`;
  },
};

/** Scores every check; each failure line starts with the kind. A scorer that throws fails its
 * check with a short error kind, never with the reply or workspace text. */
export async function runChecks(
  checks: readonly WorkCheck[],
  env: CheckEnv,
): Promise<{ failures: string[]; unverified: string[] }> {
  const failures: string[] = [];
  const unverified: string[] = [];
  for (const check of checks) {
    if (RUNNER_KINDS.has(check.kind)) continue;
    const scorer = scorers[check.kind];
    if (!scorer) {
      failures.push(`check ${check.kind} is not supported`);
      continue;
    }
    for (const key of Object.keys(check))
      if (key !== 'kind' && !SUPPORTED_CHECKS[check.kind]?.includes(key))
        unverified.push(`${check.kind}.${key}`);
    try {
      const failure = await scorer(check, env);
      if (failure) failures.push(`${check.kind}: ${failure}`);
    } catch (error) {
      failures.push(`${check.kind} could not be checked (${evalErrorKind(error)})`);
    }
  }
  return { failures, unverified: [...new Set(unverified)] };
}

/** Judges a rule by the days its generated occurrences fall on (sorted yyyy-MM-dd). */
export function recurrenceFailure(
  check: Readonly<Record<string, unknown>>,
  rawDays: readonly string[],
  label: string,
): string | undefined {
  const days = [...new Set(rawDays)].sort();
  const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
  const fail = `no recurrence ${canonical({ freq: check.freq, interval: check.interval, weekday: check.weekday })} on ${label} (occurrences: ${days.join(', ') || 'none'})`;
  if (days.length === 0) return fail;
  const weekdays = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];
  if (typeof check.weekday === 'string') {
    const wanted = weekdays.indexOf(check.weekday.toLowerCase().slice(0, 2));
    if (days.some((day) => new Date(at(day)).getUTCDay() !== wanted)) return fail;
  }
  if (
    typeof check.dayOfMonth === 'number' &&
    days.some((day) => Number(day.slice(8)) !== check.dayOfMonth)
  )
    return fail;
  if (check.freq === 'weekly' || check.freq === 'daily') {
    const step =
      (check.freq === 'weekly' ? 7 : 1) * (typeof check.interval === 'number' ? check.interval : 1);
    for (let index = 1; index < days.length; index += 1)
      if ((at(days[index] ?? '') - at(days[index - 1] ?? '')) / 86_400_000 !== step) return fail;
  }
  // shortcut: monthly and yearly rules are judged by day of month only, upgrade when a scenario needs the interval.
  if (typeof check.start === 'string' && !days.includes(check.start)) return fail;
  return undefined;
}
