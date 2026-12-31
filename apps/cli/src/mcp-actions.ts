import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
  type ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  callOperation,
  assertAgentAutomation,
  findOperations,
  isHumanOnlyForTokens,
  operationById,
  operationRisk,
  type OperationEntry,
} from '@nix/api-client';
import { destinationLabels } from '@nix/companion/call-shortcuts';
import { assertGenericGate } from './commands/agent-records.ts';
import { toolResult } from './mcp-support.ts';
import type { McpToolDeps } from './mcp-support.ts';

/** The tools tools/list shows; every other tool is still callable by name and found with find_nix_action. */
export const CORE_TOOLS: ReadonlySet<string> = new Set([
  'list_workspaces',
  'search_items',
  'list_items',
  'get_item',
  'read_note',
  'write_note',
  'edit_note',
  'create_item',
  'set_item_properties',
  'move_item',
  'trash_item',
  'query_items',
  'upload_file',
  'find_nix_action',
  'run_nix_action',
]);

/**
 * Tools that remove something, change who can reach it, or run or change an automation. Each takes its own
 * `confirm: true`, so a direct call needs the same explicit yes the operationId path asks for.
 */
export const CONFIRM_TOOLS: ReadonlySet<string> = new Set([
  'remove_workspace_member',
  'change_workspace_member_role',
  'create_public_link',
  'revoke_public_link',
  'revoke_workspace_invitation',
  'trash_item',
  'leave_workspace',
  'invite_workspace_member',
  'set_workspace_sharing',
  'set_file_version_state',
  'set_item_protection',
  'set_item_expiry',
  'create_automation',
  'update_automation',
  'set_automation_enabled',
  'delete_automation',
  'run_automation',
  'restore_note_version',
  'replace_file',
  'unlink_calendar',
  'remove_view',
  'publish_site',
]);

const READ_NAMES = /^(list|get|read|search|find|query)_/;
const READ_TOOLS: ReadonlySet<string> = new Set([
  'structure_read',
  'blueprint_validate',
  'blueprint_describe',
  'workspace_link',
  'calendar_link_log',
  'watch_chat_note',
  'message_directory',
  'message_status',
  'inbox',
  'pet_run_status',
  'pet_run_result',
  'test_automation',
  'summarize_items',
]);
/** These overwrite what was there. They save in one call, but a client should not call them additive. */
const OVERWRITE_TOOLS: ReadonlySet<string> = new Set([
  'write_note',
  'set_item_schema',
  'run_nix_action',
]);

/** Without these a client must assume any tool may destroy something, and asks the user before a search. */
export function toolHints(name: string): ToolAnnotations {
  if (READ_TOOLS.has(name) || READ_NAMES.test(name))
    return { readOnlyHint: true, openWorldHint: false };
  return {
    readOnlyHint: false,
    destructiveHint: CONFIRM_TOOLS.has(name) || OVERWRITE_TOOLS.has(name),
  };
}

type Handler = (request: unknown, extra: unknown) => Promise<unknown>;

// Keep the object and action in natural requests. Otherwise a term like
// "its" can outweigh "view" merely because few tool descriptions use it.
const fillerWords = new Set(
  'am an and are at be by can do does for from here how in is it its me my of on please the their this to use using what when where which with'.split(
    ' ',
  ),
);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !fillerWords.has(word))
    .map((word) =>
      word.length > 3
        ? word
            .replace(/ies$/, 'y')
            .replace(/(ch|sh|x|ss)es$/, '$1')
            .replace(/(?<![su])s$/, '')
        : word,
    );
}

