import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { viewTargetSchema } from '@nix/companion/tool-args';
import { workspaceTools } from '@nix/companion/tool-catalog';
import {
  describeToolCall,
  isReadCall,
  loadPreviewContext,
  runWorkspaceTool,
  workspaceToolSchema,
  WorkspaceToolRefusal,
  type WorkspaceToolArgs,
} from '@nix/companion';
import { flattenToolCall, validateToolArguments } from '@nix/companion/tool-wire';
import { isRecord, jsonDepth } from '@nix/companion/tool-json';
import { canShareRead, workspaceWriteReceipt } from '@nix/companion/call-results';
import { locks, NixApiError } from '@nix/api-client';
import { portsFor } from './commands/blueprint.ts';
import { browserOrigin, mcpNames, toolResult, type McpToolDeps } from './mcp-support.ts';

// Positive list: adding a browser, memory, host or provider capability never
// implicitly exposes it through a remote MCP session. An operation MCP already
// has a tool for (get_item, edit_note, update_view and so on) stays off it.
const supported = [
  'read_view',
  'workspace_link',
  'search_note',
  'read_calendar',
  'create_structured',
  'add_view',
  'create_entries',
  'add_fields',
  'edit_fields',
  'edit_form',
  'set_recurrence',
  'complete_task',
] as const satisfies readonly WorkspaceToolArgs['operation'][];

const catalog = new Map(workspaceTools().map((tool) => [tool.name, tool]));
const tools = supported.map((operation) => {
  const tool = catalog.get('nix_' + operation);
  if (!tool) throw new Error(`Unknown shared tool ${operation}`);
  const schema = z.fromJSONSchema(
    JSON.parse(mcpNames(JSON.stringify(tool.inputSchema))) as typeof tool.inputSchema,
  );
  if (!(schema instanceof z.ZodObject)) throw new Error(`Invalid schema for ${operation}`);
  return {
    operation,
    // MCP has no approval card: the caller's token scopes and Core decide.
    description: mcpNames(tool.description)
      .replace(' Shown for approval before it runs.', '')
      .replace('; always requires approval.', '.'),
    schema: schema.extend({ workspaceId: z.uuid() }).strict(),
  };
});

const linkReads = new Set(['workspace_link', 'read_view']);

// Only the executor's own local paths become browser links. Do not scan or
// rewrite note bodies, properties, arbitrary operation results or model text.
function withBrowserLinks(
  origin: string,
  workspaceId: string,
  operation: string,
  result: unknown,
): unknown {
  if (!origin || !linkReads.has(operation) || !isRecord(result)) return result;
  const path = result.href;
  const root = '/w/' + workspaceId;
  if (
    typeof path !== 'string' ||
    !(path === root || path.startsWith(root + '/') || path.startsWith(root + '?'))
  )
    return result;
  const linked = { ...result, url: origin + path };
  if (operation !== 'read_view' || !Array.isArray(result.results)) return linked;
  const results = result.results.map((row: unknown) => {
    if (!isRecord(row) || typeof row.id !== 'string' || row.eventHref !== path + '&event=' + row.id)
      return row;
    return { ...row, eventUrl: origin + row.eventHref };
  });
  return { ...linked, results };
}

const lockedChange =
  'Nothing was changed: a change that involves a locked item is not made here. Ask the user to make it in Nix.';
const protectedRead =
  'The result was not returned: it includes an item that is locked or withheld from companions, or draws on ' +
  'too many items to check. Ask for less, such as one row or a smaller pageSize, or ask the user to open it in Nix.';

/** Says what to read before a retry, so a write that did land is not made twice. */
function uncertain(operation: string, { itemId, parentId }: WorkspaceToolArgs): string {
  const check = operation.startsWith('create_')
    ? `list_items${parentId ? ` with parentId ${parentId}` : ''}`
    : `${/view|field|form/.test(operation) ? 'structure_read' : 'get_item'} with itemId ${itemId}`;
  return `Nix could not confirm whether this was saved. Do not repeat it yet: check with ${check}, then redo only what is missing.`;
}

