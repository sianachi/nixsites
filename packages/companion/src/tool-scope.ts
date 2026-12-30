import { isReadCall, NOTE_SCOPED_OPERATIONS, withinNoteView } from './tool-args.js';
import { toolSchema, workspaceTools, type DynamicTool } from './tool-catalog.js';
import { flattenToolCall, operationFromToolName } from './tool-wire.js';
import { goJson, isRecord, parseObject, UUID } from './tool-json.js';

const CONVERSATION_READS = new Set([
  'list_items',
  'search',
  'read_item',
  'read_note',
  'search_note',
  'read_structure',
  'read_view',
]);
export const conversationReadOperation = (op: string): boolean => CONVERSATION_READS.has(op);

/** What scope refusal reads of a conversation. */
export interface ScopeState {
  conversationItemId: string;
  sourceWorkspaceIds: string[];
  rootItemId: string;
  readOnly: boolean;
}

/** A saved cross-workspace conversation offers only the read tools, each with a workspaceId. */
export function conversationTools(tools: DynamicTool[]): DynamicTool[] {
  const result: DynamicTool[] = [];
  for (const tool of tools) {
    if (!conversationReadOperation(tool.name.replace(/^nix_/, ''))) continue;
    const { properties, required } = toolSchema(tool);
    properties.workspaceId = {
      type: 'string',
      description: 'A sourceWorkspaceIds UUID; Core rechecks access.',
    };
    tool.inputSchema.required = [...required, 'workspaceId'];
    result.push(tool);
  }
  return result;
}

export function flattenConversationToolCall(
  state: ScopeState,
  tool: string,
  raw: unknown,
): { flat: string; reason: '' } | { flat: undefined; reason: string } {
  if (state.conversationItemId === '') return flattenToolCall(tool, raw);
  if (!isRecord(raw)) return { flat: undefined, reason: 'Tool arguments must be an object.' };
  const { workspaceId, ...rest } = raw;
  if (typeof workspaceId !== 'string' || !UUID.test(workspaceId)) {
    return { flat: undefined, reason: 'workspaceId must be a selected source UUID.' };
  }
  const flattened = flattenToolCall(tool, rest);
  if (flattened.flat === undefined) return { flat: undefined, reason: flattened.reason };
  const result = parseObject(flattened.flat) ?? {};
  result.workspaceId = workspaceId;
  return { flat: goJson(result), reason: '' };
}

export function conversationToolRefusal(state: ScopeState, flat: string): string {
  if (state.conversationItemId === '') return '';
  const args = parseObject(flat);
  const operation = typeof args?.operation === 'string' ? args.operation : '';
  if (!conversationReadOperation(operation))
    return 'Saved conversations allow read-only analysis. No change ran.';
  const workspaceId = typeof args?.workspaceId === 'string' ? args.workspaceId : '';
  if (!state.sourceWorkspaceIds.includes(workspaceId))
    return 'This workspace is outside the selected sources. No action ran.';
  return '';
}

export function noteScopeToolRefusal(state: ScopeState, flat: string): string {
  if (state.rootItemId === '') return '';
  const args = parseObject(flat);
  const operation = typeof args?.operation === 'string' ? args.operation : '';
  if (
    !NOTE_SCOPED_OPERATIONS.has(operation) ||
    !withinNoteView(state.rootItemId, operation, args?.itemId, args?.specJson)
  )
    return 'This operation cannot be limited to this note and its children. No action ran.';
  if (state.readOnly && !isReadCall(operation, args?.query)) {
    return 'This note conversation is read-only. No change ran. Ask the owner to enable approved edits before proposing changes.';
  }
  return '';
}

/** The tools thread/start offers for this request's scope. */
export function workspaceToolsForRequest(
  r: Pick<ScopeState, 'conversationItemId' | 'rootItemId' | 'readOnly'> & {
    workspaceAccess?: boolean;
  },
): DynamicTool[] {
  if (r.workspaceAccess === false) return [];
  const tools = workspaceTools();
  if (r.conversationItemId !== '') return conversationTools(tools);
  if (r.rootItemId === '') return tools;
  return tools.filter((tool) => {
    const operation = operationFromToolName(tool.name);
    return NOTE_SCOPED_OPERATIONS.has(operation) && (!r.readOnly || isReadCall(operation, ''));
  });
}
