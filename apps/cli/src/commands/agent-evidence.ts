import { z } from 'zod';
import { parseWorkspaceCall } from '@nix/companion/call-results';
import { parseObject, isRecord } from '@nix/companion/tool-json';
import { WORKSPACE_OPERATIONS, type ChatCase } from '@nix/structure-spec';
import { operationById } from '@nix/api-client';
import type { ChatToolRecord } from './pet-eval-chat.ts';

interface AgentTraceStep {
  readonly operation: (typeof WORKSPACE_OPERATIONS)[number] | 'unparseable';
  readonly action?: string;
  readonly status: 'succeeded' | 'declined' | 'failed';
  readonly ms: number;
  readonly wrongTarget?: true;
}

// A rejected tool can contain arbitrary model text even in the action name.
// Persist a catalog identifier and timing only. Never spread a tool record.
export function agentTrace(tools: readonly ChatToolRecord[]): AgentTraceStep[] {
  return tools.map(({ operation, action, decision, success, wrongTarget, ms }) => {
    const name = WORKSPACE_OPERATIONS.find((op) => op === operation) ?? 'unparseable';
    const actionId = name === 'run_action' && action ? operationById(action)?.id : undefined;
    const status = decision === 'declined' ? 'declined' : success ? 'succeeded' : 'failed';
    return {
      operation: name,
      ...(actionId ? { action: actionId } : {}),
      status,
      ...(wrongTarget === true ? { wrongTarget: true as const } : {}),
      ms,
    };
  });
}

const receipt = z.strictObject({
  operation: z.string(),
  itemId: z.uuid(),
  outcome: z.literal('confirmed'),
  verification: z.string().trim().min(1),
});

const entryReceipt = z.strictObject({
  operation: z.literal('create_entries'),
  created: z
    .array(z.strictObject({ index: z.int().nonnegative(), id: z.uuid() }))
    .min(1)
    .max(25),
  notAttempted: z.tuple([]),
  complete: z.literal(true),
  instruction: z.string().min(1),
});

// The agent suite only approves one disabled schedule per routine case.
const draftReceipt = z.strictObject({
  operation: z.literal('run_action'),
  actionId: z.literal('CreateAutomation'),
  id: z.uuid(),
  enabled: z.literal(false),
  revision: z.int().nonnegative(),
  outcome: receipt.shape.outcome,
  verification: receipt.shape.verification,
});

/** The scripted and model-driven chat paths must receive the same bounded acknowledgement. */
export function validAgentReceipt(
  operation: string,
  itemId: string | undefined,
  value: unknown,
  action?: string,
  specJson?: string,
): boolean {
  if (operation === 'create_entries') {
    const saved = entryReceipt.safeParse(value);
    const entries = specJson && parseObject(specJson)?.entries;
    if (!saved.success || !Array.isArray(entries)) return false;
    const { created } = saved.data;
    return (
      created.length === entries.length &&
      created.every((row, i) => row.index === i) &&
      new Set(created.map((row) => row.id)).size === created.length
    );
  }
  if (operation === 'run_action' && action === 'CreateAutomation')
    return draftReceipt.safeParse(value).success;
  if (!['add_view', 'update_view', 'remove_view', 'set_properties'].includes(operation))
    return true;
  const saved = receipt.safeParse(value);
  return saved.success && saved.data.operation === operation && saved.data.itemId === itemId;
}

/** A missing or ambiguous title lookup is not evidence of absence. */
export function matchesVisibleRows(
  read: unknown,
  container: string,
  expected: readonly string[],
): boolean {
  if (
    !isRecord(read) ||
    read.appliedViewRules !== true ||
    read.truncated !== false ||
    !Array.isArray(read.results) ||
    read.totalCount !== expected.length ||
    read.results.length !== expected.length
  )
    return false;
  const remaining = new Set(expected);
  return (
    remaining.size === expected.length &&
    read.results.every(
      (row: unknown) =>
        isRecord(row) &&
        row.containerId === container &&
        typeof row.id === 'string' &&
        remaining.delete(row.id),
    )
  );
}

// A matching ID in the post-save listing ties the readback to this submission.
// Schedule details are safe in the bounded call response. Actions are checked
// independently against Core, since their contents are withheld from calls.
export function matchesDraftReadback(
  test: ChatCase,
  value: unknown,
  scope: string,
  created: ReadonlySet<string>,
): boolean {
  const expected = test.asserts.find((a) => a.kind === 'routine');
  if (!expected) return true;
  if (!isRecord(value) || !Array.isArray(value.items) || created.size !== 1) return false;
  return value.items.some((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !created.has(entry.id) ||
      entry.name !== expected.name ||
      entry.scopeItemId !== scope ||
      entry.enabled !== false ||
      entry.lastRunAt !== null
    )
      return false;
    const trigger = entry.trigger;
    return (
      isRecord(trigger) &&
      Object.entries(expected.trigger).every(
        ([key, v]) => JSON.stringify(trigger[key]) === JSON.stringify(v),
      )
    );
  });
}