/** Runs one companion workspace tool in a single call, with its checks and none of its approval cards. */
export async function runSharedTool(
  { session, options }: McpToolDeps,
  operation: (typeof supported)[number] | 'set_properties',
  workspaceId: string,
  input: Record<string, unknown>,
  caller: AbortSignal,
): Promise<unknown> {
  const raw = JSON.stringify(input);
  if (raw.length > 65536 || jsonDepth(raw) > 32 || /\\u0000/i.test(raw))
    throw new Error('Invalid or oversized workspace tool request.');
  const call = flattenToolCall('nix_' + operation, input);
  if (call.flat === undefined) throw new Error(mcpNames(call.reason));
  const refusal = validateToolArguments(call.flat);
  if (refusal || call.flat.length > 40000)
    throw new Error(mcpNames(refusal) || 'Request too large.');
  const args = workspaceToolSchema.parse(JSON.parse(call.flat));
  const write = !isReadCall(operation, args.query);
  const signal = AbortSignal.any([caller, AbortSignal.timeout(90_000)]);
  const current = await session();
  const ports = portsFor(current);
  let fence: string | undefined;
  if (write) {
    const targets = [args.itemId, args.parentId].filter(Boolean);
    if (operation === 'set_properties' && args.specJson)
      targets.push(viewTargetSchema.parse(JSON.parse(args.specJson)).view.containerId);
    for (const id of targets) {
      const lock = await ports.core.query(locks.getItemLock(id), { signal, forceRefresh: true });
      if (lock.locked) throw new Error(`Item ${id} is locked. ${lockedChange}`);
    }
    const context = await loadPreviewContext(ports, workspaceId, args, signal);
    if (context.refusalQuotesLockedContent) throw new Error(lockedChange);
    const { problems } = describeToolCall(args, context);
    if (problems.length) throw new Error(mcpNames(problems.map((p) => p.message).join('; ')));
    // The executor refuses the write if the item changed after these checks.
    fence = context.fingerprint;
  }
  try {
    const result = await runWorkspaceTool(ports, workspaceId, call.flat, signal, {
      boundedVoiceRead: true,
      ...(fence === undefined ? {} : { fence }),
    });
    if (write) {
      const receipt = workspaceWriteReceipt(args, result, false);
      if (!receipt.result || (receipt.outcome !== 'confirmed' && !receipt.progress))
        throw new WorkspaceToolRefusal(uncertain(operation, args));
      return JSON.parse(mcpNames(receipt.result)) as unknown;
    }
    if (
      result.lockedContent ||
      !(await canShareRead(ports.core, workspaceId, args, result, signal))
    )
      throw new WorkspaceToolRefusal(protectedRead);
    return withBrowserLinks(
      browserOrigin(current, options),
      workspaceId,
      operation,
      JSON.parse(result.text),
    );
  } catch (error) {
    if (error instanceof WorkspaceToolRefusal)
      throw new Error(error.lockedContent ? protectedRead : mcpNames(error.message));
    // Core refused it (a scope, a field, a version), so nothing was saved: keep Core's own words.
    const status = error instanceof NixApiError ? error.status : undefined;
    const refused = status !== undefined && status >= 400 && status < 500 && status !== 408;
    if (write && !refused) throw new Error(uncertain(operation, args));
    throw error;
  }
}

export function registerSharedTools(server: McpServer, deps: McpToolDeps): void {
  for (const { operation, description, schema } of tools) {
    server.registerTool(
      operation,
      {
        description:
          description +
          (linkReads.has(operation)
            ? ' url and eventUrl are the full forms of href and eventHref. Use the full links when present.'
            : '') +
          (operation === 'read_calendar' ? ' For free time, use find_free_time.' : ''),
        inputSchema: schema,
      },
      ({ workspaceId, ...input }, extra) =>
        toolResult(() =>
          runSharedTool(deps, operation, z.uuid().parse(workspaceId), input, extra.signal),
        ),
    );
  }
}
