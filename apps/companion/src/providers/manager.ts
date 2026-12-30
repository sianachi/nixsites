import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  Account,
  HistoryFullError,
  inactivePlanReply,
  ReplaceTargetError,
  STUCK_TURN_MS,
  TurnBusyError,
} from '../core/account.ts';
import type { CompanionConfig } from '../core/config.ts';
import { conversationKey, logSafeError, stdoutLogger } from '../shared/diagnostics.ts';
import { readBody } from '../shared/http.ts';
import { HttpTransport, withProviderKey } from '../server/http-transport.ts';
import { sendError, serveInline, writeProviderFailure } from '../tools/inline.ts';
import { privatePlanToolOperations } from '../tools/plan-rpc.ts';
import { TASK_PLAN_OPERATION } from '../tools/task-plan.ts';
import {
  emptyRequest,
  type ConversationToolExecutor,
  type Launch,
  type Logger,
  type ReportUsage,
  type Request,
  type ValidateSharing,
} from '../shared/types.ts';
import { PROVIDERS } from '../shared/models.ts';
import { UUID } from '../shared/util.ts';
import { serveWatchStream } from '../tools/watch-stream.ts';
import { parseRequest, validRequest } from '../tools/validation.ts';
import type { ServerTools } from '../tools/server-tools.ts';
import { providerFailureToken } from './provider-errors.ts';

/** How many principals' providers may run at once. */
export const MAX_ACCOUNTS = 4;
const MAX_BODY_BYTES = 1200 << 10;
const REQUEST_TIMEOUT_MS = 25_000;

/** Deletes what the retired ChatGPT link left in each person's home: its saved sign-in and its recipient record. */
export function removeChatGptCredentials(dataDir: string): void {
  for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const name of ['auth.json', 'chatgpt-recipient.json'])
      rmSync(join(dataDir, entry.name, name), { force: true });
  }
}

export interface ManagerDeps {
  logger?: Logger | undefined;
  validateSharing?: ValidateSharing | undefined;
  reportUsage?: ReportUsage | undefined;
  /** Replaces the default launcher, the in-process HTTPS transport. */
  launch?: Launch | undefined;
  executeConversationTool?: ConversationToolExecutor | undefined;
  serverTools?: ServerTools | undefined;
  /** Provider origin overrides, for tests. */
  providerBaseUrls?: Partial<Record<string, string>> | undefined;
  fetch?: typeof fetch | undefined;
  /** How often idle accounts are looked for; default the smaller of a minute and half the idle time. */
  reapIntervalMs?: number | undefined;
}

export class Manager {
  readonly accounts = new Map<string, Account>();
  private readonly pending = new Map<string, Promise<Account>>();
  private readonly config: CompanionConfig;
  private readonly logger: Logger;
  private readonly launch: Launch;
  private readonly executeConversationTool: ConversationToolExecutor | undefined;
  private readonly validateSharing: ValidateSharing | undefined;
  private readonly reportUsage: ReportUsage | undefined;
  private readonly serverTools: ServerTools | undefined;
  private readonly timer: NodeJS.Timeout;

  constructor(config: CompanionConfig, deps: ManagerDeps = {}) {
    this.config = config;
    this.logger = deps.logger ?? stdoutLogger();
    this.executeConversationTool = deps.executeConversationTool;
    this.serverTools = deps.serverTools;
    this.validateSharing = deps.validateSharing;
    this.reportUsage = deps.reportUsage;
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    removeChatGptCredentials(config.dataDir);
    this.launch =
      deps.launch ??
      ((provider, home, _apiKey, notify) =>
        Promise.resolve(
          new HttpTransport({
            kind: provider,
            home,
            notify,
            baseUrl: deps.providerBaseUrls?.[provider],
            fetch: deps.fetch,
          }),
        ));
    const interval = deps.reapIntervalMs ?? Math.min(60_000, (config.idleSeconds * 1000) / 2);
    this.timer = setInterval(() => {
      this.reap();
    }, interval);
    this.timer.unref();
  }

