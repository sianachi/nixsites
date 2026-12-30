import type { PetToolCall } from '@nix/api-client';
import {
  READ_ONLY_OPERATIONS,
  workspaceToolSchema,
  type WorkspaceToolArgs,
} from '@nix/companion/tool-args';
import {
  CHANGES_REQUESTED,
  DECLINED_BY_USER,
  REQUESTING_CHANGES,
  revisionFeedback,
} from './receipts';

/** The base (infinitive), progressive and past forms of one read's sentence
 * (UX fix U3): "Search for "x"?" while pending, "Searching for "x"" while running, "Searched for
 * "x"" once done. `base` also backs the declined/failed forms - see `describeReadSentence`. */
interface ReadPhrase {
  base: string;
  progressive: string;
  past: string;
}

function readPhrase(args: WorkspaceToolArgs): ReadPhrase {
  switch (args.operation) {
    case 'list_items':
      return { base: 'List items', progressive: 'Listing items', past: 'Listed items' };
    case 'search': {
      const target = args.query ? `for "${args.query}"` : 'the workspace';
      return {
        base: `Search ${target}`,
        progressive: `Searching ${target}`,
        past: `Searched ${target}`,
      };
    }
    case 'read_item':
      return { base: 'Read an item', progressive: 'Reading an item', past: 'Read an item' };
    case 'read_note':
      return { base: 'Read a note', progressive: 'Reading a note', past: 'Read a note' };
    case 'search_note':
      return {
        base: `Search a note for "${args.query}"`,
        progressive: `Searching a note for "${args.query}"`,
        past: `Searched a note for "${args.query}"`,
      };
    case 'read_view':
      return { base: 'Read a view', progressive: 'Reading a view', past: 'Read a view' };
    case 'read_canvas':
      return { base: 'Read a canvas', progressive: 'Reading a canvas', past: 'Read a canvas' };
    case 'look':
      return {
        base: 'Look at a canvas',
        progressive: 'Looking at a canvas',
        past: 'Looked at a canvas',
      };
    case 'remember':
      return {
        base: `Remember: ${args.markdown}`,
        progressive: `Remembering: ${args.markdown}`,
        past: `Remembered: ${args.markdown} (Settings > AI > Memory)`,
      };
    case 'workspace_link':
      return {
        base: 'Find a workspace link',
        progressive: 'Finding a workspace link',
        past: 'Found a workspace link',
      };
    case 'find_action': {
      const target = `an action for "${args.query}"`;
      return {
        base: `Look for ${target}`,
        progressive: `Looking for ${target}`,
        past: `Looked for ${target}`,
      };
    }
    case 'run_action':
      return {
        base: `Run ${args.query}`,
        progressive: `Running ${args.query}`,
        past: `Ran ${args.query}`,
      };
    case 'web_search': {
      const target = `the web for "${args.query}"`;
      return {
        base: `Search ${target}`,
        progressive: `Searching ${target}`,
        past: `Searched ${target}`,
      };
    }
    case 'web_read': {
      const target = args.query;
      return {
        base: `Read the page ${target}`,
        progressive: `Reading the page ${target}`,
        past: `Read the page ${target}`,
      };
    }
    case 'read_structure':
      return {
        base: "Read an item's structure",
        progressive: "Reading an item's structure",
        past: "Read an item's structure",
      };
    case 'read_calendar': {
      const range = calendarRangeLabel(args.specJson);
      return {
        base: `Read the calendar${range}`,
        progressive: `Reading the calendar${range}`,
        past: `Read the calendar${range}`,
      };
    }
    default:
      return {
        base: 'Run a read-only request',
        progressive: 'Running a read-only request',
        past: 'Ran a read-only request',
      };
  }
}

export function readRequestHeadline(args: WorkspaceToolArgs): string {
  return readPhrase(args).base;
}

/** " from 2026-10-05 to 2026-10-11" for a calendar read's sentence, or nothing when its range
 * cannot be read (the read itself then refuses with the reason). */
function calendarRangeLabel(specJson: string): string {
  try {
    const range = JSON.parse(specJson) as { from?: unknown; to?: unknown };
    return typeof range.from === 'string' && typeof range.to === 'string'
      ? ` from ${range.from} to ${range.to}`
      : '';
  } catch {
    return '';
  }
}

function lowerFirst(text: string): string {
  return text.length ? `${text[0]?.toLowerCase() ?? ''}${text.slice(1)}` : text;
}

/** The one-line sentence a read is announced by, shaped by its status (UX
 * fix U3): a question while it waits for approval, present-progressive while it runs, past tense
 * once it is done, and "Didn't"/"Couldn't" once it is declined or failed - the same five-way
 * pattern for every read operation. */
/** The count of rows in a read's JSON result ("6 results"), or nothing when it has no list. */
function resultCount(result: string): string {
  try {
    const value: unknown = JSON.parse(result);
    const list = Array.isArray(value)
      ? value
      : Object.values((value ?? {}) as Record<string, unknown>).find(Array.isArray);
    return Array.isArray(list)
      ? `, ${String(list.length)} ${list.length === 1 ? 'result' : 'results'}`
      : '';
  } catch {
    return '';
  }
}

/** What the pet is doing now, for the one status line while it works. */
export function workingSentence(tool: PetToolCall | undefined): string {
  if (tool === undefined) return 'Thinking…';
  try {
    const parsed = workspaceToolSchema.safeParse(JSON.parse(tool.arguments));
    if (parsed.success && READ_ONLY_OPERATIONS.has(parsed.data.operation))
      return `${readPhrase(parsed.data).progressive}…`;
  } catch {
    // An unreadable request falls through to the general line.
  }
  return 'Working on a change…';
}

export function describeReadSentence(
  tool: PetToolCall,
  args: WorkspaceToolArgs,
  autoRun: boolean,
): string {
  const phrase = readPhrase(args);
  if (tool.status === 'pending') {
    // An auto-run read is never actually waiting on the owner, even while the server has not
    // yet turned its status to "claimed" - see `readStatusText`'s own note on the same race.
    return autoRun ? phrase.progressive : `${phrase.base}?`;
  }
  if (tool.status === 'claimed') return phrase.progressive;
  if (tool.status === 'completed') {
    const count = ['search', 'list_items', 'search_note'].includes(args.operation)
      ? resultCount(tool.result)
      : '';
    return `${phrase.past}${count}`;
  }
  if (tool.status === 'failed' && revisionFeedback(tool.result) !== undefined) return phrase.base;
  if (tool.status === 'failed' && tool.result === DECLINED_BY_USER)
    return `Didn't ${lowerFirst(phrase.base)}`;
  return `Couldn't ${lowerFirst(phrase.base)}`;
}

export function readStatusText(
  tool: PetToolCall,
  autoRun: boolean,
  submitted: string | undefined,
): string {
  if (tool.status === 'pending') {
    // An auto-run keeps its own running label even once its (identical, internal) submission
    // receipt exists - that receipt is bookkeeping against a repeat prompt, not something the
    // owner asked for, so it never gets to say so on their behalf.
    if (autoRun) return 'Running…';
    if (submitted) return submitted;
    return 'Waiting for your approval';
  }
  if (tool.status === 'claimed')
    return submitted === REQUESTING_CHANGES || submitted === CHANGES_REQUESTED
      ? submitted
      : 'Running…';
  if (tool.status === 'completed') return 'Done';
  if (tool.status === 'failed') {
    if (revisionFeedback(tool.result) !== undefined) return CHANGES_REQUESTED;
    return tool.result === DECLINED_BY_USER ? 'Declined' : 'Failed';
  }
  return 'Stopped';
}
