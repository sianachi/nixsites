import { workspaceToolSchema } from '@nix/companion/tool-args';
import { z } from 'zod';

import { isRecord, jsonDepth, parseObject } from '../shared/util.ts';
import { operationFromToolName, toolNamesChat, type DynamicTool } from '../tools/catalog.ts';
import { flattenToolCall, toolIdentity, validateToolArguments } from '../tools/flatten.ts';
import { noteScopeToolRefusal, workspaceToolsForRequest } from '../tools/scope.ts';

const MAX_ARGUMENTS = 65_536;
// Flattened calls use the same executor limit as typed chat.
const MAX_FLAT_ARGUMENTS = 40_000;
const MAX_ARGUMENT_DEPTH = 64;

const actions = [
  'navigate',
  'current_item',
  'open_item',
  'click',
  'highlight',
  'create_note',
  'add_task',
  'remember',
  'review_in_chat',
] as const;
const destinations = [
  'home',
  'my-day',
  'daily',
  'calendar',
  'habits',
  'graph',
  'bookmarks',
  'chats',
  'settings',
  'attachments',
  'none',
] as const;
const assistArguments = z.strictObject({
  action: z.enum(actions),
  destination: z.enum(destinations),
  title: z.string().trim().max(240),
  text: z.string().trim().max(6000),
});
const shortcut = {
  type: 'function' as const,
  name: 'nix_assist',
  strict: true,
  description:
    'For current_item use destination none and empty title and text to get the current item identity. For click use destination none, the visible control label as title and only a dropdown option as text. For open_item use destination none, the spoken item title (empty for the current item) and optional saved view name or kind as text. For navigation only, never for creating views. Prefer the specific workspace tools for changes. Use review_in_chat only for a chat draft with destination none and empty title and text. It does not execute work.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'destination', 'title', 'text'],
    properties: {
      action: { type: 'string', enum: actions },
      destination: { type: 'string', enum: destinations },
      title: {
        type: 'string',
        description: 'Control label for click, or item, note or task title. Otherwise empty.',
      },
      text: {
        type: 'string',
        description:
          'Option for click (e.g. Month for Calendar period), view for open_item, note body, verbatim personal fact the caller asked to remember, or ISO YYYY-MM-DD due date for add_task. Otherwise empty.',
      },
    },
  },
};

interface LiveTool {
  type: 'function';
  name: string;
  description: string;
  strict: boolean;
  parameters: Record<string, unknown>;
}

export interface LiveCallScope {
  readonly workspaceAccess: boolean;
  readonly rootItemId: string;
  readonly readOnly: boolean;
}

function shortcutsFor(scope: LiveCallScope): readonly (typeof actions)[number][] {
  return actions.filter((action) => {
    if (action === 'current_item') return scope.workspaceAccess;
    if (action === 'open_item' || action === 'click')
      return scope.workspaceAccess && scope.rootItemId === '';
    if (action === 'remember') return !scope.readOnly;
    if (action === 'navigate' || action === 'highlight') return scope.rootItemId === '';
    return scope.workspaceAccess && !scope.readOnly;
  });
}

let memoryTool: DynamicTool | undefined;

/** Responses non-strict mode preserves the chat declarations' optional fields and flexible
 * nested tool shapes. Workspace-off calls retain only navigation and staged memory. */
export function liveCallTools(scope: LiveCallScope): readonly LiveTool[] {
  const allowedShortcuts = shortcutsFor(scope);
  const workspace = scope.workspaceAccess
    ? workspaceToolsForRequest({ conversationItemId: '', ...scope })
    : [];
  const definitions: LiveTool[] = workspace
    .filter(({ name }) => {
      if (name === 'nix_remember') return false;
      return (
        !scope.readOnly ||
        toolIdentity(JSON.stringify({ operation: operationFromToolName(name) })).readOnly
      );
    })
    .map(({ type, name, description, inputSchema }) => ({
      type,
      name,
      description,
      strict: false,
      parameters: inputSchema,
    }));

  if (!scope.readOnly) {
    memoryTool ??= workspaceToolsForRequest({
      conversationItemId: '',
      rootItemId: '',
      readOnly: false,
    }).find(({ name }) => name === 'nix_remember');
    if (memoryTool !== undefined) {
      definitions.push({
        type: memoryTool.type,
        name: memoryTool.name,
        description:
          'Stage a short personal fact the caller explicitly asks to remember. Use their own words.',
        strict: false,
        parameters: memoryTool.inputSchema,
      });
    }
  }
  if (allowedShortcuts.length > 0) {
    definitions.unshift({
      ...shortcut,
      parameters: {
        ...shortcut.parameters,
        properties: {
          ...shortcut.parameters.properties,
          action: { type: 'string', enum: allowedShortcuts },
        },
      },
    });
  }
  return definitions;
}