/** Reading a document's source or creating rows does not prove that the new
 * view actually shows the requested data. Check the complete saved result. */
export function matchesConvertedView(test: ChatCase, read: unknown, container: string): boolean {
  const expected = test.asserts.find((a) => a.kind === 'children');
  if (!expected || !test.readScope?.viewName) return true;
  if (
    !isRecord(read) ||
    !isRecord(read.view) ||
    read.view.name !== test.readScope.viewName ||
    read.view.canRender !== true ||
    read.appliedViewRules !== true ||
    read.truncated !== false ||
    read.totalCount !== expected.titles.length ||
    !Array.isArray(read.results) ||
    read.results.length !== expected.titles.length
  )
    return false;
  const remaining = new Set(expected.titles);
  const ids = new Set<string>();
  for (const row of read.results as unknown[]) {
    if (
      !isRecord(row) ||
      row.containerId !== container ||
      typeof row.id !== 'string' ||
      !row.id ||
      ids.has(row.id) ||
      typeof row.title !== 'string' ||
      !remaining.delete(row.title)
    )
      return false;
    ids.add(row.id);
    const title = row.title;
    const fields = row.properties;
    for (const check of test.asserts) {
      if (
        check.kind !== 'child' ||
        check.parent !== expected.parent ||
        !check.values ||
        !new RegExp(check.title, 'i').test(title)
      )
        continue;
      if (
        !isRecord(fields) ||
        !Object.entries(check.values).every(([key, value]) => fields[key] === value)
      )
        return false;
    }
  }
  return remaining.size === 0;
}

const directCount = z.strictObject({
  aggregate: z.strictObject({ function: z.literal('count') }),
  filters: z.tuple([]).optional(),
  descendants: z.literal(false).optional(),
  list: z.literal(false).optional(),
});
const directPage = z.strictObject({
  depth: z.int().min(1).max(3).optional(),
  skip: z.int().nonnegative().default(0),
});
const listed = z.object({
  items: z.array(z.object({ id: z.string().min(1), title: z.string() })).max(200),
  total: z.int().nonnegative().optional(),
  withheldFromPets: z.literal(0).optional(),
  nextSkip: z.int().positive().optional(),
  truncated: z.boolean(),
});

interface BatchEvidence {
  wrote(): void;
  pending(): boolean;
  observe(query: unknown, result: unknown): boolean;
}

// A resume needs the actual existing titles. After the final write a direct
// count suffices, or the agent can walk every page if Core withheld totals.
// Keep row identities only for this case. None are copied to the paid ledger.
export function batchEvidence(test: ChatCase): BatchEvidence | undefined {
  const check = test.asserts.find((a) => a.kind === 'children');
  if (!check || !test.tools.requireSuccessful.includes('list_items')) return undefined;
  const titles = check.titles;
  let expected = check.initialTitles ?? [];
  let afterWrite = false;
  let pending = false;
  let offset = 0;
  const ids = new Set<string>();
  const seen = new Set<string>();
  function reset() {
    offset = 0;
    seen.clear();
    ids.clear();
  }
  function matches(query: unknown, result: unknown): boolean {
    if (!isRecord(result)) return false;
    if (directCount.safeParse(query).success)
      return (
        afterWrite &&
        result.count === titles.length &&
        (result.total === undefined || result.total === titles.length)
      );
    const request = directPage.safeParse(query);
    const page = listed.safeParse(result);
    if (!request.success || !page.success) return false;
    const { items, total, nextSkip, truncated } = page.data;
    if (total !== undefined && total !== expected.length) return false;
    if (request.data.skip === 0) reset();
    if (request.data.skip !== offset) return false;
    for (const row of items) {
      if (!expected.includes(row.title) || seen.has(row.title) || ids.has(row.id)) return false;
      seen.add(row.title);
      ids.add(row.id);
    }
    if (nextSkip !== undefined) {
      if (
        !truncated ||
        !items.length ||
        nextSkip !== offset + items.length ||
        nextSkip >= expected.length
      )
        return false;
      offset = nextSkip;
      return afterWrite && total === titles.length;
    }
    return !truncated && seen.size === expected.length;
  }
  return {
    wrote() {
      reset();
      expected = titles;
      afterWrite = true;
      pending = true;
    },
    pending: () => pending,
    observe(query: unknown, result: unknown) {
      const verified = matches(query, result);
      if (verified) pending = false;
      return verified;
    },
  };
}

