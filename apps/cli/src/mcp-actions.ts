import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  callOperation,
  findOperations,
  isHumanOnlyForTokens,
  operationById,
  operationRisk,
} from '@nix/api-client';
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

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
    .map((word) => (word.length > 3 ? word.replace(/ies$/, 'y').replace(/(?<!s)s$/, '') : word));
}

/** Tools matching a plain-language request, best first: a name word counts three times a description word. */
export function findTools(query: string, limit: number, tools: readonly Tool[]): Tool[] {
  const wanted = new Set(words(query));
  const indexed = tools.map((tool) => ({
    tool,
    strong: new Set(words(tool.name)),
    weak: new Set(words(tool.description ?? '')),
  }));
  const rarity = new Map<string, number>();
  for (const { strong, weak } of indexed)
    for (const word of new Set([...strong, ...weak])) rarity.set(word, (rarity.get(word) ?? 0) + 1);
  return indexed
    .map(({ tool, strong, weak }) => {
      let score = 0;
      for (const word of wanted) {
        const weight = Math.log(1 + tools.length / (rarity.get(word) ?? tools.length));
        score += strong.has(word) ? 3 * weight : weak.has(word) ? weight : 0;
      }
      return { tool, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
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
        'Most Nix tools are not listed: find them here by plain-language query (views, canvas, history, ' +
        'members, reminders, templates, automations, files, pets, credentials, anything else). ' +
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
        if (risky && confirm !== true && toolArguments?.confirm !== true)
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
