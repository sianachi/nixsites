/**
 * Every Core operation as data, for the generic "find an action / run an action" tools of the pet,
 * MCP and the CLI. Only operations named in Core's published contract can be called, so this is
 * not a generic `request(method, url)`: the path template, its parameters and the method all come
 * from the catalog, and Core still applies the caller's permissions, locks and token scopes.
 */
import { z } from 'zod';
import type { NixClient } from './client.js';
import { defineCommand, defineQuery } from './endpoints.js';
import { OPERATION_ENTRIES } from './generated/operations.js';
import type { QueryValue } from './http.js';
import { isUuid } from './util.js';

export interface OperationEntry {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly area: string;
  readonly summary: string;
  readonly detail: string;
  readonly pathParams: readonly string[];
  /** Path parameters the contract types as UUIDs; anything else in them is refused. */
  readonly uuidParams: readonly string[];
  readonly queryParams: readonly { name: string; required: boolean; type: unknown }[];
  readonly body?: unknown;
}

export const OPERATIONS: readonly OperationEntry[] = OPERATION_ENTRIES;

const byId = new Map(OPERATIONS.map((entry) => [entry.id, entry]));

export function operationById(id: string): OperationEntry | undefined {
  return byId.get(id);
}

/**
 * Operations an assistant (the pet, or an MCP client) never runs, whatever it is asked. They mint
 * or replace credentials, change the pet's own settings or runtime, steer other chats, grant
 * tenant-wide powers, or stand in for a human approval. A person still does them in the web app
 * or with `nixctl api`. Mirrors Core's interactive-only routes plus the grants above them.
 */
type HumanOnlyRule = readonly [RegExp, 'any' | 'write' | 'delete'];

// Membership, invitations, sharing, final deletes and public links decide who may see or reach
// a workspace: a pet never does them (reads stay open). A person's own token still may, under
// Core's scope rules.
const PET_HUMAN_ONLY: readonly HumanOnlyRule[] = [
  [/^\/api\/v1\/workspaces\/[^/]+\/(invitations|members|sharing)(\/|$)/, 'write'],
  [/^\/api\/v1\/workspaces\/[^/]+\/(leave|recover)$/, 'write'],
  [/^\/api\/v1\/items\/[^/]+\/purge$/, 'write'],
  // Deleting a workspace for good; reading and renaming it stay open.
  [/^\/api\/v1\/workspaces\/[^/]+$/, 'delete'],
  [/^\/api\/v1\/items\/[^/]+(\/views\/[^/]+)?\/public-link$/, 'write'],
];

export const HUMAN_ONLY: readonly HumanOnlyRule[] = [
  [/^\/api\/v1\/items\/[^/]+\/collaboration$/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/access-requests$/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/my-day$/, 'any'],
  [/^\/api\/v1\/me\/changes\/stream$/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/hidden-item-titles$/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/habits$/, 'any'],
  [/^\/api\/v1\/items\/[^/]+\/path$/, 'any'],
  [/^\/api\/v1\/items\/[^/]+\/thread$/, 'any'],
  [/^\/api\/v1\/me\/bootstrap$/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/open$/, 'any'],
  [/^\/api\/v1\/items\/[^/]+\/open$/, 'any'],
  [/^\/api\/v1\/me\/tokens(\/|$)/, 'any'],
  [/^\/api\/v1\/me\/pets(\/|$)/, 'any'],
  [/^\/api\/v1\/me\/push-subscriptions(\/|$)/, 'any'],
  [/^\/api\/v1\/me\/calendar\/connections(\/|$)/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/pet-connections(\/|$)/, 'any'],
  [/^\/api\/v1\/(items|workspaces)\/[^/]+\/pet-runs(\/|$)/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/(pet-plans|pet-sharing)(\/|$)/, 'any'],
  [/^\/api\/v1\/items\/[^/]+\/pet-peers(\/|$)/, 'any'],
  // Approving or dismissing a pet's waiting turn is its owner's decision.
  [/^\/api\/v1\/items\/[^/]+\/pet-turns\/[^/]+\/(approve|dismiss)$/, 'any'],
  [/^\/api\/v1\/me\/(preferences|ui-settings|workspace-arrangement)(\/|$)/, 'write'],
  [/^\/api\/v1\/me\/notifications\/[^/]+\/snooze$/, 'any'],
  [/^\/api\/v1\/conversations\/[^/]+\/(turns|configure|sources|cancel)$/, 'write'],
  [/^\/api\/v1\/workspaces\/[^/]+\/conversations(\/|$)/, 'write'],
  [/^\/api\/v1\/tenant\/admins(\/|$)/, 'any'],
  [/^\/api\/v1\/me\/security(\/|$)/, 'any'],
  [/^\/api\/v1\/tenant\/people(\/|$)/, 'any'],
  [/^\/api\/v1\/tenant\/settings(\/|$)/, 'any'],
  [/^\/api\/v1\/sites\/operators(\/|$)/, 'any'],
  [/\/approval\/(approve|reject)$/, 'any'],
  // Core refuses tokens here too; the policy governs what assistants may approve or publish.
  [/^\/api\/v1\/workspaces\/[^/]+\/agent-policy$/, 'any'],
  // A workspace password is typed by a person: setting, changing or removing it, unlocking with
  // it and joining by it are never run by an assistant, which must not be handed the password.
  [/^\/api\/v1\/workspaces\/[^/]+\/(password|unlock|join)(\/|$)/, 'any'],
  // Item lock passwords and protections are set by a person, for the same reason. Reading whether
  // an item is locked stays open: the companion's lock check fails closed without it.
  [/^\/api\/v1\/items\/[^/]+\/lock(\/|$)/, 'write'],
  [/^\/api\/v1\/items\/[^/]+\/(unlock|protection|pet-protection)(\/|$)/, 'any'],
  // A calendar feed URL is a secret a person hands to their own calendar app, not to a pet.
  [/^\/api\/v1\/workspaces\/[^/]+\/calendar-feed$/, 'any'],
  // A link can point into a workspace the run may not cross; people make links, not assistants.
  [/^\/api\/v1\/workspaces\/[^/]+\/links(\/|$)/, 'any'],
  [/^\/api\/v1\/me\/chat-follow-ups(\/|$)/, 'any'],
  [/^\/api\/v1\/workspaces\/[^/]+\/direct-messages(\/|$)/, 'any'],
  // A group chat names the person's own pets: people make and change them, a pet never does.
  [/^\/api\/v1\/workspaces\/[^/]+\/group-chats$/, 'any'],
  [/^\/api\/v1\/items\/[^/]+\/group-chat$/, 'any'],
  // Skills are instructions a pet follows: people install and enable them, a pet never does (reads stay open).
  [/^\/api\/v1\/me\/skills(\/|$)/, 'write'],
  [/^\/api\/v1\/workspaces\/[^/]+\/skills(\/|$)/, 'write'],
  [/^\/api\/v1\/items\/[^/]+\/skills$/, 'write'],
  ...PET_HUMAN_ONLY,
];