// An MCP client sees the compact tools/list first. Index the terms people see in
// Nix beside the underlying operation names, without adding tools or authority.
const topics = new Map([
  [
    'structure_read',
    'inspect list show saved views ids fields properties schema configuration collection',
  ],
  ['add_item_reference', 'link connect together'],
  ['list_trash', 'contents trashed'],
  [
    'workspace_link',
    'open navigate go take destination background jobs long running ' +
      Object.values(destinationLabels).join(' '),
  ],
  ['read_view', 'open name title find visible filtered row card board event owner owns'],
  [
    'add_view',
    'new create kanban convert document note table sheet board gallery timeline calendar',
  ],
  ['update_view', 'rename saved reorder column sort filter group grouping default mode'],
  ['remove_view', 'drop delete saved'],
  [
    'set_item_properties',
    'edit update change item row owner status adjust move reschedule calendar event date deadline due meeting appointment reminder remind cancel',
  ],
  ['read_habit', 'show get inspect status progress streak'],
  ['set_habit_status', 'change update pause resume archive restore'],
  ['set_recurrence', 'repeat recurring task schedule'],
  ['create_entries', 'items rows notes import multiple batch continue resume remaining'],
  ['create_automation', 'schedule weekly notification routine recurring background task briefing'],
  ['find_free_time', 'available availability slots open gap meeting when'],
  ['open_daily_note', 'today journal'],
  ['summarize_items', 'how many count total average mean number tally'],
  ['export_items', 'download pdf docx word markdown'],
  ['publish_site', 'website live'],
]);

// Changing a setting and changing the entire view can have the same verb.
// Only prioritize unambiguous objects. Keep ordinary ranking for a row,
// event, person or other object that merely mentions where it appears.
const viewModifiers = new Set(
  'current existing saved new whole filtered only board sheet table calendar gallery list timeline outline'.split(
    ' ',
  ),
);
function viewIntent(terms: readonly string[]): string | undefined {
  const [verb, ...rest] = terms;
  const target = rest.find((word) => !viewModifiers.has(word));
  if (!verb || !target) return undefined;
  const setting = rest[rest.indexOf('view') + 1];
  if (
    (['sort', 'group'].includes(verb) &&
      rest.some((word) => ['board', 'sheet', 'list', 'view'].includes(word))) ||
    (['change', 'switch', 'set'].includes(verb) &&
      rest.includes('view') &&
      target === 'date' &&
      rest.includes('field'))
  )
    return 'update_view';
  if (['show', 'read', 'list'].includes(verb) && target === 'entry' && rest.includes('view'))
    return 'read_view';
  const add = ['add', 'create', 'make'].includes(verb);
  const remove = ['remove', 'delete', 'drop'].includes(verb);
  const attributes = ['filter', 'column', 'grouping', 'sort'];
  if (target === 'view') {
    if (setting && attributes.includes(setting) && (add || remove || verb === 'clear'))
      return 'update_view';
    if (add) return 'add_view';
    if (remove) return 'remove_view';
    if (['change', 'edit', 'move', 'rename', 'set', 'sort', 'group'].includes(verb))
      return 'update_view';
  }
  if (
    attributes.includes(target) &&
    (add || remove || ['clear', 'set', 'change', 'hide'].includes(verb))
  )
    return 'update_view';
  return undefined;
}

// Opening a page, reading its contents and connecting an external calendar
// need different tools. Preserve "to" here because "link to" is navigation.
function pageIntent(query: string, terms: readonly string[]): string | undefined {
  // The page is called Daily notes; one day's note is a different request.
  if (/\bdaily notes\b/i.test(query)) return 'workspace_link';
  if (terms.includes('today') && terms.includes('note')) return 'open_daily_note';
  if (
    terms.includes('trash') &&
    !terms.includes('link') &&
    ['see', 'list', 'show', 'read', 'inspect'].includes(terms[0] ?? '')
  )
    return 'list_trash';
  if (terms[0] === 'link' && terms[1] === 'calendar')
    return /\blink\s+to\b/i.test(query) ? 'workspace_link' : 'list_calendar_links';
  return undefined;
}

