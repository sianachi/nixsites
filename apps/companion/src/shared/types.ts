import type { PetPlanSourceScope } from '@nix/api-client';
import type { PlanToolBinding } from '../tools/plan-rpc.ts';

export interface Message {
  id: string;
  role: string;
  text: string;
}

export interface SharedItem {
  id: string;
  title: string;
}

export interface WorkspaceMapEntry {
  id: string;
  title: string;
  type: string;
  viewKinds?: string[] | undefined;
}

export const MAX_TOOL_CALLS_PER_TURN = 20;

export function isToolCallAllowance(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_TOOL_CALLS_PER_TURN
  );
}

/** One companion request, as Core's PetWorkerRequest / PetInlineWorkerRequest sends it. */
export interface Request {
  tenantId: string;
  principalId: string;
  workspaceId: string;
  petId: string;
  operation: string;
  maxToolCalls: number;
  consentMode: string;
  sharingAttestation: string;
  planPayload: string;
  provider: string;
  apiKey: string;
  requestId: string;
  text: string;
  instructions: string;
  itemId: string;
  itemTitle: string;
  currentViewId: string;
  sharedText: string;
  model: string;
  mode: string;
  workspaceAccess: boolean;
  rootItemId: string;
  conversationItemId: string;
  /** The chat message whose thread this turn answers: its own conversation, with the ordinary tools. */
  messageId: string;
  /** Core supplies only the addressing person's words, separately from the quoted thread. */
  threadUserText: string;
  sourceWorkspaceIds: string[];
  earlierMessages: Message[];
  readOnly: boolean;
  toolId: string;
  toolResult: string;
  toolSuccess: boolean;
  toolLockedContent: boolean;
  toolImage: string;
  historyId: string;
  inlineKind: string;
  contextText: string;
  language: string;
  after: number;
  today: string;
  timeZone: string;
  workspaceMap: WorkspaceMapEntry[];
  items: SharedItem[];
  replaceFromMessageId: string;
  /** Core's short-lived read token for server-run tools; kept in memory only. */
  turnToken: string;
  readWithoutAsking: boolean;
  /** tool_approve: the preview fingerprint the owner saw, edited flat arguments, the note about
   * the edit, whether "Apply without asking" sent it, and the operation on the approved card. */
  fingerprint: string;
  editedArguments: string;
  editNote: string;
  automatic: boolean;
  approvedOperation: string;
  /** send and plan steps: run this one on the provider's larger model. */
  thinkHarder: boolean;
  /** Core's signed ticket for this turn's usage report; echoed back, never read. */
  usageTicket: string;
  /** One line on the month's pet budget, appended to the turn's input after the cached prefix; empty with no limit. */
  budgetLine: string;
  /** The address people open this install at, from Core; empty when Core has none set. */
  appOrigin: string;
}

export function emptyRequest(): Request {
  return {
    tenantId: '',
    principalId: '',
    workspaceId: '',
    petId: '',
    operation: '',
    maxToolCalls: MAX_TOOL_CALLS_PER_TURN,
    consentMode: '',
    sharingAttestation: '',
    planPayload: '',
    provider: '',
    apiKey: '',
    requestId: '',
    text: '',
    instructions: '',
    itemId: '',
    itemTitle: '',
    currentViewId: '',
    sharedText: '',
    model: '',
    mode: '',
    workspaceAccess: false,
    rootItemId: '',
    conversationItemId: '',
    messageId: '',
    threadUserText: '',
    sourceWorkspaceIds: [],
    earlierMessages: [],
    readOnly: false,
    toolId: '',
    toolResult: '',
    toolSuccess: false,
    toolLockedContent: false,
    toolImage: '',
    historyId: '',
    inlineKind: '',
    contextText: '',
    language: '',
    after: 0,
    today: '',
    timeZone: '',
    workspaceMap: [],
    items: [],
    replaceFromMessageId: '',
    turnToken: '',
    readWithoutAsking: false,
    fingerprint: '',
    editedArguments: '',
    editNote: '',
    automatic: false,
    approvedOperation: '',
    thinkHarder: false,
    usageTicket: '',
    budgetLine: '',
    appOrigin: '',
  };
}

