import {
  agentGate,
  automations,
  callOperation,
  findOperations,
  isHumanOnlyOperation,
  OperationCallError,
  operationById,
  operationRequest,
  operationRisk,
  petCapability,
  type NixClient,
  type OperationCall,
  type OperationEntry,
  type OperationRisk,
  sites,
  templates,
  workspaces,
} from '@nix/api-client';
import type { Problem } from '@nix/structure-spec';
import { z } from 'zod';
import { READ_ACTIONS, WorkspaceToolRefusal } from './tool-args.js';

/** Path parameters that name an item: each is checked to be in this workspace before a run. */
const ITEM_PARAMS = ['itemId', 'sourceItemId', 'containerItemId'];
const SCOPED_ACTION_PARAMS = ['workspaceId', 'siteId', 'ruleId', 'templateId', ...ITEM_PARAMS];

export function canUseAction(entry: OperationEntry): boolean {
  return (
    !isHumanOnlyOperation(entry) &&
    // Operations the capability file marks human (a final delete, a workspace purge) stay with people.
    petCapability(entry.id)?.mode !== 'human' &&
    entry.id !== 'GetWorkspacePetProtection' &&
    // BeginExport names its item in the body; `confineActionRun` checks body item ids like path ones.
    (entry.id === 'BeginExport' ||
      SCOPED_ACTION_PARAMS.some((param) => entry.path.includes(`{${param}}`)))
  );
}

/** These response shapes are bound to the workspace checked by the caller. */
export function hasWorkspaceResult(run: ActionRun): boolean {
  return [
    ...READ_ACTIONS,
    // POST queries and rule writes: the pet must see their answers, but they still need approval.
    'RunWorkspaceQuery',
    'AggregateWorkspaceQuery',
    'TestAutomation',
    'CreateAutomation',
    'UpdateAutomation',
  ].includes(run.entry.id);
}

export interface ActionRun {
  entry: OperationEntry;
  call: OperationCall;
  risk: OperationRisk;
  /** The items the path names, to check for workspace and lock before the run. */
  itemIds: string[];
  /** Titles of the checked items by id, filled in by `confineActionRun` for the card. */
  titles?: Record<string, string>;
}

/** An object the model may send natively or as JSON text. */
const objectPart = z.preprocess(
  (value): unknown => (typeof value === 'string' ? (JSON.parse(value) as unknown) : value),
  z.record(z.string(), z.unknown()).optional(),
);

const callSchema = z.object({
  path: objectPart.pipe(z.record(z.string(), z.string()).optional()),
  params: objectPart.pipe(
    z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  ),
  body: objectPart,
});

/** Core refuses unattended writes and web reads on an event trigger (they wait on approval cards),
 * and a retry after that refusal tended to drop the pet run or the trigger. Drop them up front. */
function withoutEventUnattended(
  body: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const trigger = body?.trigger as { type?: unknown } | null | undefined;
  if (!body || !Array.isArray(body.actions) || !trigger || trigger.type === 'schedule') return body;
  return {
    ...body,
    actions: body.actions.map((action: unknown) => {
      if ((action as { type?: unknown } | null)?.type !== 'start_pet_run') return action;
      const rest = { ...(action as Record<string, unknown>) };
      delete rest.autoWrites;
      delete rest.webDomains;
      return rest;
    }),
  };
}

/** The action a `run_action` request names and the request it would send, or a refusal the model can
 * act on. `query` carries the action id and `specJson` the path, params and body. */
export function parseActionRun(query: string, specJson: string, workspaceId: string): ActionRun {
  const entry = operationById(query.trim());
  if (entry === undefined)
    throw new WorkspaceToolRefusal(
      `There is no action '${query.trim()}'. Find one with nix_find_action.`,
    );
  if (isHumanOnlyOperation(entry))
    throw new WorkspaceToolRefusal(
      'This changes credentials or the pet’s own settings. The owner does it in Settings; nothing was run.',
      'This is something only you can do, in Settings, so nothing was run.',
    );
  if (!canUseAction(entry))
    throw new WorkspaceToolRefusal(
      'This action is unavailable in pet chat because its workspace scope cannot be checked. Choose a task or use a specific workspace tool.',
    );
  let parts: z.infer<typeof callSchema>;
  try {
    parts = callSchema.parse(specJson.trim() ? JSON.parse(specJson) : {});
  } catch {
    throw new WorkspaceToolRefusal(
      'path and params must be objects of strings, and body an object. Nothing was run.',
    );
  }
  // The conversation's workspace is known, so a missing workspaceId needs no failed round trip.
  if (entry.path.includes('{workspaceId}') && parts.path?.workspaceId === undefined)
    parts = { ...parts, path: { ...parts.path, workspaceId } };
  // An export by a pet lands as a file item in the workspace; nothing leaves as a download link.
  const body =
    entry.id === 'BeginExport' && parts.body !== undefined
      ? { ...parts.body, toFile: true }
      : entry.id === 'CreateAutomation' || entry.id === 'UpdateAutomation'
        ? withoutEventUnattended(parts.body)
        : parts.body;
  const call: OperationCall = { path: parts.path, query: parts.params, body };
  try {
    operationRequest(entry, call);
  } catch (reason) {
    if (reason instanceof OperationCallError) throw new WorkspaceToolRefusal(reason.message);
    throw reason;
  }
  if (parts.path?.workspaceId !== undefined && parts.path.workspaceId !== workspaceId)
    throw new WorkspaceToolRefusal('That workspace is not this conversation’s. Nothing was run.');
  return {
    entry,
    call,
    risk: operationRisk(entry),
    itemIds: ITEM_PARAMS.flatMap((name) => parts.path?.[name] ?? []),
  };
}

