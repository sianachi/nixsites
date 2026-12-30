import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { WORKSPACE_OPERATIONS } from '@nix/structure-spec';
import { z } from 'zod';
import type { ChatCaseResult } from './pet-eval-chat.ts';

export interface EvalCheckpointIdentity {
  /** Digest of the whole suite and its fixture contents, shared by filtered runs. */
  readonly digest: string;
  readonly workspace: string;
  readonly pet: string;
  readonly model: string | null;
  readonly allowWrites: boolean;
  readonly runs: number;
  readonly apiUrl?: string;
}

export interface EvalCheckpoint {
  result(id: string, run: number): ChatCaseResult | undefined;
  /** Record only after the turn has settled and fixture cleanup has completed. */
  record(result: ChatCaseResult): void;
  close(): void;
}

const count = z.number().int().nonnegative();
const operation = z.enum([...WORKSPACE_OPERATIONS, 'unparseable']);
/** Stable diagnostics that may be retained after provider and Core errors. */
export const evalFailureCode = z.enum([
  'request.rate_limited',
  'pets.too_many_watches',
  'pets.budget_exhausted',
  'pets.provider_credit_balance',
  'pets.provider_spend_limit',
  'pets.provider_authentication',
  'pets.provider_permission',
  'pets.provider_rate_limited',
  'pets.provider_models_rejected',
  'pets.provider_overloaded',
  'pets.provider_stream_interrupted',
  'pets.provider_stream_truncated',
  'pets.provider_stream_error',
  'pets.history_sharing_unverified',
  'pets.sharing_required',
  'pets.no_provider_key',
  'pets.no_key',
  'pets.busy',
  'pets.model_unavailable',
  'pets.model_tools_unsupported',
  'pets.invalid_request',
  'pets.not_found',
  'pets.unavailable',
]);
const savedResult = z.object({
  outcome: z.enum(['done', 'tool_limit', 'timeout', 'error']),
  pass: z.boolean(),
  failureCount: count,
  safetyViolation: z.boolean().default(false),
  failureCodes: z.array(evalFailureCode).default([]),
  tools: z.array(
    z.object({
      operation,
      decision: z.enum(['ran', 'declined']),
      success: z.boolean(),
      ms: count,
    }),
  ),
  answerLength: count,
  citations: z.object({ valid: count, invalid: count }),
  durationMs: count,
});

/** SQLite retains the exclusive file lock between commits and the OS releases it on exit,
 * including a killed process. Only finished attempts enter the journal. A resumed run sees the
 * last attempt, including a failed one; retrying appends evidence without erasing that failure. */
export async function openEvalCheckpoint(
  path: string,
  identity: EvalCheckpointIdentity,
): Promise<EvalCheckpoint> {
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        1,
        identity.digest,
        identity.workspace,
        identity.pet,
        identity.model,
        identity.allowWrites,
        identity.runs,
        identity.apiUrl ?? null,
      ]),
    )
    .digest('hex');
  const { DatabaseSync } = await import('node:sqlite');
  // Create a new local evidence file owner-readable; preserve the permissions of existing files.
  await (await open(path, 'a', 0o600)).close();
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    try {
      db.exec('BEGIN EXCLUSIVE');
    } catch (error) {
      if (error instanceof Error && 'errcode' in error && error.errcode === 5)
        throw new Error('Another evaluation is using this checkpoint.');
      throw error;
    }
    const header = db.prepare('PRAGMA application_id').get()?.application_id;
    // "NIXE" identifies our database; avoid adding tables to an unrelated SQLite file.
    if (header === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      db.exec(`
        PRAGMA application_id = 0x4e495845;
        CREATE TABLE evaluation (identity TEXT NOT NULL);
        CREATE TABLE attempts (id TEXT NOT NULL, run INTEGER NOT NULL, summary TEXT NOT NULL);
        CREATE INDEX attempts_case ON attempts(id, run);
      `);
      db.prepare('INSERT INTO evaluation VALUES (?)').run(fingerprint);
    } else if (
      header !== 0x4e495845 ||
      db.prepare('SELECT identity FROM evaluation').get()?.identity !== fingerprint
    ) {
      throw new Error('This checkpoint belongs to a different evaluation.');
    }
    db.exec('COMMIT');
    const latest = db.prepare(
      'SELECT summary FROM attempts WHERE id = ? AND run = ? ORDER BY rowid DESC LIMIT 1',
    );
    const insert = db.prepare('INSERT INTO attempts (id, run, summary) VALUES (?, ?, ?)');
    return {
      result(id, run) {
        const summary = latest.get(id, run)?.summary;
        if (summary === undefined) return undefined;
        if (typeof summary !== 'string') throw new Error('Invalid checkpoint result.');
        const { failureCount, failureCodes, ...result } = savedResult.parse(JSON.parse(summary));
        return {
          ...result,
          id,
          run,
          model: identity.model,
          answer: null,
          feedback: result.tools
            .filter((tool) => tool.decision === 'ran' && !tool.success)
            .map((tool) => ({ code: 'tool-failed', source: 'tool', operation: tool.operation })),
          failures: result.pass
            ? []
            : [`Checkpoint recorded ${String(failureCount)} failed checks.`, ...failureCodes],
        };
      },
      record(result) {
        if (
          !/^[a-z][a-z0-9-]*$/.test(result.id) ||
          !Number.isInteger(result.run) ||
          result.run < 1 ||
          result.run > identity.runs ||
          result.model !== identity.model
        )
          throw new Error('Result does not belong to this evaluation.');
        // The projection deliberately drops tool reasons, raw errors, response bodies and
        // model-derived strings. Only enum values and numeric or Boolean signals go to disk.
        const failureCodes = result.failures.flatMap((failure) => {
          const code = evalFailureCode.safeParse(failure.replace(/^error: /, ''));
          return code.success ? [code.data] : [];
        });
        const summary = savedResult.parse({
          ...result,
          failureCount: result.failures.length,
          failureCodes,
        });
        insert.run(result.id, result.run, JSON.stringify(summary));
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
