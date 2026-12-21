import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';

import * as decoding from 'lib0/decoding';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Authorizer, ItemAuthorization } from '../auth/authorize.ts';
import type { TokenValidator } from '../auth/token.ts';
import { MESSAGE_NOTICE, CLOSE_CODES, PING, PONG } from './protocol.ts';
import {
  attachWebSocketServer,
  type JoinResult,
  type SessionHub,
  type SocketSession,
} from './server.ts';
import { createSessionAuthenticator } from './session-auth.ts';

/**
 * The handshake, exercised over real sockets against a real `ws` server and nothing else -
 * no Fastify, no database. What is under test is the contract G20 states: a connection
 * without permission is refused with the right close code, the user's token is forwarded to
 * the authorizer verbatim, and a revocation reaches a live socket within its bound.
 */

const ITEM = 'c1000000-0000-4000-8000-000000000031';
const TEMPLATE = 'c1000000-0000-4000-8000-000000000032';
const OPERATION = 'c1000000-0000-4000-8000-000000000033';
const DRAFT_ITEM = 'c1000000-0000-4000-8000-000000000034';

const GRANTED: ItemAuthorization = {
  tenantId: 'c1000000-0000-4000-8000-000000000001',
  principalId: 'c1000000-0000-4000-8000-000000000021',
  workspaceId: 'c1000000-0000-4000-8000-000000000011',
  canWrite: true,
  bodyKind: 'note',
};

const VALID_TOKENS: TokenValidator = {
  validate: (token) =>
    Promise.resolve(token === 'forged' ? null : { subject: 'someone', expiresAt: null }),
};

function acceptingHub(): SessionHub & { joined: SocketSession[]; messages: Uint8Array[] } {
  const joined: SocketSession[] = [];
  const messages: Uint8Array[] = [];
  return {
    joined,
    messages,
    join(session: SocketSession): Promise<JoinResult> {
      joined.push(session);
      return Promise.resolve({
        ok: true,
        docId: 'd1000000-0000-4000-8000-000000000041',
        schemaVersion: 1,
      });
    },
    handleMessage(_session, data): void {
      messages.push(data);
    },
    leave(): void {
      // Nothing to release in a test hub.
    },
  };
}

interface Harness {
  readonly url: string;
  readonly server: HttpServer;
}

const servers: HttpServer[] = [];
const sockets: WebSocket[] = [];

async function listen(options: {
  authorizer?: Authorizer;
  tokens?: TokenValidator;
  hub?: SessionHub;
  reauthMs?: number;
  authTimeoutMs?: number;
  maxPayloadBytes?: number;
  cacheTtlMs?: number;
  draftItems?: {
    authorize(
      token: string,
      templateId: string,
      operationId: string,
      sourceId: string,
    ): Promise<{
      itemId: string;
      tenantId: string;
      principalId: string;
      workspaceId: string;
      itemType: string;
      canRead: boolean;
      canWrite: boolean;
    }>;
  };
}): Promise<Harness> {
  const server = createHttpServer();
  servers.push(server);

  attachWebSocketServer(server, {
    sessions: createSessionAuthenticator({
      tokens: options.tokens ?? VALID_TOKENS,
      authorizer: options.authorizer ?? { authorize: () => Promise.resolve(GRANTED) },
      draftItems: options.draftItems,
      cacheTtlMs: options.cacheTtlMs ?? 1,
    }),
    hub: options.hub ?? acceptingHub(),
    reauthMs: options.reauthMs ?? 60_000,
    authTimeoutMs: options.authTimeoutMs,
    maxPayloadBytes: options.maxPayloadBytes,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The test server did not bind a port.');
  }

  return { url: `ws://127.0.0.1:${String(address.port)}`, server };
}

function connect(url: string, itemId: string = ITEM): WebSocket {
  const socket = new WebSocket(`${url}/documents/${itemId}/ws`);
  sockets.push(socket);
  return socket;
}

function closedWith(socket: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    socket.on('close', (code) => {
      resolve(code);
    });
  });
}

function nextMessage(socket: WebSocket): Promise<{ data: Buffer; isBinary: boolean }> {
  return new Promise((resolve) => {
    socket.once('message', (data, isBinary) => {
      resolve({ data: data as Buffer, isBinary });
    });
  });
}

function authFrame(token: string): string {
  return JSON.stringify({ type: 'auth', token, schemaVersion: 1 });
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
  vi.restoreAllMocks();
});