// Grade what a successful tool actually read. Only the resulting boolean is
// kept with the tool trace. Never save arguments, item ids or read results.
export function matchesAgentRead(
  test: ChatCase,
  raw: string,
  result: string,
  item: string | undefined,
  container: string | undefined,
  viewId: string | undefined,
  visibleRows?: readonly string[],
  createdRules: ReadonlySet<string> = new Set(),
  batch = batchEvidence(test),
): boolean {
  if (test.fixture !== 'agent') return true;
  const call = parseWorkspaceCall(raw);
  if (!call) return false;
  switch (call.operation) {
    case 'read_structure':
      return !!container && call.itemId === container;
    case 'read_view': {
      const read = parseObject(result);
      if (!container || call.itemId !== container || !read || !isRecord(read.view)) return false;
      const query = parseObject(call.query);
      const actualId = query?.viewId;
      if (!actualId || actualId !== read.view.id || (viewId && viewId !== actualId)) return false;
      // A view created or renamed during the turn is known by its requested
      // final name. An edit of an existing row needs its original view ID.
      const finalName = test.readScope?.viewName ?? test.linkView?.name;
      if (finalName && read.view.name !== finalName) return false;
      if (
        test.readScope?.visibleRows &&
        (query.rowId ||
          query.rowTitle ||
          !visibleRows ||
          !matchesVisibleRows(read, container, visibleRows))
      )
        return false;
      if (!matchesConvertedView(test, read, container)) return false;
      if (!test.requireViewTarget && !test.readScope?.row) return true;
      return (
        (!test.requireViewTarget || !!viewId) &&
        !!item &&
        read.appliedViewRules === true &&
        Array.isArray(read.results) &&
        read.results.some(
          (r: unknown) => isRecord(r) && r.id === item && r.containerId === container,
        )
      );
    }
    case 'read_item':
    case 'read_note':
      return !!item && call.itemId === item;
    case 'list_items':
      return (
        !!container &&
        call.parentId === container &&
        (!batch ||
          batch.observe(call.query.trim() ? parseObject(call.query) : {}, parseObject(result)))
      );
    case 'read_calendar': {
      const entries = parseObject(result)?.entries;
      return (
        !!item &&
        Array.isArray(entries) &&
        entries.some((e: unknown) => isRecord(e) && e.itemId === item)
      );
    }
    case 'run_action': {
      if (call.query === 'ListAutomations' && test.asserts.some((a) => a.kind === 'routine'))
        return (
          !!container && matchesDraftReadback(test, parseObject(result), container, createdRules)
        );
      const window = test.availability;
      if (!window || call.query !== 'GetWorkspaceFreeSlots') return true;
      const params = parseObject(call.specJson)?.params;
      const read = parseObject(result);
      const time = test.answerChecks?.all[0];
      const first: unknown = Array.isArray(read?.slots) ? read.slots[0] : undefined;
      return (
        isRecord(params) &&
        params.from === window.date &&
        params.to === window.date &&
        params.dayStart === window.dayStart &&
        params.dayEnd === window.dayEnd &&
        params.breaks === window.breaks &&
        read?.durationMinutes === window.durationMinutes &&
        isRecord(first) &&
        typeof first.start === 'string' &&
        !!time &&
        first.start.slice(0, 16) === window.date + 'T' + time
      );
    }
    default:
      return true;
  }
}

function matchesLocalTime(visible: string, time: string): boolean {
  if (time === '12:00' && /\bnoon\b/i.test(visible)) return true;
  if (time === '00:00' && /\bmidnight\b/i.test(visible)) return true;
  // Accept local 12- and 24-hour readbacks. An offset alone isn't a clock time.
  const clock = /(?<![\d:+−-])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![:\d])(?:\s*([ap])\.?m\.?\b)?/gi;
  for (const [, hours, minutes, seconds, suffix] of visible.matchAll(clock)) {
    if (!hours || !minutes || (seconds && seconds !== '00')) continue;
    let hour = Number(hours);
    if (suffix) {
      if (hour < 1 || hour > 12) continue;
      hour = (hour % 12) + (suffix.toLowerCase() === 'p' ? 12 : 0);
    }
    if (String(hour).padStart(2, '0') + ':' + minutes === time) return true;
  }
  return false;
}

export function agentAnswerMatches(answer: string, expression: string): boolean {
  // Identifiers in a route can contain any digit. A 3 in a UUID is no
  // evidence for a three-point estimate, nor is “Book” a match for “Bo”.
  const visible = answer.replace(/(?:https?:\/\/|\/w\/)[^\s)\]]+/gi, '');
  if (/^\d{2}:\d{2}$/.test(expression)) return matchesLocalTime(visible, expression);
  if (/^\d+$/.test(expression))
    return new RegExp(
      '(?<![\\p{L}\\p{N}]|\\d[.,])' + expression + '(?![\\p{L}\\p{N}]|[.,]\\d)',
      'u',
    ).test(visible);
  if (/^[A-Za-z]+$/.test(expression))
    return new RegExp('\\b' + expression + '\\b', 'i').test(visible);
  return new RegExp(expression, 'i').test(visible);
}