/** Keys that name a workspace or items anywhere in the request's query or body. */
const WORKSPACE_KEY = /^(workspaceId|workspaceIds|sourceWorkspaceIds)$/i;
const ITEM_KEY = /(^itemIds?$|ItemIds?$|^parentId$|^afterId$)/i;

function idsUnder(value: unknown, key: RegExp, found: string[] = []): string[] {
  if (Array.isArray(value)) for (const entry of value) idsUnder(entry, key, found);
  else if (value !== null && typeof value === 'object')
    for (const [name, inner] of Object.entries(value)) {
      if (key.test(name))
        for (const id of [inner].flat()) if (typeof id === 'string' && id !== '') found.push(id);
      idsUnder(inner, key, found);
    }
  return found;
}

/**
 * Confines a run to this conversation's workspace before it is previewed or sent. Every workspace
 * named in the path, query or body must be this one. Every item named anywhere goes through the
 * same workspace and lock check as the typed tools. A site, automation or template in the path must
 * belong here too. Ids nested under those (comments, builds) are Core's to scope.
 */
export async function confineActionRun(
  client: NixClient,
  run: ActionRun,
  workspaceId: string,
  check: (itemId: string) => Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  const elsewhere = () =>
    new WorkspaceToolRefusal(
      'That names another workspace than this conversation’s. Nothing was run. To move an item to another workspace, use nix_move_item.',
    );
  for (const id of idsUnder([run.call.query, run.call.body], WORKSPACE_KEY))
    if (id !== workspaceId) throw elsewhere();
  for (const id of new Set([
    ...run.itemIds,
    ...idsUnder([run.call.query, run.call.body], ITEM_KEY),
  ])) {
    const item = await check(id);
    const title = (item as { title?: unknown } | undefined)?.title;
    if (typeof title === 'string') (run.titles ??= {})[id] = title;
  }
  const path = run.call.path ?? {};
  const options = { signal, forceRefresh: true };
  const owners = [
    path.siteId && (await client.query(sites.getSite(path.siteId), options)).workspaceId,
    path.ruleId && (await client.query(automations.get(path.ruleId), options)).workspaceId,
    path.templateId &&
      (await client.query(templates.templateById(path.templateId), options)).workspaceId,
  ];
  if (owners.some((owner) => owner && owner !== workspaceId)) throw elsewhere();

  // The pet runs on the person's own session, so Core cannot tell it from them. This is a guard
  // against mistakes, not a boundary: approving or revoking a file version and creating a public
  // link are refused unless the workspace owner switched agents on. When on, `run_action` still
  // always shows an approval card (see auto-apply.ts).
  const gate = agentGate(run.entry.id, run.call.body);
  if (gate !== undefined) {
    const workspace = await client.query(workspaces.workspaceById(workspaceId), options);
    const allowed =
      gate === 'approve' ? workspace.agentsMayApprove : workspace.agentsMayCreatePublicLinks;
    if (allowed !== true)
      throw new WorkspaceToolRefusal(
        gate === 'approve'
          ? 'Approving or revoking a file version is off for assistants in this workspace. A person does it in Nix, or an owner turns it on in the workspace settings. Nothing was run.'
          : 'Creating a public link is off for assistants in this workspace. A person does it in Nix, or an owner turns it on in the workspace settings. Nothing was run.',
      );
  }
}

const GRAPH_NODES = 200;
const GRAPH_LINKS = 400;

/**
 * What the model sees of an item graph: no timestamps or parents, a bounded list, links as id pairs.
 * An item reference carries its id as a third item, which is what removes it; a link written in a
 * note stays a pair.
 */