describe('the websocket handshake', () => {
  it('refuses a connection that never authenticates, within the timeout', async () => {
    const { url } = await listen({ authTimeoutMs: 50 });
    const socket = connect(url);

    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
  });

  it('refuses a first frame that is not the auth frame', async () => {
    const { url } = await listen({});
    const socket = connect(url);
    socket.on('open', () => {
      socket.send('hello');
    });

    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
  });

  it('refuses a token that does not validate, without asking Core', async () => {
    let asked = 0;
    const { url } = await listen({
      authorizer: {
        authorize: () => {
          asked += 1;
          return Promise.resolve(GRANTED);
        },
      },
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('forged'));
    });

    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
    expect(asked).toBe(0);
  });

  it('refuses a plan-dispatch token, without asking Core', async () => {
    let asked = 0;
    const { url } = await listen({
      authorizer: {
        authorize: () => {
          asked += 1;
          return Promise.resolve(GRANTED);
        },
      },
    });
    const payload = Buffer.from(JSON.stringify({ nix_pet_plan_request: 'r' })).toString(
      'base64url',
    );
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame(`h.${payload}.s`));
    });

    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
    expect(asked).toBe(0);
  });

  it('refuses a connection without read permission', async () => {
    const { url } = await listen({ authorizer: { authorize: () => Promise.resolve(null) } });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });

    expect(await closedWith(socket)).toBe(CLOSE_CODES.notFound);
  });

  it('answers a path that is not the endpoint with plain HTTP, never an upgrade', async () => {
    const { url } = await listen({});
    const socket = new WebSocket(`${url}/somewhere/else`);
    sockets.push(socket);

    const failed = await new Promise<boolean>((resolve) => {
      socket.on('error', () => {
        resolve(true);
      });
      socket.on('open', () => {
        resolve(false);
      });
    });

    expect(failed).toBe(true);
  });

  it('forwards the user token to the authorizer verbatim and answers ready', async () => {
    const forwarded: string[] = [];
    const { url } = await listen({
      authorizer: {
        authorize: (token) => {
          forwarded.push(token);
          return Promise.resolve(GRANTED);
        },
      },
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('the-user-token'));
    });

    const ready = JSON.parse((await nextMessage(socket)).data.toString('utf8')) as Record<
      string,
      unknown
    >;

    expect(forwarded).toEqual(['the-user-token']);
    expect(ready).toMatchObject({
      type: 'ready',
      docId: 'd1000000-0000-4000-8000-000000000041',
      mode: 'write',
      bodyKind: 'note',
      schemaVersion: 1,
    });
  });

  it('tells a reader they are a reader in the handshake answer', async () => {
    const { url } = await listen({
      authorizer: { authorize: () => Promise.resolve({ ...GRANTED, canWrite: false }) },
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });

    const ready = JSON.parse((await nextMessage(socket)).data.toString('utf8')) as Record<
      string,
      unknown
    >;

    expect(ready).toMatchObject({ mode: 'read' });
  });

  it('relays the hub refusal as the close code, schema pin included', async () => {
    const refusingHub: SessionHub = {
      join: () =>
        Promise.resolve({
          ok: false,
          closeCode: CLOSE_CODES.schemaMismatch,
          reason: 'This document is pinned to a newer schema.',
        }),
      handleMessage() {
        // Refused sessions never deliver messages.
      },
      leave() {
        // Nothing to release in a test hub.
      },
    };
    const { url } = await listen({ hub: refusingHub });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });

    expect(await closedWith(socket)).toBe(CLOSE_CODES.schemaMismatch);
  });

  it('routes binary frames to the hub once the session is established', async () => {
    const hub = acceptingHub();
    const { url } = await listen({ hub });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });
    await nextMessage(socket);

    socket.send(new Uint8Array([7, 8, 9]));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(hub.messages).toEqual([new Uint8Array([7, 8, 9])]);
  });

  it('resolves the draft WebSocket alias to its hidden provisioning body', async () => {
    const asked: string[] = [];
    const hub = acceptingHub();
    const { url } = await listen({
      hub,
      draftItems: {
        authorize: (token, templateId, operationId, sourceId) => {
          asked.push(token, templateId, operationId, sourceId);
          return Promise.resolve({
            itemId: DRAFT_ITEM,
            tenantId: GRANTED.tenantId,
            principalId: GRANTED.principalId,
            workspaceId: GRANTED.workspaceId,
            itemType: 'note',
            canRead: true,
            canWrite: true,
          });
        },
      },
    });
    const socket = new WebSocket(
      `${url}/templates/${TEMPLATE}/drafts/${OPERATION}/items/${ITEM}/ws`,
    );
    sockets.push(socket);
    socket.on('open', () => {
      socket.send(authFrame('draft-editor-token'));
    });

    const ready = JSON.parse((await nextMessage(socket)).data.toString('utf8')) as Record<
      string,
      unknown
    >;

    expect(asked).toEqual(['draft-editor-token', TEMPLATE, OPERATION, ITEM]);
    expect(ready).toMatchObject({ type: 'ready', mode: 'write', bodyKind: 'note' });
    expect(hub.joined[0]).toMatchObject({
      itemId: DRAFT_ITEM,
      authorizationKey: `draft:${TEMPLATE}:${OPERATION}:${ITEM}`,
    });
  });

  it('closes an expired token with 4401 and reauthorizes a fresh-token reconnect through Core', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const expiresAt = now + 60_000;
    let canWrite = true;
    const asked: { token: string; itemId: string }[] = [];
    const { url } = await listen({
      tokens: {
        validate: (token) =>
          Promise.resolve({
            subject: 'someone',
            expiresAt: token === 'expiring-token' ? expiresAt : expiresAt + 60_000,
          }),
      },
      authorizer: {
        authorize: (token, itemId) => {
          asked.push({ token, itemId });
          return Promise.resolve({ ...GRANTED, canWrite });
        },
      },
      cacheTtlMs: 60_000,
      reauthMs: 25,
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('expiring-token'));
    });
    const ready = JSON.parse((await nextMessage(socket)).data.toString('utf8')) as Record<
      string,
      unknown
    >;
    expect(ready).toMatchObject({ type: 'ready', mode: 'write' });

    const expired = closedWith(socket);
    now = expiresAt;
    expect(await expired).toBe(4401);

    canWrite = false;
    const reconnect = connect(url);
    reconnect.on('open', () => {
      reconnect.send(authFrame('fresh-token'));
    });
    const freshReady = JSON.parse((await nextMessage(reconnect)).data.toString('utf8')) as Record<
      string,
      unknown
    >;
    expect(freshReady).toMatchObject({ type: 'ready', mode: 'read' });
    expect(reconnect.readyState).toBe(WebSocket.OPEN);
    expect(asked).toEqual([
      { token: 'expiring-token', itemId: ITEM },
      { token: 'fresh-token', itemId: ITEM },
    ]);
  });

  it('closes with 4401 when token validation fails before its recorded expiry', async () => {
    const expiresAt = Date.now() + 60_000;
    let valid = true;
    let asked = 0;
    const { url } = await listen({
      tokens: {
        validate: () => Promise.resolve(valid ? { subject: 'someone', expiresAt } : null),
      },
      authorizer: {
        authorize: () => {
          asked += 1;
          return Promise.resolve(GRANTED);
        },
      },
      reauthMs: 25,
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('invalidated-token'));
    });
    await nextMessage(socket);

    const invalidated = closedWith(socket);
    valid = false;
    expect(await invalidated).toBe(4401);
    expect(asked).toBe(1);
  });

  it('closes a live socket whose authorization was revoked with 4403, within the re-check bound', async () => {
    let granted = true;
    let asked = 0;
    const { url } = await listen({
      authorizer: {
        authorize: () => {
          asked += 1;
          return Promise.resolve(granted ? GRANTED : null);
        },
      },
      reauthMs: 25,
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });
    await nextMessage(socket);

    granted = false;

    expect(await closedWith(socket)).toBe(4403);
    expect(asked).toBeGreaterThanOrEqual(2);
  });

  it('closes a live socket when the item moves, even if the actor can access both workspaces', async () => {
    let workspaceId = GRANTED.workspaceId;
    const { url } = await listen({
      authorizer: { authorize: () => Promise.resolve({ ...GRANTED, workspaceId }) },
      reauthMs: 25,
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });
    await nextMessage(socket);
    workspaceId = 'c1000000-0000-4000-8000-000000000012';
    expect(await closedWith(socket)).toBe(CLOSE_CODES.revoked);
  });

  it('closes as unavailable, not revoked, when Core cannot confirm a live session', async () => {
    let reachable = true;
    const { url } = await listen({
      authorizer: {
        authorize: () => Promise.resolve(reachable ? GRANTED : 'unavailable'),
      },
      reauthMs: 25,
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });
    await nextMessage(socket);

    reachable = false;

    // Still closed: nothing outlives a permission nobody could confirm. But 4403 would tell the
    // client its access was revoked, and it would discard its cached body and unsaved drafts.
    expect(await closedWith(socket)).toBe(CLOSE_CODES.unavailable);
  });

  it('refuses a handshake as unavailable when Core cannot answer it', async () => {
    const { url } = await listen({
      authorizer: { authorize: () => Promise.resolve('unavailable') },
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });

    expect(await closedWith(socket)).toBe(CLOSE_CODES.unavailable);
  });

  it('tells a draft refusal from Core failing to answer about the draft', async () => {
    const draftPath = (url: string) =>
      new WebSocket(`${url}/templates/${TEMPLATE}/drafts/${OPERATION}/items/${DRAFT_ITEM}/ws`);
    const failing = (status: number) =>
      listen({
        draftItems: {
          authorize: () => Promise.reject(Object.assign(new Error('Core said no.'), { status })),
        },
      });

    for (const [status, code] of [
      [503, CLOSE_CODES.unavailable],
      [404, CLOSE_CODES.notFound],
    ] as const) {
      const { url } = await failing(status);
      const socket = draftPath(url);
      sockets.push(socket);
      socket.on('open', () => {
        socket.send(authFrame('valid'));
      });
      expect(await closedWith(socket)).toBe(code);
    }
  });

  it('downgrades a live writer to a reader with a notice, not a disconnect', async () => {
    let canWrite = true;
    const { url } = await listen({
      authorizer: { authorize: () => Promise.resolve({ ...GRANTED, canWrite }) },
      reauthMs: 25,
    });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });
    await nextMessage(socket);

    canWrite = false;
    const notice = await nextMessage(socket);

    expect(notice.isBinary).toBe(true);
    const decoder = decoding.createDecoder(new Uint8Array(notice.data));
    expect(decoding.readVarUint(decoder)).toBe(MESSAGE_NOTICE);
    expect(JSON.parse(decoding.readVarString(decoder))).toMatchObject({ code: 'read_only' });
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('leaves the hub when the client disconnects while its join is still running', async () => {
    // Without this, the close handler runs before a session exists and has nothing to leave, the
    // join then attaches a socket that is already gone, and the document holds it forever: never
    // idle, never evicted, its ownership claim and its capacity never released.
    let joinStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      joinStarted = resolve;
    });
    let finishJoin: () => void = () => undefined;
    const left: SocketSession[] = [];
    const hub: SessionHub = {
      join: () => {
        joinStarted();
        return new Promise<JoinResult>((resolve) => {
          finishJoin = () => {
            resolve({ ok: true, docId: 'd1000000-0000-4000-8000-000000000041', schemaVersion: 1 });
          };
        });
      },
      handleMessage: () => undefined,
      leave: (session) => {
        left.push(session);
      },
    };
    const { url } = await listen({ hub });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });

    await started;
    const closed = closedWith(socket);
    socket.close();
    await closed;
    await new Promise((settle) => setTimeout(settle, 20));
    finishJoin();

    await until(() => left.length > 0);
    expect(left).toHaveLength(1);
  });

  it('closes a connection whose frame is over the payload ceiling, before authentication', async () => {
    const { url } = await listen({ maxPayloadBytes: 1024 });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send('x'.repeat(4096));
    });

    // 1009 is the protocol's "message too big": `ws` refuses the frame before buffering it whole.
    expect(await closedWith(socket)).toBe(1009);
  });

  it('joins once when a client sends its auth frame twice', async () => {
    const hub = acceptingHub();
    const { url } = await listen({ hub });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
      socket.send(authFrame('valid'));
    });

    await nextMessage(socket);
    await new Promise((settle) => setTimeout(settle, 50));

    expect(hub.joined).toHaveLength(1);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) return;
    await new Promise((settle) => setTimeout(settle, 10));
  }
}

