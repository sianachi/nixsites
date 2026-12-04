import { createDirectCollabClient, createNixClient, NixApiError } from '@nix/api-client';
import {
  createCompanionBodies,
  createServerFiles,
  defaultIds,
  NeedsApp,
  runWorkspaceTool,
  WebApprovalRequired,
  WorkspaceToolRefusal,
  type CompanionClock,
  type CompanionPorts,
} from '@nix/companion';
import { renderCanvasPng } from '@nix/companion/canvas-render';
import type { CompanionConfig } from '../core/config.ts';
import { createServerCanvas } from './canvas-port.ts';
import { lookAtItem } from './look.ts';

export interface ServerToolInput {
  /** Core's turn token. Lives in this call only; never logged or stored. */
  token: string;
  workspaceId: string;
  args: string;
  timeZone: string;
  deferOpaqueViewSharingCheck?: boolean;
  scope?: { rootItemId: string; readOnly: boolean };
  toolId: string;
  claimId: string;
  /** The preview fingerprint an approved write must still match (A3). */
  fence?: string;
  /** Addresses this conversation already holds (the person's words, search hits, page links), and the web reads this turn already ran. */
  webKnownUrls?: string[];
  webReadsWithoutCard?: number;
}

export type ServerToolOutcome =
  | {
      kind: 'result';
      text: string;
      success: boolean;
      lockedContent: boolean;
      image: string;
      /** What this read itself returned content from; absent means unbounded. */
      sourceItemIds?: string[];
      unbounded?: boolean;
    }
  // leave the call pending for the app; `stopToken` when Core refused the token (401/429)
  | { kind: 'app'; stopToken?: true };

export interface ServerTools {
  mode: 'reads' | 'all';
  /** `write` is an approved write: it never returns `app`, a refusal is a failed result. */
  run(input: ServerToolInput, signal: AbortSignal, write?: boolean): Promise<ServerToolOutcome>;
}

/** The error codes after which the browser may still succeed (an unlock, a fresh session). */
const APP_CODES = new Set([
  'auth.insufficient_scope',
  'items.locked',
  'workspaces.locked',
  'client.network',
  'client.timeout',
]);

/** The owner's zone, not the host's; an unknown zone falls back to UTC. */
export function ownerClock(timeZone: string): CompanionClock {
  let zone = timeZone;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  } catch {
    zone = 'UTC';
    format = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  }
  return { today: () => format.format(new Date()), timeZone: () => zone, now: () => new Date() };
}

/** The longest a server read runs (account.ts aborts at this), so the token must outlive it. */
export const SERVER_READ_MS = 90_000;
/** shortcut: an approved write stops at 60 s so its 2-minute token still has a margin, upgrade if writes need longer. */
export const SERVER_WRITE_MS = 60_000;

/**
 * False unless the token outlives a whole read plus 30 seconds. Core counts every failed validation against the
 * caller's address, and all users' server reads share the companion's one address.
 */
export function tokenUsable(token: string, now = Date.now(), runMs = SERVER_READ_MS): boolean {
  try {
    const payload = token.split('.')[1] ?? '';
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      exp?: unknown;
    };
    return typeof exp === 'number' && exp * 1000 - now > runMs + 30_000;
  } catch {
    return false;
  }
}

/** The flat arguments of a `look` call: an item and optionally a view of it (carried in `query`). */
function lookArgs(args: string): { itemId: string; viewId: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(args);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { operation, itemId, query } = parsed as Record<string, unknown>;
    return operation === 'look' && typeof itemId === 'string'
      ? { itemId, viewId: typeof query === 'string' ? query : '' }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Asks Core for a PNG of one view with the pet's turn token. Core decides whether this install shows pictures at all,
 * checks the pet may read the item, and draws the view with its own short-lived token; any refusal reads as "no picture".
 */
export async function fetchViewPicture(
  apiUrl: string,
  token: string,
  itemId: string,
  viewId: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array | undefined> {
  const url = new URL(
    `api/v1/items/${encodeURIComponent(itemId)}/look`,
    apiUrl.replace(/\/?$/u, '/'),
  );
  url.searchParams.set('viewId', viewId);
  try {
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
    });
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') {
      await response.body?.cancel();
      return undefined;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > 2 * 1024 * 1024 ? undefined : bytes;
  } catch {
    return undefined;
  }
}

