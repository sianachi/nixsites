import type { NixClient } from '../client.js';
import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import {
  exportDownloadCapabilitySchema,
  exportFormatCatalogSchema,
  exportSchema,
  type Export,
  type ExportDownloadCapability,
  type ExportFormatCatalog,
} from '../schemas/exports.js';
import { noContentSchema } from '../schemas/index.js';

/** How a PDF or DOCX is set up; whatever is left out keeps the server's default. */
export interface ExportPageSetup {
  /** a3, a4, a5, a6, b4, b5, letter, legal, tabloid, executive, statement, 5x8, 5.25x8, 5.5x8.5, 6x9, 7x10, 8.5x11 or custom. Default a4. */
  readonly pageSize?: string;
  /** With `pageSize: 'custom'`, 50 to 1500. */
  readonly pageWidthMm?: number;
  readonly pageHeightMm?: number;
  readonly orientation?: 'portrait' | 'landscape';
  readonly margins?: 'narrow' | 'normal' | 'wide' | 'custom';
  /** With `margins: 'custom'`, 5 to 100. */
  readonly marginMm?: number;
  /** A wider inner margin on facing pages, for binding. */
  readonly mirrorMargins?: boolean;
  readonly font?: 'sans' | 'serif' | 'mono';
  /** 8 to 16. */
  readonly fontSizePt?: number;
  /** 1.0 to 2.0. */
  readonly lineHeight?: number;
  readonly includeTitle?: boolean;
  readonly includeProperties?: boolean;
  readonly pageNumbers?: boolean;
  readonly tableOfContents?: boolean;
  readonly startEachItemOnNewPage?: boolean;
}

export interface BeginExportInput extends ExportPageSetup {
  readonly itemId: string;
  readonly format: string;
  readonly scope: 'item' | 'subtree';
  readonly idempotencyKey: string;
  /** Adds each note's comment threads to the export (Markdown, PDF, DOCX and .nix). */
  readonly includeComments?: boolean;
  /** Save the result as a new version of a file item instead of a download. */
  readonly toFile?: boolean;
  /** With `toFile`, the existing file item that receives the version. */
  readonly targetItemId?: string;
}

export const formats = (): QueryEndpoint<ExportFormatCatalog> =>
  defineQuery({
    operation: 'exports.formats',
    path: '/api/v1/exports/formats',
    schema: exportFormatCatalogSchema,
    cacheKey: ['exports', 'formats'],
    staleAfterMs: 15_000,
  });

export const begin = (input: BeginExportInput): CommandEndpoint<Export> =>
  defineCommand({
    operation: 'exports.begin',
    method: 'POST',
    path: '/api/v1/exports',
    body: input,
    schema: exportSchema,
    invalidates: [['exports']],
  });

export const byId = (exportId: string): QueryEndpoint<Export> =>
  defineQuery({
    operation: 'exports.get',
    path: `/api/v1/exports/${exportId}`,
    schema: exportSchema,
    cacheKey: ['exports', exportId],
    staleAfterMs: 0,
  });

export const cancel = (exportId: string): CommandEndpoint<undefined> =>
  defineCommand({
    operation: 'exports.cancel',
    method: 'POST',
    path: `/api/v1/exports/${exportId}/cancel`,
    schema: noContentSchema,
    invalidates: [['exports', exportId]],
  });

export const authorizeDownload = (exportId: string): QueryEndpoint<ExportDownloadCapability> =>
  defineQuery({
    operation: 'exports.download.authorize',
    path: `/api/v1/exports/${exportId}/download`,
    schema: exportDownloadCapabilitySchema,
    cacheKey: ['exports', exportId, 'download'],
    staleAfterMs: 0,
  });

export async function beginAndWait(
  client: NixClient,
  input: BeginExportInput,
  options: {
    readonly signal?: AbortSignal;
    readonly pollIntervalMs?: number;
    readonly timeoutMs?: number;
    readonly onStarted?: (state: Export) => void;
    readonly onProgress?: (state: Export) => void;
  } = {},
): Promise<Export> {
  const started = await client.execute(begin(input), { signal: options.signal });
  options.onStarted?.(started);
  return waitForExport(client, started, options);
}

export async function waitForExport(
  client: NixClient,
  initial: Export,
  options: {
    readonly signal?: AbortSignal;
    readonly pollIntervalMs?: number;
    readonly timeoutMs?: number;
    readonly onProgress?: (state: Export) => void;
  } = {},
): Promise<Export> {
  const pollIntervalMs = options.pollIntervalMs ?? 750;
  if (
    pollIntervalMs < 10 ||
    (options.timeoutMs !== undefined && options.timeoutMs < pollIntervalMs)
  ) {
    throw new RangeError('Export polling limits are invalid.');
  }

  const deadline = options.timeoutMs === undefined ? null : Date.now() + options.timeoutMs;
  let state = initial;
  options.onProgress?.(state);

  while (!isTerminal(state)) {
    options.signal?.throwIfAborted();
    if (deadline !== null && Date.now() >= deadline) {
      throw new Error('The export did not finish before its deadline.');
    }
    await delay(pollIntervalMs, options.signal);
    state = await client.query(byId(state.id), {
      signal: options.signal,
      forceRefresh: true,
    });
    options.onProgress?.(state);
  }

  return state;
}

export async function downloadCapability(
  client: NixClient,
  exportId: string,
  signal?: AbortSignal,
): Promise<ExportDownloadCapability> {
  const capability = await client.query(authorizeDownload(exportId), {
    signal,
    forceRefresh: true,
  });
  validateCapabilityAddress(capability.url);
  if (Date.parse(capability.expiresAt) <= Date.now()) {
    throw new Error('The export download capability has expired.');
  }
  return capability;
}

export async function downloadForCompletedExport(
  client: NixClient,
  state: Export,
  signal?: AbortSignal,
): Promise<ExportDownloadCapability> {
  if (state.status !== 'completed' || !state.downloadReady) {
    throw new Error('The export is not ready to download.');
  }
  const capability = await downloadCapability(client, state.id, signal);
  if (
    state.byteLength === null ||
    state.sha256 === null ||
    BigInt(state.byteLength) !== BigInt(capability.byteLength) ||
    state.sha256 !== capability.sha256 ||
    state.fileName !== capability.fileName ||
    state.mediaType !== capability.mediaType
  ) {
    throw new Error('The export download capability did not match the completed job.');
  }
  return capability;
}

function isTerminal(state: Export): boolean {
  return state.status === 'completed' || state.status === 'failed' || state.status === 'cancelled';
}

function validateCapabilityAddress(value: string): void {
  const url = new URL(value);
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new TypeError('Export download capabilities must use HTTPS outside local development.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new TypeError('Export download capabilities cannot contain URL credentials.');
  }
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(finish, milliseconds);
    signal?.addEventListener('abort', cancelWait, { once: true });

    function finish(): void {
      signal?.removeEventListener('abort', cancelWait);
      resolve();
    }

    function cancelWait(): void {
      globalThis.clearTimeout(timer);
      const reason = signal?.reason as unknown;
      reject(reason instanceof Error ? reason : new Error('The export wait was cancelled.'));
    }
  });
}
