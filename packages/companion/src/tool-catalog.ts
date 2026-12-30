import { buildPetTools } from '@nix/structure-spec';
import { isRecord } from './tool-json.js';

/** One typed nix_<operation> function tool, as `dynamicTools` in `thread/start` needs it. */
export interface DynamicTool {
  type: 'function';
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const tools = buildPetTools().map((tool) => ({
  type: 'function' as const,
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema,
}));

const names = new Set(tools.map((tool) => tool.name));
export const toolNamesChat = (): ReadonlySet<string> => names;
/** The typed per-operation tools as fresh objects (callers may mutate their schemas). */
export function workspaceTools(): DynamicTool[] {
  return structuredClone(tools);
}

export function toolSchema(tool: DynamicTool): {
  properties: Record<string, unknown>;
  required: unknown[];
} {
  const properties = tool.inputSchema.properties;
  if (!isRecord(properties)) throw new Error(`${tool.name} has no properties`);
  const required = Array.isArray(tool.inputSchema.required)
    ? (tool.inputSchema.required as unknown[])
    : [];
  return { properties, required };
}
