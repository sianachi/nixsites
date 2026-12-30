import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  callOperation,
  assertAgentAutomation,
  findOperations,
  isHumanOnlyForTokens,
  operationById,
  operationRisk,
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
 * Tools that remove or change who can reach something, or make or end a public link. A hidden tool has no
 * annotations, so run_nix_action asks for the same explicit yes the operationId path does before it runs one.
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
  'delete_automation',
  'run_automation',
  'restore_note_version',
  'replace_file',
  'unlink_calendar',
  'remove_view',
]);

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
    'nix_read_structure',
    'inspect list show saved views ids fields properties schema configuration collection',
  ],
  ['structure_read', 'fields'],
  ['add_item_reference', 'link connect together'],
  ['list_trash', 'contents trashed'],
  [
    'nix_workspace_link',
    'open navigate go take destination background jobs long running ' +
      Object.values(destinationLabels).join(' '),
  ],
  ['nix_read_view', 'open name title find visible filtered row card board event owner owns'],
  [
    'nix_add_view',
    'new create kanban convert document note table sheet board gallery timeline calendar',
  ],
  ['nix_update_view', 'rename saved reorder column sort filter group grouping default mode'],
  ['update_view', 'reorder'],
  ['nix_remove_view', 'drop delete saved'],
  [
    'nix_set_properties',
    'edit update change item row owner status adjust move reschedule calendar event date deadline due meeting appointment reminder remind cancel',
  ],
  ['nix_set_recurrence', 'repeat recurring task schedule'],
  ['nix_create_entries', 'items rows notes import multiple batch continue resume remaining'],
  [
    'nix_find_action',
    'create schedule weekly automation notification routine rule recurring background free time available availability slots',
  ],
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
    return 'nix_update_view';
  if (['show', 'read', 'list'].includes(verb) && target === 'entry' && rest.includes('view'))
    return 'nix_read_view';
  const add = ['add', 'create', 'make'].includes(verb);
  const remove = ['remove', 'delete', 'drop'].includes(verb);
  const attributes = ['filter', 'column', 'grouping', 'sort'];
  if (target === 'view') {
    if (setting && attributes.includes(setting) && (add || remove || verb === 'clear'))
      return 'nix_update_view';
    if (add) return 'nix_add_view';
    if (remove) return 'nix_remove_view';
    if (['change', 'edit', 'move', 'rename', 'set', 'sort', 'group'].includes(verb))
      return 'nix_update_view';
  }
  if (
    attributes.includes(target) &&
    (add || remove || ['clear', 'set', 'change', 'hide'].includes(verb))
  )
    return 'nix_update_view';
  return undefined;
}

// Opening a page, reading its contents and connecting an external calendar
// need different tools. Preserve "to" here because "link to" is navigation.
function pageIntent(query: string, terms: readonly string[]): string | undefined {
  if (
    terms.includes('trash') &&
    !terms.includes('link') &&
    ['see', 'list', 'show', 'read', 'inspect'].includes(terms[0] ?? '')
  )
    return 'list_trash';
  if (terms[0] === 'link' && terms[1] === 'calendar' && !/\blink\s+to\b/i.test(query))
    return 'list_calendar_links';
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
        Number(b.tool.name === intent) - Number(a.tool.name === intent) ||
        b.score - a.score ||
        Number(b.tool.name.startsWith('nix_')) - Number(a.tool.name.startsWith('nix_')),
    )
    .slice(0, limit)
    .map(({ tool }) => tool);
}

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
  const hiddenTools = async (extra: unknown): Promise<Tool[]> => {
    const listed = (await allTools?.({ method: 'tools/list' }, extra)) as { tools: Tool[] };
    return listed.tools.filter((tool) => !CORE_TOOLS.has(tool.name));
  };
  server.registerTool(
    'find_nix_action',
    {
      description:
        'Find shared companion tools by exact name (nix_workspace_link, nix_read_structure, nix_read_view, nix_add_view, nix_update_view, nix_remove_view, nix_set_properties) or by plain-language query (views, canvas, history, ' +
        'members, reminders, automations, files, companions, credentials, anything else). ' +
        'Returns tools (run with run_nix_action tool+arguments) and raw operations (run with operationId).',
      inputSchema: {
        query: z.string().min(1).max(300),
        limit: z.number().int().min(1).max(20).optional(),
      },
    },
    ({ query, limit }, extra) =>
      toolResult(async () => {
        const wanted = limit ?? 8;
        // Tools first, but never all of the room: a raw operation may be the better answer.
        const tools = findTools(query, Math.ceil(wanted / 2), await hiddenTools(extra));
        return {
          tools: tools.map(({ name, description, inputSchema }) => ({
            tool: name,
            description,
            inputSchema,
          })),
          operations: findOperations(
            query,
            wanted - tools.length,
            (entry) => !isHumanOnlyForTokens(entry),
          ).map((entry) => ({
            operationId: entry.id,
            method: entry.method,
            path: entry.path,
            summary: entry.summary,
            detail: entry.detail,
            pathParams: entry.pathParams,
            queryParams: entry.queryParams,
            body: entry.body,
            risk: operationRisk(entry),
          })),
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
        const definition = (await hiddenTools(extra)).find((entry) => entry.name === tool);
        const hint = definition?.annotations;
        const ownConfirm = definition?.inputSchema.properties?.confirm !== undefined;
        const risky =
          CONFIRM_TOOLS.has(tool) || hint?.destructiveHint === true || hint?.openWorldHint === true;
        // A tool with its own confirm argument gets the yes passed through; any other risky tool needs it here.
        // A shared tool always previews without a write on its first call. Its own
        // confirmation binds the credential, reviewed request and current target.
        const previews = ownConfirm && definition.inputSchema.properties?.previewId !== undefined;
        if (risky && !previews && confirm !== true && toolArguments?.confirm !== true)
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
      return { ...listed, tools: listed.tools.filter((tool) => CORE_TOOLS.has(tool.name)) };
    });
  };
}
