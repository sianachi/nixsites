import { timingSafeEqual } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http';

import type { CompanionConfig } from '../core/config.ts';
import { CoreClient } from '../core/core-client.ts';
import { Manager, type ManagerDeps } from '../providers/manager.ts';
import { readBody } from '../shared/http.ts';
import { runPetCanvas } from '../tools/pet-canvas.ts';
import { runPetSheet } from '../tools/pet-sheet.ts';
import { createWorkspacePlanRpc } from '../tools/plan-workspace.ts';
import { createServerTools } from '../tools/server-tools.ts';
import { createLiveCalls } from './live-calls.ts';

export interface CompanionDeps extends ManagerDeps {
  /** Whether Core accepts the service credential; default a GET /healthz against NIX_COMPANION_API_URL. */
  ping?: (() => Promise<boolean>) | undefined;
}

export interface Companion {
  /** Mount this on any http server (or call it per request) to serve the companion routes. */
  readonly listener: RequestListener;
  readonly manager: Manager;
  readonly stopCalls: () => Promise<void>;
}

function json(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(`${JSON.stringify(value)}\n`);
}

function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function writable(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function readRouteRequest(req: IncomingMessage, limit: number): Promise<unknown> {
  try {
    const text = await readBody(req, limit);
    if (text !== undefined) {
      const input: unknown = JSON.parse(text);
      return input;
    }
  } catch {
    return undefined;
  }
}

export function createCompanion(config: CompanionConfig, deps: CompanionDeps = {}): Companion {
  const core = new CoreClient({
    baseUrl: config.apiUrl,
    secret: config.internalSecret,
    release: config.release,
    fetch: deps.fetch,
  });
  const calls = createLiveCalls({ fetch: deps.fetch, report: core.reportCallReceipt });
  const workspacePlan = createWorkspacePlanRpc(config, deps.fetch);
  const petRoutes = new Map<
    string,
    {
      run: (value: unknown, signal: AbortSignal) => Promise<unknown>;
      limit: number;
      invalid: string;
    }
  >([
    ['/v1/pets/call', { run: calls.run, limit: 256 << 10, invalid: 'invalid_call' }],
    [
      '/v1/pets/pet-workspace-plan',
      { run: workspacePlan, limit: 1_100_000, invalid: 'invalid_workspace_plan_request' },
    ],
    [
      '/v1/pets/pet-canvas',
      {
        run: (value) => runPetCanvas(value, config.collabUrl, config, deps.fetch),
        limit: 540 << 10,
        invalid: 'invalid_canvas_request',
      },
    ],
    [
      '/v1/pets/pet-sheet',
      {
        run: (value) => runPetSheet(value, config.collabUrl, deps.fetch, config),
        limit: 64 << 10,
        invalid: 'invalid_sheet_request',
      },
    ],
  ]);
  const manager = new Manager(config, {
    executeConversationTool: core.executeConversationTool,
    validateSharing: core.validateSharing,
    reportUsage: core.reportUsage,
    serverTools: createServerTools(config),
    ...deps,
  });
  const ping = deps.ping ?? ((): Promise<boolean> => core.ping(AbortSignal.timeout(3000)));

  const authenticated = (req: IncomingMessage): boolean => {
    const presented = req.headers['x-nix-internal-secret'];
    return (
      typeof presented === 'string' &&
      presented !== '' &&
      config.internalSecret !== '' &&
      sameSecret(presented, config.internalSecret)
    );
  };

  const listener: RequestListener = (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    void (async () => {
      if (path === '/healthz' || path === '/readyz') {
        if (req.method !== 'GET') {
          json(res, 405, { code: 'method_not_allowed' }, { Allow: 'GET' });
          return;
        }
        if (path === '/healthz') {
          json(res, 200, { status: 'healthy' });
          return;
        }
        const ready = writable(config.dataDir) && (await ping());
        json(res, ready ? 200 : 503, { status: ready ? 'ready' : 'not_ready' });
        return;
      }
      const route = petRoutes.get(path ?? '');
      if (path === '/v1/companion' || route !== undefined) {
        if (route !== undefined) res.setHeader('Cache-Control', 'no-store');
        if (req.method !== 'POST') {
          json(res, 405, { code: 'method_not_allowed' }, { Allow: 'POST' });
          return;
        }
        if (!authenticated(req)) {
          req.resume();
          json(res, 401, {
            code: 'internal_auth_required',
            detail: 'A trusted service credential is required.',
          });
          return;
        }
        if (route !== undefined) {
          const disconnect = new AbortController();
          const abandoned = () => {
            if (!res.writableFinished) disconnect.abort();
          };
          res.once('close', abandoned);
          try {
            const reply = await route.run(
              await readRouteRequest(req, route.limit),
              disconnect.signal,
            );
            if (res.destroyed) return;
            if (reply === undefined) json(res, 400, { code: route.invalid });
            else json(res, 200, reply);
          } finally {
            res.off('close', abandoned);
          }
        } else {
          await manager.serve(req, res);
        }
        return;
      }
      res.writeHead(404).end();
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  };
  return { listener, manager, stopCalls: calls.stop };
}

/** The standalone HTTP server. Closing it also stops the providers. */
export function createCompanionServer(
  config: CompanionConfig,
  deps: CompanionDeps = {},
): Server & Pick<Companion, 'stopCalls'> {
  const { listener, manager, stopCalls } = createCompanion(config, deps);
  const server = createServer(listener);
  server.on('close', () => {
    void stopCalls();
    manager.close();
  });
  return Object.assign(server, { stopCalls });
}