export function isLiveCallTool(name: string): boolean {
  return name === shortcut.name || toolNamesChat().has(name);
}

function hasNullByte(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\0');
  if (Array.isArray(value)) return value.some(hasNullByte);
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, child]) => key.includes('\0') || hasNullByte(child));
}

function hasUnsafeEncodedObject(value: string): boolean {
  if (!value.trimStart().startsWith('{')) return false;
  return jsonDepth(value) > MAX_ARGUMENT_DEPTH || hasNullByte(parseObject(value));
}

/** Return only the wire shape understood by browser review. No tool executes in this process. */
export function liveCallToolArguments(
  name: string,
  raw: string,
  scope: LiveCallScope,
): { arguments: string; stagedMemory: boolean } | undefined {
  if (raw.length > MAX_ARGUMENTS || jsonDepth(raw) > MAX_ARGUMENT_DEPTH) return undefined;
  const args = parseObject(raw);
  if (args === undefined || hasNullByte(args)) return undefined;

  if (name === shortcut.name) {
    const action = assistArguments.safeParse(args);
    if (
      !action.success ||
      !shortcutsFor(scope).includes(action.data.action) ||
      (action.data.action === 'click' &&
        (action.data.destination !== 'none' ||
          !action.data.title ||
          action.data.text.length > 240)) ||
      (action.data.action === 'open_item' &&
        (action.data.destination !== 'none' ||
          (!action.data.title && !action.data.text) ||
          action.data.text.length > 240)) ||
      ((action.data.action === 'current_item' || action.data.action === 'review_in_chat') &&
        (action.data.destination !== 'none' ||
          action.data.title !== '' ||
          action.data.text !== '')) ||
      (action.data.action === 'remember' &&
        validateToolArguments(
          JSON.stringify({ operation: 'remember', markdown: action.data.text }),
        ) !== '') ||
      (action.data.action === 'add_task' &&
        action.data.text !== '' &&
        !z.iso.date().safeParse(action.data.text).success)
    ) {
      return undefined;
    }
    return {
      arguments: JSON.stringify(action.data),
      stagedMemory: action.data.action === 'remember',
    };
  }

  if (!scope.workspaceAccess && name !== 'nix_remember') return undefined;
  try {
    const { flat } = flattenToolCall(name, args);
    if (
      flat === undefined ||
      flat.length > MAX_FLAT_ARGUMENTS ||
      validateToolArguments(flat) !== ''
    )
      return undefined;
    const validated = workspaceToolSchema.safeParse(parseObject(flat));
    if (!validated.success) return undefined;
    const { operation, markdown, specJson, propertiesJson, query } = validated.data;
    if ([specJson, propertiesJson, query].some(hasUnsafeEncodedObject)) return undefined;
    if (operation === 'remember') {
      if (scope.readOnly) return undefined;
      return {
        arguments: JSON.stringify({
          action: 'remember',
          destination: 'none',
          title: '',
          text: markdown.trim(),
        }),
        stagedMemory: true,
      };
    }
    if (scope.readOnly && !toolIdentity(flat).readOnly) return undefined;
    if (noteScopeToolRefusal({ conversationItemId: '', sourceWorkspaceIds: [], ...scope }, flat))
      return undefined;
    return { arguments: flat, stagedMemory: false };
  } catch {
    // A non-strict tool can return an embedded JSON string too deep for the shared flattener.
    return undefined;
  }
}