  /** Stops the provider process of every account idle longer than the configured time. */
  reap(): void {
    const idleMs = this.config.idleSeconds * 1000;
    for (const [key, a] of this.accounts) {
      const busy =
        a.opBusy ||
        a.watchers > 0 ||
        a.inlineStreams > 0 ||
        // A turn stuck past the read path's expiry (an approval card nobody answers) must not pin
        // one of the MAX_ACCOUNTS slots forever.
        [...a.conversations.values()].some(
          (c) => c.state === 'thinking' && Date.now() - c.timing.started <= STUCK_TURN_MS,
        );
      if (Date.now() - a.last > idleMs && !busy) {
        a.transport.close();
        this.accounts.delete(key);
      }
    }
  }

  close(): void {
    clearInterval(this.timer);
    for (const [key, a] of this.accounts) {
      a.transport.close();
      this.accounts.delete(key);
    }
  }

  /** One account per provider: conversation files share the principal's home, the process is the provider's own. */
  async account(signal: AbortSignal, r: Request): Promise<Account> {
    const provider = r.provider;
    // A request without a provider is from a Core that predates the retirement of the ChatGPT account.
    if (!PROVIDERS.includes(provider)) throw new Error('unknown provider');
    const key = `${r.tenantId}-${r.principalId}-${provider}`;
    for (;;) {
      const starting = this.pending.get(key);
      if (starting === undefined) break;
      await starting.catch(() => undefined);
    }
    const existing = this.accounts.get(key);
    if (existing !== undefined) {
      if (existing.transport.alive?.() === false) {
        this.accounts.delete(key);
      } else {
        existing.last = Date.now();
        return existing;
      }
    }
    if (this.accounts.size + this.pending.size >= MAX_ACCOUNTS)
      throw new Error('companion capacity reached');
    const starting = this.start(signal, r, provider);
    this.pending.set(key, starting);
    try {
      const account = await starting;
      this.accounts.set(key, account);
      return account;
    } finally {
      this.pending.delete(key);
    }
  }

  private async start(signal: AbortSignal, r: Request, provider: string): Promise<Account> {
    const home = join(this.config.dataDir, `${r.tenantId}-${r.principalId}`);
    const ref: { account?: Account } = {};
    const transport = await this.launch(provider, home, r.apiKey, (method, params) =>
      ref.account?.notify(method, params),
    );
    const account = new Account({
      home,
      provider,
      transport,
      chatEffort: this.config.chatEffort,
      logger: this.logger,
      trace: this.config.trace,
      executeConversationTool: this.executeConversationTool,
      serverTools: this.serverTools,
      validateSharing: this.validateSharing,
      reportUsage: this.reportUsage,
    });
    ref.account = account;
    try {
      await account.handle(signal, { ...emptyRequest(), operation: 'status' });
    } catch (error) {
      transport.close();
      throw error;
    }
    return account;
  }