export function createServerTools(config: CompanionConfig): ServerTools | undefined {
  if (config.serverTools === 'off') return undefined;
  return {
    mode: config.serverTools,
    async run(input, signal, write = false) {
      // A write has no app fallback, so the outcomes that would hand a read back become failures.
      const fallback: ServerToolOutcome = write
        ? {
            kind: 'result',
            text: 'Nix refused the approval, so nothing changed. Ask the owner to approve the request again.',
            success: false,
            lockedContent: false,
            image: '',
          }
        : { kind: 'app' };
      if (!tokenUsable(input.token, Date.now(), write ? SERVER_WRITE_MS : SERVER_READ_MS))
        return fallback;
      // A 401 surfaces; the turn token is never refreshed.
      const tokens = {
        getAccessToken: () => input.token,
        refreshAccessToken: () => Promise.resolve(null),
      };
      const collab = createDirectCollabClient({ baseUrl: config.collabUrl, tokens });
      const core = createNixClient({ baseUrl: config.apiUrl, tokens });
      const ports: CompanionPorts = {
        core,
        collab,
        bodies: createCompanionBodies(collab),
        clock: ownerClock(input.timeZone),
        ids: defaultIds(),
        files: createServerFiles(core),
        canvas: createServerCanvas(config.collabUrl, input.token),
      };
      try {
        const look = lookArgs(input.args);
        if (look !== undefined && !write) {
          const seen = await lookAtItem({
            core,
            collabUrl: config.collabUrl,
            token: input.token,
            workspaceId: input.workspaceId,
            itemId: look.itemId,
            ...(look.viewId === '' ? {} : { viewId: look.viewId }),
            signal,
            render: (elements) => renderCanvasPng(elements),
            viewPicture: (itemId, viewId, stop) =>
              fetchViewPicture(config.apiUrl, input.token, itemId, viewId, stop),
          });
          return { kind: 'result', ...seen, unbounded: seen.unbounded === true };
        }
        const out = await runWorkspaceTool(ports, input.workspaceId, input.args, signal, {
          toolId: input.toolId,
          claimId: input.claimId,
          deferOpaqueViewSharingCheck: input.deferOpaqueViewSharingCheck === true,
          ...(input.fence === undefined ? {} : { fence: input.fence }),
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          webKnownUrls: new Set(input.webKnownUrls ?? []),
          webReadsWithoutCard: input.webReadsWithoutCard ?? 0,
        });
        return {
          kind: 'result',
          text: out.text,
          success: true,
          lockedContent: out.lockedContent,
          image: out.image ?? '',
          sourceItemIds: out.sourceItemIds ?? [],
          unbounded: out.unboundedSourceProvenance ?? out.sourceItemIds === undefined,
        };
      } catch (error) {
        // Ask mode: the owner approves the card in the app, which then runs the read with their session.
        if (error instanceof NeedsApp || error instanceof WebApprovalRequired) return fallback;
        if (error instanceof NixApiError && (error.status === 401 || error.status === 429))
          return write ? fallback : { kind: 'app', stopToken: true };
        // A dropped connection may have landed a write: it takes the uncertain text below.
        if (
          error instanceof NixApiError &&
          APP_CODES.has(error.code) &&
          !(write && error.code.startsWith('client.'))
        )
          return fallback;
        if (error instanceof WorkspaceToolRefusal)
          return {
            kind: 'result',
            text: error.message,
            success: false,
            lockedContent: error.lockedContent,
            image: '',
          };
        return {
          kind: 'result',
          text: 'The operation failed or its result is uncertain. Inspect Nix before retrying a write. Do not assume success.',
          success: false,
          lockedContent: false,
          image: '',
        };
      }
    },
  };
}