export function compactGraph(response: unknown): unknown {
  const graph = response as {
    nodes?: { id: string; title: string | null; type: string }[];
    links?: { sourceId: string; targetId: string; referenceId?: string | null }[];
    neighbourIds?: string[];
    nodesTruncated?: boolean;
    linksTruncated?: boolean;
  };
  const nodes = graph.nodes ?? [];
  const links = graph.links ?? [];
  const outside = new Set(graph.neighbourIds ?? []);
  return {
    nodes: nodes.slice(0, GRAPH_NODES).map((node) => ({
      id: node.id,
      title: node.title,
      type: node.type,
      ...(outside.has(node.id) ? { outside: true } : {}),
    })),
    links: links
      .slice(0, GRAPH_LINKS)
      .map((link) =>
        link.referenceId
          ? [link.sourceId, link.targetId, link.referenceId]
          : [link.sourceId, link.targetId],
      ),
    nodesTruncated: graph.nodesTruncated === true || nodes.length > GRAPH_NODES,
    linksTruncated: graph.linksTruncated === true || links.length > GRAPH_LINKS,
    ...(nodes.length > GRAPH_NODES || links.length > GRAPH_LINKS
      ? {
          more: `Showing the first ${String(GRAPH_NODES)} nodes and ${String(GRAPH_LINKS)} links. Ask for a smaller depth.`,
        }
      : {}),
  };
}

export const runAction = (
  client: NixClient,
  run: ActionRun,
  signal: AbortSignal,
): Promise<unknown> => callOperation(client, run.entry.id, run.call, signal);

/** What `nix_find_action` answers. Words get the best matches by id, summary and risk; an action id
 * (or a single match) gets everything needed to call it. Eight full request shapes overran the
 * result budget. */
export function findActions(query: string): {
  actions: (Pick<OperationEntry, 'id' | 'summary'> &
    Partial<Omit<OperationEntry, 'area' | 'uuidParams'>> & { risk: OperationRisk })[];
  hint?: string;
} {
  const named = operationById(query.trim());
  const matches =
    named !== undefined && canUseAction(named) ? [named] : findOperations(query, 8, canUseAction);
  if (matches.length !== 1)
    return {
      actions: matches.map((entry) => ({
        id: entry.id,
        summary: entry.summary,
        risk: operationRisk(entry),
      })),
      ...(matches.length === 0
        ? {}
        : {
            hint: 'Before running one, call nix_find_action again with its id as the query to get its path, parameters and body shape.',
          }),
    };
  return {
    actions: matches.map((entry) => ({
      id: entry.id,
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
}

const RISK_SENTENCE: Record<NonNullable<OperationRisk>, string> = {
  irreversible: 'This can’t be undone.',
  access: 'This changes who can open or change something.',
  public: 'This makes something public.',
};

/** JSON with invisible and direction-changing characters spelled out, so the card can't hide text. */
const shown = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** One readable line per row of a batch write, so the owner reads each item's title and new values,
 * not JSON. A title or type a row sets is shown too, since a title renames the item. */
function batchRowLines(run: ActionRun): string[] {
  const rows = (run.call.body as { rows?: unknown } | undefined)?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 100).map((row: unknown, index) => {
    const { itemId, keyValue, properties, title, type } = (row ?? {}) as {
      itemId?: string;
      keyValue?: string;
      properties?: unknown;
      title?: string;
      type?: string;
    };
    const id = itemId ?? keyValue ?? 'new record';
    const name = run.titles?.[id];
    const values = [
      ...(title === undefined ? [] : [`title ${title}`]),
      ...(type === undefined ? [] : [`type ${type}`]),
      ...Object.entries((properties ?? {}) as Record<string, unknown>).map(
        ([key, value]) => `${key} ${String(value)}`,
      ),
    ].join(', ');
    return shown(
      `${String(index + 1)}. ${name === undefined ? '' : `“${name}” `}${id}: ${values}`,
    ).slice(1, -1);
  });
}

/** The card's lines for a run: the exact request, any warning, and the body in full. */
export function describeActionRun(run: ActionRun): {
  headline: string;
  notes: string[];
  warnings: Problem[];
} {
  const { entry, call } = run;
  const request = operationRequest(entry, call);
  const query = new URLSearchParams(
    Object.entries(request.query).map(([name, value]) => [name, String(value)]),
  ).toString();
  return {
    headline: `I will run “${entry.summary || entry.id}” (${entry.id}).`,
    notes: [
      `${request.method} ${shown(request.path).slice(1, -1)}${query ? `?${shown(query).slice(1, -1)}` : ''}`,
      ...(entry.id === 'BatchRecords' ? batchRowLines(run) : []),
      ...(call.body === undefined ? [] : [`Body: ${shown(call.body)}`]),
    ],
    warnings:
      run.risk === undefined
        ? []
        : [{ path: 'actionId', code: `action_${run.risk}`, message: RISK_SENTENCE[run.risk] }],
  };
}
