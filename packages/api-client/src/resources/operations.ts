import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import { NixApiError } from '../errors.js';
import { noContentSchema } from '../schemas/index.js';
import { operationSchema, type Operation } from '../schemas/operations.js';
import type { NixClient } from '../client.js';
import { delay } from '../util.js';

export const operationById = (operationId: string): QueryEndpoint<Operation> =>
  defineQuery({
    operation: 'operations.get',
    path: `/api/v1/operations/${operationId}`,
    schema: operationSchema,
    cacheKey: ['operations', operationId],
    staleAfterMs: 0,
  });

export const cancelOperation = (operationId: string): CommandEndpoint<undefined> =>
  defineCommand({
    operation: 'operations.cancel',
    method: 'POST',
    path: `/api/v1/operations/${operationId}/cancel`,
    schema: noContentSchema,
    invalidates: [['operations', operationId]],
  });

export async function waitForOperation(
  client: NixClient,
  operationId: string,
  options: {
    readonly signal?: AbortSignal;
    readonly pollIntervalMs?: number;
    readonly timeoutMs?: number;
  } = {},
): Promise<Operation> {
  let pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  if (pollIntervalMs < 10 || timeoutMs < 10) {
    throw new RangeError('Operation polling limits are invalid.');
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    options.signal?.throwIfAborted();
    const operation = await client.query(operationById(operationId), {
      signal: options.signal,
      forceRefresh: true,
    });
    if (operation.status === 'completed') return operation;
    if (operation.status === 'failed' || operation.status === 'cancelled') {
      const detail =
        operation.errorDetail ??
        operation.errorCode ??
        (operation.status === 'cancelled'
          ? 'The operation was cancelled.'
          : 'The operation failed.');
      throw NixApiError.operation(
        operation.errorCode ??
          (operation.status === 'cancelled' ? 'operations.cancelled' : 'operations.failed'),
        detail,
        operation.status === 'cancelled',
      );
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw new Error('The operation did not finish before its deadline.');
    await delay(
      Math.min(pollIntervalMs, remainingMs),
      options.signal,
      'The operation wait was cancelled.',
    );
    if (options.pollIntervalMs === undefined) pollIntervalMs = Math.min(pollIntervalMs * 2, 5_000);
  }
}
