import { createHash, randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { viewTargetSchema } from '@nix/companion/tool-args';
import { workspaceTools } from '@nix/companion/tool-catalog';
import {
  canReadOpaqueWorkspaceData,
  describeToolCall,
  isReadCall,
  loadPreviewContext,
  runWorkspaceTool,
  workspaceToolSchema,
  WorkspaceToolRefusal,
  type WorkspaceToolArgs,
} from '@nix/companion';
import {
  flattenToolCall,
  operationFromToolName,
  validateToolArguments,
} from '@nix/companion/tool-wire';
import { isRecord, jsonDepth } from '@nix/companion/tool-json';
import { canShareRead, workspaceWriteReceipt } from '@nix/companion/call-results';
import { locks } from '@nix/api-client';
import type { Session } from './session.ts';
import { portsFor } from './commands/blueprint.ts';
import { browserOrigin, toolResult, type McpToolDeps } from './mcp-support.ts';

// Positive list: adding a browser, memory, host or provider capability never
// implicitly exposes it through a remote MCP session.
const supported: ReadonlySet<string> = new Set([
  'list_items',
  'search',
  'read_item',
  'read_note',
  'search_note',
  'read_structure',
  'read_view',
  'workspace_link',
  'read_calendar',
  'create_note',
  'append_note',
  'replace_section',
  'replace_passage',
  'rename_item',
  'set_properties',
  'create_structured',
  'add_view',
  'update_view',
  'remove_view',
  'create_entries',
  'add_fields',
  'edit_fields',
  'edit_form',
  'set_recurrence',
  'complete_task',
  'find_action',
  'run_action',
] satisfies WorkspaceToolArgs['operation'][]);

const tools = workspaceTools()
  .filter((tool) => supported.has(operationFromToolName(tool.name)))
  .map((tool) => {
    const schema = z.fromJSONSchema(tool.inputSchema);
    if (!(schema instanceof z.ZodObject)) throw new Error(`Invalid schema for ${tool.name}`);
    return {
      ...tool,
      schema: schema
        .extend({
          workspaceId: z.uuid(),
          confirm: z.boolean().optional(),
          previewId: z.uuid().optional(),
        })
        .strict(),
    };
  });

// Privileged operations keep their existing MCP token and human-only gates.
// This adapter only offers the reviewed subset needed for routines and planning.
const supportedActions = new Set([
  'BatchRecords',
  'UpsertRecord',
  'CreateAutomation',
  'UpdateAutomation',
  'TestAutomation',
  'GetWorkspaceFreeSlots',
  'ListAutomations',
  'GetAutomation',
  'ListAutomationRuns',
]);

// HTTP creates one server per request. Its token provider is stable only for
// the same cached credential. Store no bearer, arguments or preview text.
const pending = new WeakMap<Session['tokens'], Map<string, { digest: string; expires: number }>>();
export function checkSharedReview(
  tokens: Session['tokens'],
  digest: string,
  confirm: boolean,
  id?: string,
  now = Date.now(),
): string | undefined {
  const reviews = pending.get(tokens) ?? new Map<string, { digest: string; expires: number }>();
  for (const [key, review] of reviews) if (review.expires <= now) reviews.delete(key);
  if (!confirm) {
    for (const [key, review] of reviews) if (review.digest === digest) reviews.delete(key);
    if (reviews.size >= 32) reviews.delete(reviews.keys().next().value ?? '');
    const key = randomUUID();
    reviews.set(key, { digest, expires: now + 300000 });
    pending.set(tokens, reviews);
    return key;
  }
  const previous = id ? reviews.get(id) : undefined;
  if (id) reviews.delete(id);
  if (previous?.digest !== digest)
    throw new Error(
      'The preview expired, was already used or no longer matches. Check the saved state before previewing again.',
    );
  return undefined;
}

const linkReads = new Set(['workspace_link', 'read_item', 'read_note', 'read_view']);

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

export function registerSharedTools(server: McpServer, { session, options }: McpToolDeps): void {
  for (const { name, description, schema } of tools) {
    const operation = operationFromToolName(name);
    const read = isReadCall(operation, '');
    server.registerTool(
      name,
      {
        description:
          description +
          (linkReads.has(operation)
            ? ' In MCP, url and eventUrl are the full forms of href and eventHref. Use the full links when present.'
            : '') +
          (read
            ? ''
            : ' For writes, preview first, show the user the change, then repeat with confirm and the returned previewId.'),
        inputSchema: schema,
        annotations: {
          readOnlyHint: read,
          destructiveHint: !read,
          openWorldHint: operation === 'run_action',
        },
      },
      ({ workspaceId: target, confirm, previewId, ...input }, extra) =>
        toolResult(async () => {
          const workspaceId = z.uuid().parse(target);
          const raw = JSON.stringify(input);
          if (raw.length > 65536 || jsonDepth(raw) > 32 || /\\u0000/i.test(raw))
            throw new Error('Invalid or oversized workspace tool request.');
          const call = flattenToolCall(name, input);
          if (call.flat === undefined) throw new Error(call.reason);
          const refusal = validateToolArguments(call.flat);
          if (refusal || call.flat.length > 40000) throw new Error(refusal || 'Request too large.');
          const args = workspaceToolSchema.parse(JSON.parse(call.flat));
          const write = !isReadCall(operation, args.query);
          if (operation === 'run_action' && !supportedActions.has(args.query))
            throw new Error(
              'Use find_nix_action for this operation and follow its approval requirements.',
            );
          const signal = AbortSignal.any([extra.signal, AbortSignal.timeout(90_000)]);
          const current = await session();
          const ports = portsFor(current);
          let fence: string | undefined;
          if (write) {
            if (
              operation === 'run_action' &&
              !(await canReadOpaqueWorkspaceData(ports, workspaceId, signal))
            )
              throw new Error('Cannot verify that this action excludes protected items.');
            const targets = [args.itemId, args.parentId].filter(Boolean);
            if (operation === 'set_properties' && args.specJson)
              targets.push(viewTargetSchema.parse(JSON.parse(args.specJson)).view.containerId);
            for (const id of targets) {
              const lock = await ports.core.query(locks.getItemLock(id), {
                signal,
                forceRefresh: true,
              });
              if (lock.locked) throw new Error('Protected changes cannot be shared.');
            }
            const context = await loadPreviewContext(ports, workspaceId, args, signal);
            if (context.refusalQuotesLockedContent)
              throw new Error('Protected changes cannot be shared.');
            const preview = {
              ...describeToolCall(args, context),
              ...(context.previousProperties && { previousProperties: context.previousProperties }),
            };
            if (preview.problems.length)
              throw new Error(preview.problems.map((p) => p.message).join('; '));
            fence = context.fingerprint;
            // A stale-request check, never a permission grant. Core checks every write.
            const expected = createHash('sha256')
              .update(JSON.stringify([workspaceId, call.flat, fence, preview]))
              .digest('hex');
            const review = checkSharedReview(
              current.tokens,
              expected,
              confirm === true,
              typeof previewId === 'string' ? previewId : undefined,
            );
            if (review)
              return {
                status: 'needs_confirmation',
                previewId: review,
                preview,
                changes:
                  operation === 'set_properties'
                    ? { ...input, properties: JSON.parse(args.propertiesJson) as unknown }
                    : input,
              };
          }
          try {
            const result = await runWorkspaceTool(ports, workspaceId, call.flat, signal, {
              boundedVoiceRead: true,
              ...(fence === undefined ? {} : { fence }),
            });
            if (write) {
              const receipt = workspaceWriteReceipt(args, result, false);
              if (receipt.progress && receipt.result) return JSON.parse(receipt.result) as unknown;
              if (receipt.outcome !== 'confirmed' || !receipt.result)
                throw new WorkspaceToolRefusal(
                  'The outcome is uncertain. Check the saved state before retrying.',
                );
              return JSON.parse(receipt.result) as unknown;
            }
            if (
              result.lockedContent ||
              !(await canShareRead(ports.core, workspaceId, args, result, signal))
            )
              throw new WorkspaceToolRefusal('Protected results cannot be shared.');
            if (operation === 'find_action') {
              const { actions } = z
                .object({ actions: z.array(z.looseObject({ id: z.string() })) })
                .parse(JSON.parse(result.text));
              return {
                actions: actions.filter((action) => supportedActions.has(action.id)),
                hint: 'Use find_nix_action for other operations and their approval requirements.',
              };
            }
            return withBrowserLinks(
              browserOrigin(current, options),
              workspaceId,
              operation,
              JSON.parse(result.text),
            );
          } catch (error) {
            if (error instanceof WorkspaceToolRefusal) {
              if (error.lockedContent) throw new Error('Protected results cannot be shared.');
              throw error;
            }
            if (write)
              throw new Error('The outcome is uncertain. Check the saved state before retrying.');
            throw error;
          }
        }),
    );
  }
}