export interface Model {
  id: string;
  name: string;
  default: boolean;
  supportsTools: boolean;
}

/** A model plus what the account keeps privately (never sent on the wire). */
export interface ModelInfo extends Model {
  supportedEfforts: string[];
  defaultEffort: string;
  textOnly: boolean;
  maxOutputTokens?: number;
  acceptsThinkingPreset?: boolean;
}

/** The persisted and wire part of a tool call: a per-conversation approval receipt. */
export interface ToolCall {
  id: string;
  arguments: string;
  status: string;
  result: string;
  claimId: string;
  planBinding?: PlanToolBinding;
}

export interface ToolState extends ToolCall {
  rpcId: unknown;
  hasRpcId: boolean;
  pendingSince: number;
  claimedAt: number;
  waiters: unknown[];
  image: string;
  planBatchId?: string;
  planBatchSize?: number;
  planBatchSeen?: number;
}

export interface HistoryEntry {
  id: string;
  title: string;
  createdAt: string;
}

export interface Response {
  provider: string;
  status: string;
  reason: string;
  canConnect: boolean;
  state: string;
  messages: Message[];
  models: Model[];
  tools: ToolCall[];
  history: HistoryEntry[];
  revision: number;
  turnId?: string;
  conversationId?: string;
  plannedBatch?: {
    turnId: string;
    conversationId: string;
    toolIds: string[];
    ready: boolean;
    scope: { rootItemId: string | null; readOnly: boolean };
    requiresReadDecision: boolean;
    sourceScope?: PetPlanSourceScope;
  };
  lockedRead: boolean;
  title: string;
  /** True only when approved writes run here (NIX_COMPANION_SERVER_TOOLS=all). */
  serverWrites?: boolean;
}

export interface ProviderUsage {
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  output_tokens: number;
  /** The measured or estimated cost of all provider requests in the turn. */
  cost_usd?: number;
}

/** One finished turn, as Core stores it. */
export interface UsageReport {
  /** Core's signed ticket from the turn's request; it names the person, pet and source. */
  ticket: string;
  workspaceId: string;
  provider: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number | null;
  startedAt: string;
  durationMs: number;
}

export type ReportUsage = (report: UsageReport) => void;

export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  log(level: Level, message: string, attrs?: Record<string, unknown>): void;
}

export type RequestHandler = (
  id: unknown,
  method: string,
  params: unknown,
  bytes: number,
) => boolean;
export type Notify = (method: string, params: unknown) => void;

/** The narrow provider seam: a small app-server vocabulary, spoken in process over the provider's HTTPS API. */
export interface Transport {
  call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>;
  close(): void;
  alive?(): boolean;
  setRequestHandler?(handler: RequestHandler): void;
  reply?(id: unknown, result: unknown): void;
  setDisclosureGuard?(threadId: string, guard: () => Promise<boolean>): void;
}

export type Launch = (
  provider: string,
  home: string,
  apiKey: string,
  notify: Notify,
) => Promise<Transport>;

export type ConversationToolExecutor = (
  signal: AbortSignal,
  conversationId: string,
  tenantId: string,
  principalId: string,
  requestId: string,
  args: string,
) => Promise<{ text: string; success: boolean; lockedContent: boolean }>;

export type SharingValidation = Pick<
  Request,
  'tenantId' | 'principalId' | 'workspaceId' | 'petId' | 'provider'
> & {
  attestation: string;
  turnId: string;
  contextSourceItemIds?: string[];
  contextProtected?: boolean;
  contextUnbounded?: boolean;
  priorRecipientRevision?: string;
  priorTurnId?: string;
  priorSourceScope?: PetPlanSourceScope;
};
export interface SharingDecision {
  allowed: boolean;
  recipientRevision: string | null;
  sourceScope?: PetPlanSourceScope;
}
export type ValidateSharing = (
  input: SharingValidation,
  signal: AbortSignal,
) => Promise<boolean | SharingDecision>;
