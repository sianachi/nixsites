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
}

// A rejected tool can contain arbitrary model text even in the action name.
// Persist a catalog identifier and timing only. Never spread a tool record.
export function agentTrace(tools: readonly ChatToolRecord[]): AgentTraceStep[] {
  return tools.map(({ operation, action, decision, success, ms }) => {
    const name = WORKSPACE_OPERATIONS.find((op) => op === operation) ?? 'unparseable';
    const actionId = name === 'run_action' && action ? operationById(action)?.id : undefined;
    const status = decision === 'declined' ? 'declined' : success ? 'succeeded' : 'failed';
    return { operation: name, ...(actionId ? { action: actionId } : {}), status, ms };
  });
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
      const actualId = parseObject(call.query)?.viewId;
      if (!actualId || actualId !== read.view.id || (viewId && viewId !== actualId)) return false;
      // A view created or renamed during the turn is known by its requested
      // final name. An edit of an existing row needs its original view ID.
      const finalName = test.readScope?.viewName ?? test.linkView?.name;
      if (finalName && read.view.name !== finalName) return false;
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
      return !!container && call.parentId === container;
    case 'read_calendar': {
      const entries = parseObject(result)?.entries;
      return (
        !!item &&
        Array.isArray(entries) &&
        entries.some((e: unknown) => isRecord(e) && e.itemId === item)
      );
    }
    case 'run_action': {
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