function matches(rules: readonly HumanOnlyRule[], entry: OperationEntry): boolean {
  return rules.some(
    ([pattern, applies]) =>
      pattern.test(entry.path) &&
      (applies === 'any' ||
        (applies === 'delete' ? entry.method === 'DELETE' : entry.method !== 'GET')),
  );
}

/** What a pet never runs. */
export function isHumanOnlyOperation(entry: OperationEntry): boolean {
  return matches(HUMAN_ONLY, entry);
}

/** What an access token or CLI login never runs through MCP: the pet list less `PET_HUMAN_ONLY`. */
export function isHumanOnlyForTokens(entry: OperationEntry): boolean {
  return matches(HUMAN_ONLY, entry) && !matches(PET_HUMAN_ONLY, entry);
}

/** What an approval card should warn about before this operation runs. */
export type OperationRisk = 'irreversible' | 'access' | 'public' | undefined;

/** Writes Core holds to its admin scope: they change access, act later with the caller's authority
 * (automations, calendar links), or move items between workspaces. */
const ACCESS_PATHS =
  /\/(members|invitations|access-requests|sharing|admins|operators|lock|unlock|protection|permissions|roles|recover|leave|archive|restore|automations|move)(\/|$)|^\/api\/v1\/me\/calendar\/links(?!.*\/sync$)|^\/api\/v1\/workspaces\/\{workspaceId\}\/(archive|restore)$/;

export function operationRisk(entry: OperationEntry): OperationRisk {
  if (entry.method === 'GET') return undefined;
  // DeleteItem only moves the item to the trash; every other delete is final.
  if (/^(Purge|Delete|Unpublish)/.test(entry.id) && entry.id !== 'DeleteItem')
    return 'irreversible';
  if (
    /\/(publish|public-link|approval)(\/|$)/.test(entry.path) ||
    entry.path.startsWith('/api/v1/sites')
  )
    return 'public';
  if (ACCESS_PATHS.test(entry.path) && entry.id !== 'RestoreItem') return 'access';
  return undefined;
}

function words(text: string): string[] {
  return (
    text
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 1)
      // Plurals fold onto their singular, so "bookmark" finds the Bookmarks operations.
      .map((word) => (word.length > 3 ? word.replace(/ies$/, 'y').replace(/(?<!s)s$/, '') : word))
  );
}

const indexed = OPERATIONS.map((entry) => ({
  entry,
  strong: new Set([...words(entry.id), ...words(entry.summary), ...words(entry.area)]),
  weak: new Set([...words(entry.path), ...words(entry.detail)]),
}));

