import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { resolveSession } from './commands/shared.ts';
import { toFailure } from './output.ts';
import type { Session } from './session.ts';
import type { WorkspaceMcpOptions } from './mcp.ts';

/** What every `register<Group>Tools` receives: the lazily resolved session and the server options. */
export interface McpToolDeps {
  readonly session: () => Promise<Session>;
  readonly options: WorkspaceMcpOptions;
}

export const identifier = z.uuid();
export const workspaceRole = z.enum(['owner', 'editor', 'commenter', 'viewer']);
export const pageInput = {
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
};

/** Risky tools take this, so a direct call needs the same explicit yes as run_nix_action. */
export const confirmed = z
  .literal(true)
  .describe('Required: pass true only after the user agrees to this change.');

// The companion's names for tools MCP already offers under another name. The rest only lose the prefix.
const mcpToolNames = new Map([
  ['read_structure', 'structure_read'],
  ['read_item', 'get_item'],
  ['search', 'search_items'],
  ['set_properties', 'set_item_properties'],
  ['create_note', 'create_item'],
  ['append_note', 'edit_note with kind append'],
  ['replace_passage', 'edit_note with kind passage'],
  ['replace_section', 'edit_note with kind section'],
  ['find_action', 'find_nix_action'],
  ['run_action', 'run_nix_action'],
]);

/** Shared code words its descriptions and refusals for the companion; these are the names here. */
export function mcpNames(text: string): string {
  return text
    .replace(/\bnix_([a-z]+(?:_[a-z]+)*)/g, (_, name: string) => mcpToolNames.get(name) ?? name)
    .replaceAll('run_action BatchRecords', 'batch_records')
    .replace(
      'This item is unavailable to companions.',
      'This item is withheld from companions in its settings, so this tool cannot use it. Ask the user to do this in Nix.',
    );
}

export const jsonObjectInput = z.record(z.string(), z.unknown());
/** Rule members Core validates; carried as JSON so the grammar lives once, in Core. */
export const ruleDocumentInput = {
  trigger: jsonObjectInput.optional(),
  conditions: z.array(jsonObjectInput).max(5).optional(),
  actions: z.array(jsonObjectInput).min(1).max(5).optional(),
};
export const RULE_GRAMMAR =
  'trigger: {type:"schedule",freq:"daily"|"weekly"|"monthly",interval,time:"HH:mm",weekdays?:["mo".."su"],timeZone?,startDate?} ' +
  '| {type:"date_arrives",key,offsetMinutes?,time?} | {type:"property_changed",key,from?:{value},to?:{value}} ' +
  '| {type:"item_created"|"comment_added"|"file_uploaded"|"message_received"} (the triggering item is the new item, the commented note, the item a file is attached to, the thread root; message_received only for messages to you). ' +
  'conditions (<=5, on the triggering item): {key,op:"equals"|"not_equals"|"is_empty"|"is_not_empty",value?}. ' +
  'actions (1-5): {type:"notify",title,body?} | {type:"set_property",target:"triggering_item"|{itemId},key,value} ' +
  '| {type:"create_item",parent:"triggering_item"|"scope"|{itemId},itemType,title,properties?}. ' +
  'Titles may use {date} and {item.title}.';

/** Resolves the session for a pet tool: the profile's (or `NIX_API_URL`'s) own, never another
 * server. A model-supplied `apiUrl` is only accepted when its origin matches that session. */
export async function petSessionForMcp(
  apiUrl: string | undefined,
  options: WorkspaceMcpOptions,
): Promise<Session> {
  if (options.transport === 'http') {
    return (options.resolve ?? resolveSession)(options.profileName, options.sessionDeps ?? {});
  }
  const session = await (options.resolve ?? resolveSession)(
    options.profileName,
    options.sessionDeps ?? {},
  );
  // The model chooses `apiUrl`; it must never redirect the session's token to another server.
  if (apiUrl && new URL(apiUrl).origin !== new URL(session.endpoints.apiUrl).origin)
    throw new Error(
      'This Nix server does not match the signed-in session. Use the original profile.',
    );
  return session;
}

// In HTTP deployments Core is commonly behind a proxy. Never send its private
// service address to a remote user or infer an origin from forwarded headers.
export function browserOrigin(session: Session, options: WorkspaceMcpOptions): string {
  const target =
    options.publicOrigin ?? (options.transport === 'http' ? undefined : session.endpoints.apiUrl);
  if (!target) return '';
  const url = URL.parse(target);
  return url &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password
    ? url.origin
    : '';
}

export function itemUrl(
  session: Session,
  workspaceId: string,
  itemId: string,
  options: WorkspaceMcpOptions,
): string {
  return `${browserOrigin(session, options)}/w/${workspaceId}?item=${itemId}`;
}

export async function toolResult(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const result = await action();
    // A 204 has no value, and JSON.stringify(undefined) is not text a client accepts.
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result ?? { ok: true }) }],
    };
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          // Core's own words (the problem detail, not only its title), plus how to fix a
          // token-scope refusal - the same text the CLI prints.
          text: error instanceof Error ? toFailure(error).message : 'The Nix operation failed.',
        },
      ],
    };
  }
}
