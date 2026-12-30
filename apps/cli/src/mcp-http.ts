import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createNixClient, NixApiError, principal } from '@nix/api-client';
import { openSession, type FetchImpl, type Session } from './session.ts';

/**
 * The remote MCP endpoint (requirement 9): the workspace tools served over Streamable HTTP,
 * one `Authorization: Bearer nixpat_...` per request. Host filesystem tools remain stdio-only.
 *
 * Core stays the only authority. Every request opens (or reuses) a session for exactly the token
 * it carries, so a tool call reaches Core as that principal with that token's scopes and nothing
 * more; the process holds no profile, no shared credential and no state between requests beyond a
 * bounded cache of token providers keyed by a hash of the token, which exists only so Core's PAT exchange
 * is not repeated on every call. A missing bearer is refused before any server is built. The token
 * itself is never logged or echoed.
 *
 * An administrator can turn MCP off for the organisation (Settings). After the token exchange the
 * caller's `/me` says whether it is on (`features.mcpEnabled`; a Core that does not say is treated
 * as on), and an organisation that turned it off is refused with 403. The answer is cached per
 * token for {@link MCP_SWITCH_TTL_MS}, so tool calls do not each add a round trip and a change
 * takes at most that long to bite. Stdio MCP (`nixctl mcp`) runs on the person's own machine with
 * their own login, is not served by this endpoint and is deliberately not covered by the switch.
 *
 * A 401 points hosted connectors at Core's OAuth discovery (`resource_metadata`) when the public
 * origin is known. shortcut: that origin comes from one option, so a proxy that serves Nix on
 * several origins advertises only the configured one; revisit if installs need more than one.
 */
export interface McpHttpOptions {
  readonly apiUrl: string;
  readonly collabUrl?: string | undefined;
  /** The install's public origin; when set, 401s carry the OAuth protected-resource metadata link. */
  readonly publicOrigin?: string | undefined;
  /** The request path the endpoint answers on; everything else is 404. */
  readonly path?: string;
  readonly fetchImpl?: FetchImpl | undefined;
  /** How many distinct tokens keep a warm session; the least recently used is dropped past it. */
  readonly sessionCacheSize?: number;
  /** Test seam: the clock the organisation-switch cache uses. */
  readonly now?: () => number;
  /** Test seam: builds the tool server for a session. */
  readonly createServer?: (session: () => Promise<Session>) => Promise<McpServer>;
}

/** How long a token's organisation MCP switch is remembered. */
const MCP_SWITCH_TTL_MS = 30_000;
const MCP_OFF_MESSAGE = 'MCP is turned off for this organisation by an administrator.';

const BEARER = /^Bearer\s+(nixpat_[A-Za-z0-9._~+/=-]+)$/i;

const tokenKey = (token: string): string => createHash('sha256').update(token).digest('hex');