/** A name or topic word counts three times a description word. */
export function findTools(query: string, limit: number, tools: readonly Tool[]): Tool[] {
  const terms = words(query);
  const wanted = new Set(terms);
  const exact = query.trim().toLowerCase();
  const intent = tools.some((tool) => tool.name === exact)
    ? exact
    : (viewIntent(terms) ?? pageIntent(query, terms));
  const indexed = tools.map((tool) => ({
    tool,
    strong: new Set(words(tool.name + ' ' + (topics.get(tool.name) ?? ''))),
    weak: new Set(words(tool.description ?? '')),
  }));
  const rarity = new Map<string, number>();
  for (const { strong, weak } of indexed)
    for (const word of new Set([...strong, ...weak])) rarity.set(word, (rarity.get(word) ?? 0) + 1);
  return indexed
    .map(({ tool, strong, weak }) => {
      let score = tool.name === exact ? 1000 : 0;
      for (const word of wanted) {
        // A leading verb distinguishes "remove a board view" from "add a board view".
        const weight =
          (word === terms[0] ? 1.5 : 1) *
          Math.log(1 + tools.length / (rarity.get(word) ?? tools.length));
        score += strong.has(word) ? 3 * weight : weak.has(word) ? weight : 0;
      }
      return { tool, score };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        Number(b.tool.name === intent) - Number(a.tool.name === intent) || b.score - a.score,
    )
    .slice(0, limit)
    .map(({ tool }) => tool);
}

const snakeCase = (id: string): string =>
  id.replace(/(?<=[a-z0-9])[A-Z]/g, (letter) => '_' + letter).toLowerCase();
const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text;

/**
 * Registers find_nix_action and run_nix_action. Returns a function to call after every other tool is
 * registered: it limits tools/list to {@link CORE_TOOLS}. The rest stay callable, so nothing breaks.
 */
export function registerActionTools(server: McpServer, { session }: McpToolDeps): () => void {
  // The SDK keeps its own tools/list and tools/call handlers here; reusing them keeps every
  // schema, annotation and validation exactly as a direct call would see it.
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, Handler> })
    ._requestHandlers;
  let allTools: Handler | undefined;
  // Listed tools too: when one is the best answer, leaving it out would suggest a worse one.
  const everyTool = async (extra: unknown): Promise<Tool[]> =>
    ((await allTools?.({ method: 'tools/list' }, extra)) as { tools: Tool[] }).tools;
  const findable = async (extra: unknown): Promise<Tool[]> =>
    (await everyTool(extra)).filter((tool) => !tool.name.endsWith('_nix_action'));
  server.registerTool(
    'find_nix_action',
    {
      description:
        'Find tools by exact name (structure_read, read_view, add_view, update_view, create_entries, workspace_link) or by plain-language query (views, canvas, history, ' +
        'members, reminders, automations, files, companions, credentials, anything else). ' +
        'Returns tools (run with run_nix_action tool+arguments) and raw operations (run with operationId). ' +
        'The best match comes with its input; find another one by its exact name to see its input.',
      inputSchema: {
        query: z.string().min(1).max(300),
        limit: z.number().int().min(1).max(20).optional(),
      },
    },
    ({ query, limit }, extra) =>
      toolResult(async () => {
        const wanted = limit ?? 8;
        const all = await findable(extra);
        const tool = ({ name, description, inputSchema }: Tool) => ({
          tool: name,
          readOnlyHint: toolHints(name).readOnlyHint,
          description,
          inputSchema,
        });
        const operation = (entry: OperationEntry) => ({
          operationId: entry.id,
          method: entry.method,
          path: entry.path,
          summary: entry.summary,
          detail: entry.detail,
          pathParams: entry.pathParams,
          queryParams: entry.queryParams,
          body: entry.body,
          risk: operationRisk(entry),
        });
        // A name is a lookup, so answer with that one thing.
        const name = query
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, '_');
        const named = all.find((entry) => entry.name === name);
        if (named) return { tools: [tool(named)], operations: [] };
        const known = operationById(query.trim());
        if (known && !isHumanOnlyForTokens(known))
          return { tools: [], operations: [operation(known)] };
        // Tools first, but never all of the room: a raw operation may be the better answer.
        const tools = findTools(query, Math.ceil(wanted / 2), all);
        const names = new Set(all.map((entry) => entry.name));
        const operations = findOperations(
          query,
          wanted - tools.length,
          (entry) => !isHumanOnlyForTokens(entry) && !names.has(snakeCase(entry.id)),
        );
        return {
          // Only the best match carries its input: the rest are choices, and their schemas are long.
          tools: tools.map((entry, index) =>
            index === 0
              ? tool(entry)
              : {
                  tool: entry.name,
                  readOnlyHint: toolHints(entry.name).readOnlyHint,
                  description: firstSentence(entry.description ?? ''),
                },
          ),
          operations: operations.map((entry, index) =>
            index === 0 && tools.length === 0
              ? operation(entry)
              : { operationId: entry.id, summary: entry.summary, risk: operationRisk(entry) },
          ),
          hint: 'For the input of a match shown without one, find it again by its exact name.',
        };
      }),
  );
  server.registerTool(
    'run_nix_action',
    {
      description:
        'Run what find_nix_action found: a tool (tool + arguments) or an operation (operationId). Core ' +
        'enforces your permissions, locks and access scopes. An operation with a risk (irreversible, ' +
        'access, public) changes things that are hard to undo or who can see them: confirm with the user, then pass confirm: true.',
      inputSchema: {
        tool: z.string().min(1).max(100).optional(),
        arguments: z.record(z.string(), z.unknown()).optional(),
        operationId: z.string().min(1).max(100).optional(),
        path: z.record(z.string(), z.string()).optional(),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
        body: z.unknown().optional(),
        confirm: z.boolean().optional(),
      },
    },
    async ({ tool, arguments: toolArguments, operationId, path, query, body, confirm }, extra) => {
      if ((tool === undefined) === (operationId === undefined))
        return toolResult(() => Promise.reject(new Error('Pass either tool or operationId.')));
      if (tool !== undefined) {
        if (tool === 'run_nix_action' || tool === 'find_nix_action')
          return toolResult(() => Promise.reject(new Error(`Call ${tool} directly.`)));
        const definition = (await findable(extra)).find((entry) => entry.name === tool);
        const ownConfirm = definition?.inputSchema.properties?.confirm !== undefined;
        if (CONFIRM_TOOLS.has(tool) && confirm !== true && toolArguments?.confirm !== true)
          return toolResult(() =>
            Promise.reject(
              new Error(
                `${tool} changes or removes something hard to undo, or who can see it; confirm with the user, then call again with confirm: true.`,
              ),
            ),
          );
        const forwarded =
          ownConfirm && confirm === true
            ? { confirm: true, ...toolArguments }
            : (toolArguments ?? {});
        // The same path a direct call takes, so the tool's own validation and guards apply.
        const call = handlers.get('tools/call');
        return (await call?.(
          { method: 'tools/call', params: { name: tool, arguments: forwarded } },
          extra,
        )) as CallToolResult;
      }
      return toolResult(async () => {
        if (operationId === undefined) throw new Error('Pass either tool or operationId.');
        const entry = operationById(operationId);
        if (entry === undefined) throw new Error(`There is no Nix operation '${operationId}'.`);
        if (isHumanOnlyForTokens(entry))
          throw new Error(
            `${operationId} manages credentials, grants or approvals, or steers a chat; do this yourself in Nix.`,
          );
        const risk = operationRisk(entry);
        // Same rule as the typed member and invitation tools: risky changes need an explicit yes.
        if (risk !== undefined && confirm !== true)
          throw new Error(
            `${operationId} is ${risk === 'irreversible' ? 'irreversible' : risk === 'access' ? 'an access change' : 'a public change'}; confirm with the user, then call again with confirm: true.`,
          );
        const current = await session();
        // Mistake guard only: nixctl api and raw REST are not covered; Core enforces the workspace switches.
        assertGenericGate(current, operationId, body);
        assertAgentAutomation(operationId, body);
        const result = await callOperation(current.client, operationId, {
          path,
          query,
          body,
        });
        return risk === undefined ? { result } : { risk, result };
      });
    },
  );
  return () => {
    allTools = handlers.get('tools/list');
    const listAll = allTools;
    server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
      const listed = (await listAll?.(request, extra)) as { tools: Tool[] };
      return {
        ...listed,
        tools: listed.tools
          .filter((tool) => CORE_TOOLS.has(tool.name))
          .map((tool) => ({ ...tool, annotations: toolHints(tool.name) })),
      };
    });
  };
}