describe('a standing session', () => {
  const OTHER = 'c1000000-0000-4000-8000-000000000022';

  /** Tokens named `<principal>:<lifetime ms>`, so a test says who and for how long. */
  function lifetimes(): TokenValidator {
    const expiries = new Map<string, number>();
    return {
      validate: (token) => {
        if (token === 'forged') return Promise.resolve(null);
        const expiresAt = expiries.get(token) ?? Date.now() + Number(token.split(':')[1]);
        expiries.set(token, expiresAt);
        return Promise.resolve({ subject: token, expiresAt });
      },
    };
  }

  async function stand(options: Parameters<typeof listen>[0], token: string): Promise<WebSocket> {
    const { url } = await listen({ tokens: lifetimes(), ...options });
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame(token));
    });
    await nextMessage(socket);
    return socket;
  }

  it('offers a heartbeat and answers it', async () => {
    const { url } = await listen({});
    const socket = connect(url);
    socket.on('open', () => {
      socket.send(authFrame('valid'));
    });
    expect(JSON.parse((await nextMessage(socket)).data.toString())).toMatchObject({
      heartbeat: true,
    });
    socket.send(PING);
    expect((await nextMessage(socket)).data.toString()).toBe(PONG);
  });

  it('outlives its first token once renewed, and holds the new one', async () => {
    const hub = acceptingHub();
    const socket = await stand({ hub, reauthMs: 50 }, 'me:200');
    socket.send(authFrame('me:60000'));
    const answer = JSON.parse((await nextMessage(socket)).data.toString()) as {
      type: string;
      expiresInMs: number;
    };
    expect(answer.type).toBe('renewed');
    expect(answer.expiresInMs).toBeGreaterThan(50_000);

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(hub.joined).toHaveLength(1);
    expect(hub.joined[0]?.token).toBe('me:60000');
  });

  it('still closes at expiry without a renewal', async () => {
    const socket = await stand({ reauthMs: 50 }, 'me:200');
    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
  });

  it.each([
    ['a token that does not validate', 'forged'],
    ['a token of another principal', 'other:60000'],
    [
      'a plan-dispatch token',
      `h.${Buffer.from(JSON.stringify({ nix_pet_plan_request: 'r' })).toString('base64url')}.s`,
    ],
  ])('closes on %s', async (_name, token) => {
    const hub = acceptingHub();
    const socket = await stand(
      {
        hub,
        authorizer: {
          authorize: (asked) =>
            Promise.resolve(
              asked.startsWith('other') ? { ...GRANTED, principalId: OTHER } : GRANTED,
            ),
        },
      },
      'me:60000',
    );
    socket.send(authFrame(token));
    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
    expect(hub.joined[0]?.token).toBe('me:60000');
  });

  it('closes as revoked when Core refuses the renewed token', async () => {
    const socket = await stand(
      {
        authorizer: {
          authorize: (asked) => Promise.resolve(asked === 'me:60000' ? GRANTED : null),
        },
      },
      'me:60000',
    );
    socket.send(authFrame('me:70000'));
    expect(await closedWith(socket)).toBe(CLOSE_CODES.revoked);
  });

  it('keeps the old token and its expiry when Core cannot judge the new one', async () => {
    const hub = acceptingHub();
    const socket = await stand(
      {
        hub,
        reauthMs: 300,
        authorizer: {
          authorize: (asked) => Promise.resolve(asked === 'me:200' ? GRANTED : 'unavailable'),
        },
      },
      'me:200',
    );
    socket.send(authFrame('me:60000'));
    expect(await closedWith(socket)).toBe(CLOSE_CODES.unauthenticated);
    expect(hub.joined[0]?.token).toBe('me:200');
  });

  it('hears nothing more from a client it has cut off, whatever that client goes on sending', async () => {
    const hub = acceptingHub();
    let allowed = true;
    const socket = await stand(
      {
        hub,
        reauthMs: 50,
        authorizer: { authorize: () => Promise.resolve(allowed ? GRANTED : null) },
      },
      'me:60000',
    );
    socket.send(new Uint8Array([1]));
    await vi.waitFor(() => {
      expect(hub.messages).toHaveLength(1);
    });

    // A client that ignores the close frame: the transport stays open and keeps writing.
    const raw = (socket as unknown as { _socket: { write: (bytes: Uint8Array) => void } })._socket;
    const refused = new Promise<void>((resolve) => {
      const poll = setInterval(() => {
        if (hub.joined[0]?.socket.readyState === WebSocket.CLOSING) {
          clearInterval(poll);
          resolve();
        }
      }, 1);
    });
    Object.assign(socket, { close: () => undefined });
    allowed = false;
    await refused;
    // One masked binary frame holding a single byte, with an all-zero mask.
    raw.write(new Uint8Array([0x82, 0x81, 0, 0, 0, 0, 2]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(hub.messages).toHaveLength(1);
  });
});