export function createMcpHttpHandler(
  options: McpHttpOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const path = options.path ?? '/mcp';
  const cacheSize = options.sessionCacheSize ?? 64;
  const sessions = new Map<string, Omit<Session, 'client'>>();

  const now = options.now ?? Date.now;
  const challenge = (invalidToken: boolean): string =>
    'Bearer realm="nix"' +
    (invalidToken ? ', error="invalid_token"' : '') +
    (options.publicOrigin
      ? `, resource_metadata="${options.publicOrigin}/.well-known/oauth-protected-resource/mcp"`
      : '');
  const switches = new Map<string, { readonly enabled: boolean; readonly until: number }>();

  // Requests for one credential that arrive together just after its answer expired share one read
  // of Core. Cleared when it settles, so a failed lookup is asked again by the next request.
  const lookups = new Map<string, Promise<boolean>>();

  /** Whether the caller's organisation allows MCP; throws only when Core cannot say. */
  const mcpEnabled = (key: string, session: Session): Promise<boolean> => {
    const known = switches.get(key);
    if (known !== undefined && known.until > now()) return Promise.resolve(known.enabled);
    const pending = lookups.get(key);
    if (pending !== undefined) return pending;
    const lookup = session.client
      .query(principal.currentPrincipal(), { forceRefresh: true })
      .then((me) => {
        const enabled = me.features.mcpEnabled;
        switches.delete(key);
        switches.set(key, { enabled, until: now() + MCP_SWITCH_TTL_MS });
        if (switches.size > cacheSize) {
          const oldest = switches.keys().next().value;
          if (oldest !== undefined) switches.delete(oldest);
        }
        return enabled;
      })
      .finally(() => {
        lookups.delete(key);
      });
    lookups.set(key, lookup);
    return lookup;
  };

  const sessionFor = (token: string): Session => {
    const key = tokenKey(token);
    const cached = sessions.get(key);
    if (cached !== undefined) {
      // Re-insert to mark it most recently used.
      sessions.delete(key);
      sessions.set(key, cached);
      // Keep the bearer warm, but every HTTP request must get fresh authorization and data.
      return {
        ...cached,
        client: createNixClient({ baseUrl: cached.endpoints.apiUrl, tokens: cached.tokens }),
      };
    }
    const session = openSession({
      profile: {
        apiUrl: options.apiUrl,
        token,
        ...(options.collabUrl === undefined ? {} : { collabUrl: options.collabUrl }),
      },
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
    sessions.set(key, {
      tokens: session.tokens,
      endpoints: session.endpoints,
      authKind: session.authKind,
    });
    if (sessions.size > cacheSize) {
      const oldest = sessions.keys().next().value;
      if (oldest !== undefined) sessions.delete(oldest);
    }
    return session;
  };

  const build =
    options.createServer ??
    // The tools are loaded with the first request that reaches them: the service runs on every
    // install, and one nobody connects an agent to should not hold the whole tool set in memory.
    (async (session: () => Promise<Session>) =>
      (await import('./mcp.ts')).createWorkspaceMcpServer({
        resolve: session,
        transport: 'http',
        publicOrigin: options.publicOrigin,
      }));

  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/healthz') {
      response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    if (url.pathname.startsWith('/mcp/pets/')) {
      const {
        createPetMcpServer,
        createPetPeerApi,
        PetPeerRequestError,
        peerBearer,
        peerIdAt,
        peerMode,
      } = await import('./mcp-peer.ts');
      const petId = peerIdAt(url.pathname);
      const token = peerBearer.exec(request.headers.authorization ?? '')?.[1];
      if (petId === undefined) {
        response.writeHead(404).end();
        return;
      }
      if (request.headers.origin !== undefined && request.headers.origin !== options.publicOrigin) {
        response.writeHead(403).end();
        return;
      }
      if (token === undefined) {
        peerUnauthorised(response);
        return;
      }
      const dispatch = createPetPeerApi(options, petId, token);
      try {
        const mode = peerMode.parse(await dispatch({ operation: 'probe' }));
        await serveTools(request, response, createPetMcpServer(mode.kind, dispatch));
      } catch (error) {
        if (error instanceof PetPeerRequestError && error.status === 401)
          peerUnauthorised(response);
        else if (!response.headersSent) response.writeHead(503).end();
      }
      return;
    }
    if (url.pathname !== path) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    const match = BEARER.exec(request.headers.authorization ?? '');
    if (match?.[1] === undefined) {
      response
        .writeHead(401, {
          'content-type': 'application/json',
          'www-authenticate': challenge(request.headers.authorization !== undefined),
        })
        .end(
          JSON.stringify({
            error: 'A personal access token is required: Authorization: Bearer nixpat_...',
          }),
        );
      return;
    }
    const session = sessionFor(match[1]);
    try {
      if (!(await mcpEnabled(tokenKey(match[1]), session))) {
        response
          .writeHead(403, { 'content-type': 'application/json' })
          .end(JSON.stringify({ code: 'mcp.disabled', error: MCP_OFF_MESSAGE }));
        return;
      }
    } catch (error) {
      // A refused token is the caller's to fix; anything else fails closed, because serving tools
      // without knowing the switch could outlast an administrator's "off".
      const unauthorised = error instanceof NixApiError && error.status === 401;
      response
        .writeHead(unauthorised ? 401 : 503, {
          'content-type': 'application/json',
          ...(unauthorised ? { 'www-authenticate': challenge(true) } : {}),
        })
        .end(
          JSON.stringify({
            error: unauthorised
              ? 'The personal access token was refused.'
              : 'Could not check whether MCP is allowed for this organisation.',
          }),
        );
      return;
    }
    await serveTools(request, response, await build(() => Promise.resolve(session)));
  };
}

function peerUnauthorised(response: ServerResponse): void {
  response
    .writeHead(401, {
      'content-type': 'application/json',
      'www-authenticate': 'Bearer realm="nix-pet"',
    })
    .end(
      JSON.stringify({ error: 'A live credential for this companion registration is required.' }),
    );
}

/** One disposable SDK transport per request, shared by the workspace and pet profiles. */
async function serveTools(
  request: IncomingMessage,
  response: ServerResponse,
  server: McpServer,
): Promise<void> {
  const { StreamableHTTPServerTransport } =
    await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  response.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(request, response);
  } catch {
    if (!response.headersSent) {
      response
        .writeHead(500, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: 'MCP request failed.' }));
    }
  }
}

/** Listens on `listen` (host:port) and answers MCP over HTTP until the process ends. */
export function startMcpHttpServer(
  options: McpHttpOptions & { readonly listen: string },
): Promise<Server> {
  const handler = createMcpHttpHandler(options);
  const server = createServer((request, response) => {
    void handler(request, response);
  });
  const separator = options.listen.lastIndexOf(':');
  const host = separator <= 0 ? '127.0.0.1' : options.listen.slice(0, separator);
  const port = Number(options.listen.slice(separator + 1));
  if (!Number.isInteger(port) || port <= 0)
    throw new Error(`Cannot listen on '${options.listen}'.`);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      // Diagnostics go to stderr by the stdio server's rule; here stdout is free, but the habit holds.
      process.stderr.write(
        `nixctl mcp listening on http://${host}:${String(port)}${options.path ?? '/mcp'}\n`,
      );
      resolve(server);
    });
  });
}
