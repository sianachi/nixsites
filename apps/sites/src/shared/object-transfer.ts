import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * Moves bytes through capability URLs, and nowhere else.
 *
 * Mirrors the Go `objecttransfer` client: a URL is used only when its origin is on the allowlist
 * (an empty allowlist admits loopback only), redirects are never followed, a download stops at its
 * byte bound, and errors never carry the URL because a capability query is a credential.
 */

export class TransferError extends Error {
  override readonly name = 'TransferError';
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

export type PutOutcome = 'created' | 'exists';

export interface ObjectTransferOptions {
  /** Origins (`scheme://host[:port]`) capabilities may point at. Empty admits loopback only. */
  readonly origins: readonly string[];
  /** Only local storage may use the private service address for the exact capability route. */
  readonly localApi?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof globalThis.fetch;
}

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
      return null;
    }
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

// Duplicated with apps/cli/src/cli-auth.ts: the CLI and the sites app share no package.
function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

export class ObjectTransfer {
  private readonly allowed: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private readonly localApi: string | undefined;
  private readonly doFetch: typeof globalThis.fetch;

  constructor(options: ObjectTransferOptions) {
    this.allowed = new Set(
      options.origins.map((origin) => originOf(origin)).filter((o): o is string => o !== null),
    );
    this.localApi = options.localApi;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.doFetch = options.fetch ?? globalThis.fetch;
  }

  /** Whether a URL may be fetched at all. Exposed so callers can pin other origins the same way. */
  permits(rawUrl: string): boolean {
    const origin = originOf(rawUrl);
    if (origin === null) return false;
    if (this.allowed.size === 0) return isLoopback(new URL(rawUrl).hostname);
    return this.allowed.has(origin);
  }

  async download(
    rawUrl: string,
    maxBytes: number,
    signal?: AbortSignal,
    headers?: Readonly<Record<string, string>>,
  ): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of this.chunks(rawUrl, maxBytes, signal, headers)) {
      total += chunk.byteLength;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  /**
   * A download read as UTF-8 lines without holding the whole body: same status, declared-length and
   * byte-bound checks as `download`. A final line without a newline is still yielded.
   */
  async *downloadLines(
    rawUrl: string,
    maxBytes: number,
    signal?: AbortSignal,
    headers?: Readonly<Record<string, string>>,
  ): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of this.chunks(rawUrl, maxBytes, signal, headers)) {
      pending += decoder.decode(chunk, { stream: true });
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        yield pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        newline = pending.indexOf('\n');
      }
    }
    pending += decoder.decode();
    if (pending.length > 0) yield pending;
  }

  private async *chunks(
    rawUrl: string,
    maxBytes: number,
    signal: AbortSignal | undefined,
    headers: Readonly<Record<string, string>> | undefined,
  ): AsyncGenerator<Uint8Array> {
    const response = await this.send(rawUrl, { method: 'GET', headers }, signal);
    if (!response.ok) {
      throw new TransferError(
        `The source download returned ${String(response.status)}.`,
        response.status,
      );
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > maxBytes) {
      await response.body?.cancel();
      throw new TransferError('The source object exceeds the configured byte limit.');
    }
    let total = 0;
    try {
      for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          throw new TransferError('The source object exceeds the configured byte limit.');
        }
        yield chunk;
      }
    } catch (error) {
      if (error instanceof TransferError) throw error;
      throw new TransferError('The source download was interrupted.');
    }
  }

  /** A create-only, checksum-bound write. An object that is already there counts as written. */
  async putCreateOnly(
    rawUrl: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
    sha256Hex?: string,
  ): Promise<PutOutcome> {
    return this.put(rawUrl, bytes, true, signal, sha256Hex);
  }

  /** A checksum-bound write that replaces what is there (a host manifest). */
  async putReplacing(rawUrl: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    await this.put(rawUrl, bytes, false, signal);
  }

  async delete(rawUrl: string, signal?: AbortSignal): Promise<void> {
    const response = await this.send(rawUrl, { method: 'DELETE' }, signal);
    if (!response.ok && response.status !== 404) {
      throw new TransferError(
        `The object deletion returned ${String(response.status)}.`,
        response.status,
      );
    }
  }

  private async put(
    rawUrl: string,
    bytes: Uint8Array,
    createOnly: boolean,
    signal: AbortSignal | undefined,
    sha256Hex?: string,
  ): Promise<PutOutcome> {
    // The signed headers are exactly content-length, the base64 checksum and (for create-only)
    // if-none-match; fetch derives content-length from the body.
    const headers: Record<string, string> = {
      'x-amz-checksum-sha256':
        sha256Hex === undefined
          ? createHash('sha256').update(bytes).digest('base64')
          : Buffer.from(sha256Hex, 'hex').toString('base64'),
    };
    if (createOnly) headers['if-none-match'] = '*';
    const response = await this.send(rawUrl, { method: 'PUT', headers, body: bytes }, signal);
    if (createOnly && (response.status === 412 || response.status === 409)) return 'exists';
    if (!response.ok) {
      throw new TransferError(
        `The destination upload returned ${String(response.status)}.`,
        response.status,
      );
    }
    return 'created';
  }

  private async send(
    rawUrl: string,
    init: {
      method: string;
      headers?: Readonly<Record<string, string>> | undefined;
      body?: Uint8Array;
    },
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    if (!this.permits(rawUrl)) {
      throw new TransferError('The object capability origin is not allowed.');
    }
    const timeout = AbortSignal.timeout(this.timeoutMs);
    try {
      let destination = rawUrl;
      if (this.localApi !== undefined) {
        const url = new URL(rawUrl);
        if (
          url.pathname !== '/storage/transfer' ||
          !url.searchParams.has('cap') ||
          url.hash !== ''
        ) {
          throw new TransferError('Invalid local object capability.');
        }
        destination = new URL('/storage/transfer' + url.search, this.localApi).href;
      }
      const request = {
        method: init.method,
        ...(init.headers === undefined ? {} : { headers: { ...init.headers } }),
        ...(init.body === undefined ? {} : { body: init.body as NonNullable<RequestInit['body']> }),
        redirect: 'manual',
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      } satisfies RequestInit;
      // Storage may close the socket before fetch receives an already-exists response.
      // Only immutable creates are safe to replay. Share one deadline across attempts.
      const attempts = init.method === 'PUT' && init.headers?.['if-none-match'] === '*' ? 6 : 1;
      let response: Response;
      for (let attempt = 1; ; attempt++) {
        request.signal.throwIfAborted();
        try {
          response = await this.doFetch(destination, request);
          // A gateway may lose the upstream response even when storage accepted the PUT.
          if (response.status !== 502 || attempt === attempts) break;
          await response.body?.cancel().catch(() => undefined);
        } catch (error) {
          if (attempt >= attempts || !(error instanceof TypeError)) throw error;
        }
        await delay(50 * 2 ** (attempt - 1), undefined, { signal: request.signal });
      }
      if (response.status >= 300 && response.status < 400) {
        throw new TransferError('A redirect from object storage was refused.');
      }
      return response;
    } catch (error) {
      if (error instanceof TransferError) throw error;
      if (signal?.aborted === true) throw error;
      // Name the failure, never the URL: its query is a credential.
      throw new TransferError('The object storage request failed.');
    }
  }
}