  /** POST /v1/companion, behind the caller's secret check. */
  async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    const client = new AbortController();
    res.on('close', () => {
      client.abort();
    });
    const body = await readBody(req, MAX_BODY_BYTES).catch(() => undefined);
    const request = body === undefined ? null : parseRequest(body);
    if (request === null) {
      sendError(res, 400, 'Invalid companion request');
      return;
    }
    return withProviderKey(request.apiKey, () => this.dispatch(request, res, client.signal));
  }

  private async dispatch(
    request: Request,
    res: ServerResponse,
    client: AbortSignal,
  ): Promise<void> {
    if (privatePlanToolOperations.has(request.operation)) {
      if (
        ![
          request.tenantId,
          request.principalId,
          request.workspaceId,
          request.petId,
          request.requestId,
        ].every((id) => UUID.test(id)) ||
        (request.rootItemId !== '' && !UUID.test(request.rootItemId)) ||
        request.messageId !== '' ||
        request.conversationItemId !== '' ||
        !PROVIDERS.includes(request.provider) ||
        request.planPayload.length > 960_000
      ) {
        sendError(res, 400, 'Invalid plan request');
        return;
      }
      const owner = `${request.tenantId}-${request.principalId}`;
      const key = `${owner}-${request.provider}`;
      const account = this.accounts.get(key);
      if (account === undefined && this.pending.has(key)) {
        sendError(res, 409, 'The planned provider turn is unavailable');
        return;
      }
      try {
        const reply =
          account === undefined
            ? inactivePlanReply(join(this.config.dataDir, owner), request)
            : await account.handlePlanTools(request);
        res.end(`${JSON.stringify(reply)}\n`);
      } catch {
        sendError(res, 409, 'The planned tool batch changed or is unavailable');
      }
      return;
    }
    const diagnostic = {
      operation: request.operation,
      provider: PROVIDERS.includes(request.provider) ? request.provider : undefined,
      requestId: UUID.test(request.requestId) ? request.requestId : undefined,
    };
    // The streaming operations answer on their own when the runtime cannot start.
    const runtime = async (signal: AbortSignal): Promise<Account | undefined> => {
      try {
        return await this.account(signal, request);
      } catch (error) {
        this.logger.log('error', 'companion runtime unavailable', {
          ...diagnostic,
          error: logSafeError(error),
        });
        return undefined;
      }
    };
    if (request.operation === 'inline' || request.operation === TASK_PLAN_OPERATION) {
      if (!UUID.test(request.tenantId) || !UUID.test(request.principalId)) {
        sendError(res, 400, 'Invalid companion request');
        return;
      }
      return serveInline(runtime, res, request, client);
    }
    if (!validRequest(request)) {
      sendError(res, 400, 'Invalid companion request');
      return;
    }
    if (request.operation === 'watch_stream') {
      return serveWatchStream(runtime, res, request, client);
    }
    const signal = AbortSignal.any([client, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    let account: Account;
    try {
      account = await this.account(signal, request);
    } catch (error) {
      // The provider process could not start or answer its first status call (a missing binary, a
      // crashed runtime, the account cap): without this line the only symptom is a 503.
      this.logger.log('error', 'companion runtime unavailable', {
        ...diagnostic,
        error: logSafeError(error),
      });
      sendError(res, 503, 'Companion runtime unavailable');
      return;
    }
    const key = conversationKey(request);
    let watching = false;
    let locked = false;
    try {
      // A watch or a plain read never claims the operation lock: they must never see "busy" while
      // a send or tool operation holds it. The watch cap bounds the database connections Core
      // pins behind every long-poll, per principal.
      if (request.operation === 'watch') {
        if (!account.tryAcquireWatcher()) {
          account.diag.record(key, 'warn', 'watch.refused', { reason: 'too many open watches' });
          sendError(res, 429, 'Too many open watches');
          return;
        }
        watching = true;
      }
      if (request.operation !== 'read' && request.operation !== 'watch') {
        // Independent account catalog reads queue without claiming a conversation.
        const operationKey = request.operation === 'models' && key === '' ? randomUUID() : key;
        locked = await account.acquireOperation(operationKey, signal);
        if (!locked || signal.aborted) {
          account.diag.record(key, 'warn', 'request.busy', diagnostic);
          sendError(res, 409, 'Companion is busy');
          return;
        }
      }
      account.last = Date.now();
      let response;
      try {
        response = await account.handle(signal, request);
      } catch (error) {
        account.diag.record(key, 'warn', 'request.failed', {
          ...diagnostic,
          providerCode: providerFailureToken(error) || undefined,
          error: logSafeError(error),
        });
        if (error instanceof ReplaceTargetError) {
          sendError(res, 400, 'Invalid companion request');
          return;
        }
        if (error instanceof HistoryFullError) {
          sendError(res, 422, 'Conversation history is full');
          return;
        }
        if (error instanceof TurnBusyError) {
          sendError(res, 409, 'Companion is busy');
          return;
        }
        writeProviderFailure(res, error);
        return;
      }
      res.end(`${JSON.stringify(response)}\n`);
    } finally {
      if (watching) account.releaseWatcher();
      if (locked) account.releaseOperation();
    }
  }
}
