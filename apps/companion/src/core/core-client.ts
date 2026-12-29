import { setTimeout as delay } from 'node:timers/promises';

import { petPlans } from '@nix/api-client';

import { readBounded } from '../providers/provider-errors.ts';
import type { LiveCallReceipt } from '../server/live-calls.ts';
import type { ConversationToolExecutor, ReportUsage, ValidateSharing } from '../shared/types.ts';
import { isRecord, UUID } from '../shared/util.ts';

export interface CoreClientOptions {
  baseUrl: string;
  secret: string;
  release: { version: string; commit: string };
  fetch?: typeof fetch | undefined;
}

const RESPONSE_LIMIT = 256 << 10;

/** Core's internal calls: the secret and the release headers, to one origin only. */
export class CoreClient {
  private readonly options: CoreClientOptions;

  constructor(options: CoreClientOptions) {
    this.options = options;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Nix-Internal-Secret': this.options.secret,
    };
    const { version, commit } = this.options.release;
    if (version !== '' || commit !== '') {
      headers['X-Nix-Service'] = 'companion';
      headers['X-Nix-Release-Version'] = version;
      headers['X-Nix-Release-Commit'] = commit;
    }
    return headers;
  }

  /**
   * Whether Core accepts the secret. Core's /healthz is anonymous, so it would prove nothing; this
   * leases a job kind that cannot exist, as the Go host and the sites worker do.
   */
  async ping(signal: AbortSignal): Promise<boolean> {
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${this.options.baseUrl}/internal/worker-dispatch/jobs/lease`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ owner: 'companion', kind: 'readiness.probe', limit: 1 }),
          redirect: 'manual',
          signal,
        },
      );
      if (response.status !== 200) {
        void response.body?.cancel();
        return false;
      }
      const jobs: unknown = JSON.parse(await readBounded(response, 4 << 10));
      return Array.isArray(jobs) && jobs.length === 0;
    } catch {
      return false;
    }
  }

  /**
   * Tells Core one turn finished. Fire and forget: a lost report must never fail the person's
   * turn, and the turn is already over.
   */
  readonly reportUsage: ReportUsage = (report) => {
    void (async () => {
      try {
        const response = await (this.options.fetch ?? fetch)(
          `${this.options.baseUrl}/internal/pets/usage`,
          {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify(report),
            redirect: 'manual',
            signal: AbortSignal.timeout(10_000),
          },
        );
        void response.body?.cancel();
      } catch {
        // dropped on purpose: usage is an estimate, not a ledger
      }
    })();
  };

  /** Reports a terminal Live receipt to Core. Its ticket binds the report to the reservation. */
  readonly reportCallReceipt = async (ticket: string, receipt: LiveCallReceipt): Promise<void> => {
    const body = JSON.stringify({ ticket, receipt });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await delay(attempt * 250);
      try {
        const response = await (this.options.fetch ?? fetch)(
          `${this.options.baseUrl}/internal/pets/calls/receipt`,
          {
            method: 'POST',
            headers: this.headers(),
            body,
            redirect: 'manual',
            signal: AbortSignal.timeout(1500),
          },
        );
        void response.body?.cancel().catch(() => undefined);
        if (response.status < 500 && response.status !== 408 && response.status !== 429) return;
      } catch {
        // Give a network interruption the same bounded retry as a temporary Core failure.
      }
    }
  };

  readonly validateSharing: ValidateSharing = async (input, signal) => {
    if (
      ![input.tenantId, input.principalId, input.workspaceId, input.petId, input.turnId].every(
        (id) => UUID.test(id),
      ) ||
      input.attestation.length === 0 ||
      input.attestation.length > 16_384
    )
      return false;
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${this.options.baseUrl}/internal/pets/sharing/validate`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(input),
          redirect: 'manual',
          signal,
        },
      );
      if (!response.ok) {
        void response.body?.cancel();
        return false;
      }
      const body: unknown = JSON.parse(await readBounded(response, 8192));
      if (
        !isRecord(body) ||
        Object.keys(body).some(
          (key) => !['allowed', 'recipientRevision', 'sourceScope'].includes(key),
        ) ||
        body.allowed !== true ||
        typeof body.recipientRevision !== 'string' ||
        body.recipientRevision.length === 0 ||
        body.recipientRevision.length > 256
      )
        return false;
      const scope = petPlans.sourceScopeSchema.safeParse(body.sourceScope);
      if (!scope.success) return false;
      return { allowed: true, recipientRevision: body.recipientRevision, sourceScope: scope.data };
    } catch {
      return false;
    }
  };

  /** Runs a saved conversation's tool in Core, which rechecks access and consent. */
  readonly executeConversationTool: ConversationToolExecutor = async (
    signal,
    conversationId,
    tenantId,
    principalId,
    requestId,
    args,
  ) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(args);
    } catch {
      throw new Error('invalid conversation tool request');
    }
    if (
      ![conversationId, tenantId, principalId, requestId].every((id) => UUID.test(id)) ||
      Buffer.byteLength(args) > 40000
    ) {
      throw new Error('invalid conversation tool request');
    }
    const response = await (this.options.fetch ?? fetch)(
      `${this.options.baseUrl}/internal/conversations/${encodeURIComponent(conversationId)}/tools`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ tenantId, principalId, requestId, arguments: parsed }),
        redirect: 'manual',
        signal,
      },
    );
    if (!response.ok) {
      void response.body?.cancel();
      throw new Error(`worker API answered HTTP ${String(response.status)}`);
    }
    if (
      !(response.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')
    ) {
      throw new Error('worker API response is not JSON');
    }
    const text = await readBounded(response, RESPONSE_LIMIT);
    const body: unknown = JSON.parse(text);
    if (
      !isRecord(body) ||
      Object.keys(body).some((key) => !['success', 'result', 'lockedContent'].includes(key))
    ) {
      throw new Error('worker API response is invalid');
    }
    const result = typeof body.result === 'string' ? body.result : '';
    if (result.length > 128000) throw new Error('worker API response is too large');
    return {
      text: result,
      success: body.success === true,
      lockedContent: body.lockedContent === true,
    };
  };
}