/** Rare words decide a match: "bookmark" says more than "note", which half the catalog mentions. */
const rarity = new Map<string, number>();
for (const { strong, weak } of indexed)
  for (const word of new Set([...strong, ...weak])) rarity.set(word, (rarity.get(word) ?? 0) + 1);

/** Operations matching a plain-language request, best first; ties keep catalog order. */
export function findOperations(
  query: string,
  limit = 8,
  include: (entry: OperationEntry) => boolean = () => true,
): OperationEntry[] {
  const wanted = new Set(words(query));
  if (wanted.size === 0) return [];
  return indexed
    .filter(({ entry }) => include(entry))
    .map(({ entry, strong, weak }) => {
      let score = 0;
      for (const word of wanted) {
        const weight = Math.log(1 + OPERATIONS.length / (rarity.get(word) ?? OPERATIONS.length));
        score += strong.has(word) ? 3 * weight : weak.has(word) ? weight : 0;
      }
      return { entry, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

export interface OperationCall {
  readonly path?: Readonly<Record<string, string>> | undefined;
  readonly query?: Readonly<Record<string, QueryValue>> | undefined;
  readonly body?: unknown;
}

export class OperationCallError extends Error {}

/** Core can see the owner's browser session even when a tool supplied the request.
 * Apply this to complete assistant requests, after merging any MCP rule patch. */
export function assertAgentAutomation(operation: string, body: unknown): void {
  if (operation !== 'CreateAutomation' && operation !== 'UpdateAutomation') return;
  const record = z.record(z.string(), z.unknown());
  const check = (value: unknown, names: string[]) => {
    const input = record.safeParse(value);
    if (
      !input.success ||
      Object.keys(input.data).some(
        (key) => names.includes(key.toLowerCase()) && !names.includes(key),
      )
    )
      throw new OperationCallError(
        'Use the exact automation field names before submitting the rule.',
      );
    return input.data;
  };
  const input = operation === 'UpdateAutomation' ? check(body, ['rule']).rule : body;
  const rule = check(input, ['actions', 'enabled']);
  if (rule.actions === undefined) return; // Core validates incomplete rules.
  const actions = z.array(z.object({ type: z.string() })).safeParse(rule.actions);
  if (!actions.success) throw new OperationCallError('Choose a type for each automation action.');
  if (rule.enabled !== false && actions.data.some((action) => action.type === 'start_pet_run'))
    throw new OperationCallError(
      'Save a companion routine as a disabled draft with enabled=false. Only its owner can turn it on in Nix.',
    );
}

/** The request an operation call would send, without sending it. */
export function operationRequest(
  entry: OperationEntry,
  call: OperationCall,
): { method: string; path: string; query: Record<string, QueryValue> } {
  const params = call.path ?? {};
  for (const name of Object.keys(params))
    if (!entry.pathParams.includes(name))
      throw new OperationCallError(`${entry.id} has no path parameter '${name}'.`);
  const path = entry.path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined || value === '')
      throw new OperationCallError(`${entry.id} needs the path parameter '${name}'.`);
    // One path segment, never a traversal: URL parsing would fold "." and ".." into another route.
    if (value === '.' || value === '..' || (entry.uuidParams.includes(name) && !isUuid(value)))
      throw new OperationCallError(`${entry.id}: '${name}' is not a valid ${name}.`);
    return encodeURIComponent(value);
  });
  const query: Record<string, QueryValue> = {};
  for (const [name, value] of Object.entries(call.query ?? {})) {
    if (!entry.queryParams.some((param) => param.name === name))
      throw new OperationCallError(`${entry.id} has no query parameter '${name}'.`);
    query[name] = value;
  }
  for (const param of entry.queryParams)
    if (param.required && query[param.name] === undefined)
      throw new OperationCallError(`${entry.id} needs the query parameter '${param.name}'.`);
  if (call.body !== undefined && entry.body === undefined)
    throw new OperationCallError(`${entry.id} takes no request body.`);
  return { method: entry.method, path, query };
}

/** Runs one catalog operation as the client's caller and returns Core's JSON answer. */
export async function callOperation(
  client: NixClient,
  id: string,
  call: OperationCall,
  signal?: AbortSignal,
): Promise<unknown> {
  const entry = operationById(id);
  if (entry === undefined) throw new OperationCallError(`There is no Nix operation '${id}'.`);
  const request = operationRequest(entry, call);
  const operation = `operations.${entry.id}`;
  if (request.method === 'GET')
    return client.query(
      defineQuery({ operation, path: request.path, query: request.query, schema: z.unknown() }),
      { signal, forceRefresh: true },
    );
  return client.execute(
    defineCommand({
      operation,
      method: request.method as 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      path: request.path,
      query: request.query,
      body: call.body,
      schema: z.unknown(),
      // The catalog does not know which cached reads a call changes, so all of them go stale.
      invalidates: [[]],
    }),
    { signal },
  );
}
