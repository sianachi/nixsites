import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWorkspaceMcpServer } from './mcp.ts';
import { operationById } from '@nix/api-client';
import { CONFIRM_TOOLS, CORE_TOOLS, toolHints } from './mcp-actions.ts';
import { openSession, type FetchImpl } from './session.ts';

const API = 'http://nix.test';
const WORKSPACE = '22222222-2222-4222-8222-222222222222';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('nixctl mcp workspace tools', () => {
  it('publishes the workspace administration surface without credential arguments', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const tools = await connected.client.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([...CORE_TOOLS].sort());
      expect(JSON.stringify(tools)).not.toContain('token');
      expect(JSON.stringify(tools)).not.toContain('authorization');
    } finally {
      await connected.close();
    }
  });

  it('searches the people directory and preserves invitation eligibility in the result', async () => {
    const fetchImpl: FetchImpl = (input) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'jwt-owner',
            tokenType: 'Bearer',
            expiresInSeconds: 600,
          }),
        );
      }
      expect(url.pathname).toBe(`/api/v1/workspaces/${WORKSPACE}/invitees`);
      expect(url.searchParams.get('query')).toBe('Ada');
      expect(url.searchParams.get('cursor')).toBe('next');
      return Promise.resolve(
        Response.json({
          items: [
            {
              principalId: WORKSPACE,
              displayName: 'Ada',
              email: null,
              canInvite: false,
              cannotInviteReason: 'email_missing',
            },
          ],
          nextCursor: null,
        }),
      );
    };
    vi.stubGlobal('fetch', fetchImpl);
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'list_workspace_invitees',
        arguments: { workspaceId: WORKSPACE, query: ' Ada ', cursor: 'next' },
      });
      expect(result.isError).toBeFalsy();
      expect(JSON.stringify(result.content)).toContain('email_missing');
    } finally {
      await connected.close();
    }
  });

  it('requires explicit confirmation before a blueprint build reaches the API', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const result = await connected.client.callTool({
        name: 'blueprint_build',
        arguments: {
          specJson: JSON.stringify({
            version: 1,
            title: 'Draft',
            summary: '',
            root: { id: 'root', title: 'Draft' },
          }),
          workspaceId: WORKSPACE,
          confirm: false,
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('confirm: true');
    } finally {
      await connected.close();
    }
  });

  it('exposes habit writes through the authenticated API session', async () => {
    const habitId = '11111111-1111-4111-8111-111111111111';
    const requests: { method: string; url: string; body: unknown }[] = [];
    const connected = await connect('owner', (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'jwt-owner',
            tokenType: 'Bearer',
            expiresInSeconds: 600,
          }),
        );
      }
      requests.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(
        Response.json({
          id: '22222222-2222-4222-8222-222222222222',
          occurredOn: '2026-09-14',
          completed: true,
          quantity: 2,
        }),
      );
    });
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Response.json({
          accessToken: 'jwt-owner',
          tokenType: 'Bearer',
          expiresInSeconds: 600,
        });
      }
      requests.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Response.json({
        id: '22222222-2222-4222-8222-222222222222',
        occurredOn: '2026-09-14',
        completed: true,
        quantity: 2,
      });
    });
    try {
      const result = await connected.client.callTool({
        name: 'check_in_habit',
        arguments: { habitId, occurredOn: '2026-09-14', completed: true, quantity: 2 },
      });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      expect(requests).toEqual([
        {
          method: 'PUT',
          url: `http://nix.test/api/v1/items/${habitId}/habit/check-ins/2026-09-14`,
          body: { completed: true, quantity: 2 },
        },
      ]);
    } finally {
      await connected.close();
    }
  });

  it('does not discover or dispatch retired template operations', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const tools = await connected.client.listTools();
      expect(tools.tools.some((tool) => tool.name.includes('template'))).toBe(false);
      for (const name of ['apply_template', 'begin_template_draft', 'resume_template_file_copy']) {
        const result = await connected.client.callTool({ name, arguments: {} }).catch(() => null);
        expect(result === null || result.isError === true).toBe(true);
      }
    } finally {
      await connected.close();
    }
  });

  it('carries only exchanged JWTs and preserves Core authorization between two principals', async () => {
    const authorizationHeaders: string[] = [];
    const fetchImpl: FetchImpl = (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        if (typeof init?.body !== 'string') {
          return Promise.reject(new Error('Expected a JSON exchange body.'));
        }
        const body = JSON.parse(init.body) as { token: string };
        return Promise.resolve(
          Response.json({
            accessToken: body.token === 'nixpat_owner' ? 'jwt-owner' : 'jwt-outsider',
            tokenType: 'Bearer',
            expiresInSeconds: 600,
          }),
        );
      }

      const headers = new Headers(init?.headers);
      const authorization = headers.get('authorization') ?? '';
      authorizationHeaders.push(authorization);
      if (authorization === 'Bearer jwt-owner') {
        return Promise.resolve(Response.json({ items: [workspace()], nextCursor: null }));
      }
      return Promise.resolve(
        Response.json(
          { code: 'workspaces.not_found', detail: 'No workspace is visible.' },
          { status: 403 },
        ),
      );
    };
    vi.stubGlobal('fetch', fetchImpl);

    const owner = await connect('owner', fetchImpl);
    const outsider = await connect('outsider', fetchImpl);
    try {
      const allowed = await owner.client.callTool({ name: 'list_workspaces', arguments: {} });
      const refused = await outsider.client.callTool({ name: 'list_workspaces', arguments: {} });

      expect(allowed.isError, JSON.stringify(allowed)).not.toBe(true);
      expect(JSON.stringify(allowed.content)).toContain(WORKSPACE);
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('status 403');
      expect(authorizationHeaders).toEqual(['Bearer jwt-owner', 'Bearer jwt-outsider']);
      expect(JSON.stringify({ allowed, refused, authorizationHeaders })).not.toContain('nixpat_');
    } finally {
      await owner.close();
      await outsider.close();
    }
  });

  it('bounds paging inputs and requires confirm true for destructive tools', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const oversizedCursor = await connected.client.callTool({
        name: 'list_workspace_members',
        arguments: { workspaceId: WORKSPACE, cursor: 'x'.repeat(513) },
      });
      const unconfirmed = await connected.client.callTool({
        name: 'leave_workspace',
        arguments: { workspaceId: WORKSPACE },
      });
      expect(oversizedCursor.isError).toBe(true);
      expect(unconfirmed.isError).toBe(true);
    } finally {
      await connected.close();
    }
  });

  it('routes document import recovery through Core and requires explicit cancel confirmation', async () => {
    const importId = 'a1111111-1111-4111-8111-111111111111';
    const operationId = 'a2222222-2222-4222-8222-222222222222';
    const calls: string[] = [];
    const fetchMock: FetchImpl = async (url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/public/v1/auth/token')) {
        return Response.json({
          accessToken: 'jwt-owner',
          tokenType: 'Bearer',
          expiresInSeconds: 600,
        });
      }
      if (url.endsWith(`/api/v1/imports/${importId}`) && (init?.method ?? 'GET') === 'GET') {
        return Response.json({
          id: importId,
          workspaceId: WORKSPACE,
          uploadId: 'a3333333-3333-4333-8333-333333333333',
          parentId: null,
          format: 'txt',
          title: 'notes',
          status: 'preview_ready',
          previewOperationId: operationId,
          commitOperationId: null,
          itemCount: 1,
          assetCount: 0,
          loss: [],
          omissions: [],
          rootItemId: null,
          failureCode: null,
          expiresAt: '2026-09-01T01:00:00Z',
          completedAt: null,
        });
      }
      if (url.endsWith(`/api/v1/imports/${importId}/commit`)) {
        return Response.json(
          {
            id: operationId,
            kind: 'import.commit',
            status: 'queued',
            result: null,
            errorCode: null,
            errorDetail: null,
            attempts: 0,
            cancellationRequested: false,
            createdAt: '2026-09-01T00:00:00Z',
            completedAt: null,
          },
          { status: 202 },
        );
      }
      if (url.endsWith(`/api/v1/imports/${importId}`) && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      return unexpectedRequest();
    };
    vi.stubGlobal('fetch', fetchMock);
    const connected = await connect('owner', fetchMock);
    try {
      const state = await connected.client.callTool({
        name: 'get_document_import',
        arguments: { importId },
      });
      const receipt = await connected.client.callTool({
        name: 'commit_document_import',
        arguments: { importId, wait: false },
      });
      const unconfirmed = await connected.client.callTool({
        name: 'cancel_document_import',
        arguments: { importId },
      });
      const cancelled = await connected.client.callTool({
        name: 'cancel_document_import',
        arguments: { importId, confirm: true },
      });
      expect(state.isError, JSON.stringify({ state, calls })).not.toBe(true);
      expect(JSON.stringify(state.content)).toContain('preview_ready');
      expect(receipt.isError).not.toBe(true);
      expect(JSON.stringify(receipt.content)).toContain(operationId);
      expect(unconfirmed.isError).toBe(true);
      expect(cancelled.isError).not.toBe(true);
      expect(calls.slice(1).map((call) => call.replace(API, ''))).toEqual([
        `GET /api/v1/imports/${importId}`,
        `POST /api/v1/imports/${importId}/commit`,
        `DELETE /api/v1/imports/${importId}`,
      ]);
      expect(JSON.stringify({ state, receipt, cancelled })).not.toContain('uploadUrl');
    } finally {
      await connected.close();
    }
  });

  it('previews a pending pet tool call through pet_tool_run without claiming or executing it', async () => {
    const workspaceId = '22222222-2222-4222-8222-222222222222';
    const petId = '33333333-3333-4333-8333-333333333333';
    const toolId = 'tool-1';
    const requests: { method: string; url: string; body: unknown }[] = [];
    const toolArguments = JSON.stringify({
      operation: 'list_items',
      itemId: '',
      parentId: '',
      title: '',
      markdown: '',
      query: '',
      propertiesJson: '',
    });
    const fetchImpl: FetchImpl = (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      }
      requests.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(
        Response.json({
          provider: 'anthropic',
          status: 'connected',
          reason: 'Connected',
          canConnect: false,
          tools: [
            { id: toolId, arguments: toolArguments, status: 'pending', result: '', claimId: '' },
          ],
        }),
      );
    };
    vi.stubGlobal('fetch', fetchImpl);
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'pet_tool_run',
        arguments: { workspaceId, petId, toolId, decision: 'preview' },
      });
      const runtimeCalls = requests.filter((request) => request.url.endsWith('/pets/runtime'));
      expect(runtimeCalls).toHaveLength(1);
      expect(runtimeCalls[0]?.body).toMatchObject({ operation: 'read' });
      expect(result.isError).not.toBe(true);
      const content = result.content as { type: string; text: string }[];
      expect(JSON.parse(content[0]?.text ?? '')).toMatchObject({
        toolId,
        status: 'pending',
        preview: {
          headline: 'I will list the top-level items in this workspace to find what to work on.',
          counts: { writes: 0 },
        },
      });
    } finally {
      await connected.close();
    }
  });

  it('forwards pet_runtime tool_claim/tool_result through the same request shape as the CLI', async () => {
    const workspaceId = '22222222-2222-4222-8222-222222222222';
    const petId = '33333333-3333-4333-8333-333333333333';
    const toolId = 'tool-1';
    const requests: { method: string; url: string; body: Record<string, unknown> }[] = [];
    const fetchImpl: FetchImpl = (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      }
      const body = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Record<
        string,
        unknown
      >;
      requests.push({ method: init?.method ?? 'GET', url, body });
      return Promise.resolve(
        Response.json({
          provider: 'anthropic',
          status: 'connected',
          reason: 'Connected',
          canConnect: false,
          mode: body.mode,
        }),
      );
    };
    vi.stubGlobal('fetch', fetchImpl);
    const connected = await connect('owner', fetchImpl);
    try {
      const claim = await connected.client.callTool({
        name: 'pet_runtime',
        arguments: {
          operation: 'tool_claim',
          workspaceId,
          petId,
          toolId,
          requestId: 'req-1',
        },
      });
      const result = await connected.client.callTool({
        name: 'pet_runtime',
        arguments: {
          operation: 'tool_result',
          workspaceId,
          petId,
          toolId,
          requestId: 'req-1',
          toolResult: 'done',
          toolSuccess: true,
        },
      });
      expect(claim.isError).not.toBe(true);
      expect(result.isError).not.toBe(true);
      const runtimeCalls = requests.filter((request) => request.url.endsWith('/pets/runtime'));
      expect(runtimeCalls.map((call) => call.body.operation)).toEqual([
        'tool_claim',
        'tool_result',
      ]);
      expect(runtimeCalls[0]?.body).toMatchObject({
        workspaceId,
        petId,
        toolId,
        requestId: 'req-1',
      });
      expect(runtimeCalls[1]?.body).toMatchObject({
        toolId,
        requestId: 'req-1',
        toolResult: 'done',
        toolSuccess: true,
        mode: '',
      });
    } finally {
      await connected.close();
    }
  });

  it('forwards pet_runtime watch as a GET long-poll with after as a query parameter', async () => {
    const workspaceId = '22222222-2222-4222-8222-222222222222';
    const petId = '33333333-3333-4333-8333-333333333333';
    const requests: { method: string; url: string }[] = [];
    const fetchImpl: FetchImpl = (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      }
      requests.push({ method: init?.method ?? 'GET', url });
      return Promise.resolve(
        Response.json({
          provider: 'anthropic',
          status: 'connected',
          reason: 'Connected',
          canConnect: false,
          revision: 9,
        }),
      );
    };
    vi.stubGlobal('fetch', fetchImpl);
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'pet_runtime',
        arguments: {
          operation: 'watch',
          workspaceId,
          petId,
          after: 5,
          rootItemId: workspaceId,
        },
      });
      expect(result.isError).not.toBe(true);
      const watchCall = requests.find((request) =>
        request.url.includes('/pets/runtime/note/watch'),
      );
      expect(watchCall?.method).toBe('GET');
      const query = new URL(watchCall?.url ?? '').searchParams;
      expect(query.get('workspaceId')).toBe(workspaceId);
      expect(query.get('petId')).toBe(petId);
      expect(query.has('mode')).toBe(false);
      expect(query.get('after')).toBe('5');
      expect(query.get('rootItemId')).toBe(workspaceId);
    } finally {
      await connected.close();
    }
  });

  it('rejects pet_runtime tool_claim without a toolId before contacting the service', async () => {
    const requests: string[] = [];
    const fetchImpl: FetchImpl = (url) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      }
      requests.push(url);
      return unexpectedRequest();
    };
    vi.stubGlobal('fetch', fetchImpl);
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'pet_runtime',
        arguments: {
          operation: 'tool_claim',
          workspaceId: '22222222-2222-4222-8222-222222222222',
          petId: '33333333-3333-4333-8333-333333333333',
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('Provide --tool-id.');
      expect(requests.filter((url) => url.endsWith('/pets/runtime'))).toHaveLength(0);
    } finally {
      await connected.close();
    }
  });
});

describe('nixctl mcp notification, reminder and automation tools', () => {
  const RULE = '33333333-3333-4333-8333-333333333333';
  const ITEM = '11111111-1111-4111-8111-111111111111';
  const LIFE_TOOLS = [
    'list_notifications',
    'mark_notification_read',
    'mark_all_notifications_read',
    'get_notification_preferences',
    'set_notification_preferences',
    'set_reminder',
    'clear_reminder',
    'list_automations',
    'get_automation',
    'create_automation',
    'update_automation',
    'set_automation_enabled',
    'delete_automation',
    'list_automation_runs',
    'run_automation',
    'test_automation',
  ];

  function automationRule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: RULE,
      workspaceId: WORKSPACE,
      name: 'Morning review',
      enabled: true,
      scopeItemId: null,
      trigger: { type: 'schedule', freq: 'daily', interval: 1, time: '08:00' },
      conditions: [],
      actions: [{ type: 'notify', title: 'Review', body: '' }],
      revision: 4,
      consecutiveFailures: 0,
      disabledReason: null,
      lastRunAt: null,
      createdAt: '2026-09-30T12:00:00Z',
      updatedAt: '2026-09-30T12:00:00Z',
      ...overrides,
    };
  }

  function stub(respond: (method: string, path: string) => Response): {
    fetchImpl: FetchImpl;
    calls: { method: string; path: string; body: unknown }[];
  } {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const fetchImpl: FetchImpl = (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      }
      const method = init?.method ?? 'GET';
      const path = new URL(url).pathname;
      calls.push({
        method,
        path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(respond(method, path));
    };
    vi.stubGlobal('fetch', fetchImpl);
    return { fetchImpl, calls };
  }

  it('keeps every new tool input schema within the 4800-byte tool budget', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const text = (result: unknown) =>
        (result as { content: { text: string }[] }).content.map((part) => part.text).join('');
      for (const name of LIFE_TOOLS) {
        const found = JSON.parse(
          text(
            await connected.client.callTool({
              name: 'find_nix_action',
              arguments: { query: name.replaceAll('_', ' '), limit: 20 },
            }),
          ),
        ) as { tools: { tool: string; inputSchema: unknown }[] };
        const tool = found.tools.find((entry) => entry.tool === name);
        expect(tool, name).toBeDefined();
        expect(JSON.stringify(tool?.inputSchema).length, name).toBeLessThanOrEqual(4800);
      }
    } finally {
      await connected.close();
    }
  });

  it('keeps background routines off through direct, merged and generic MCP writes', async () => {
    const actions = [{ type: 'start_pet_run', brief: 'Check progress' }];
    const trigger = { type: 'schedule', freq: 'daily', interval: 1, time: '08:00' };
    const rule = {
      name: 'Review',
      enabled: true,
      scopeItemId: WORKSPACE,
      trigger,
      conditions: [],
      actions,
    };
    const { fetchImpl, calls } = stub(() =>
      Response.json(automationRule({ ...rule, enabled: false })),
    );
    const connected = await connect('owner', fetchImpl);
    try {
      const denied = async (name: string, args: Record<string, unknown>) => {
        const result = await connected.client.callTool({ name, arguments: args });
        expect(result.isError, name).toBe(true);
        expect(JSON.stringify(result.content), name).toContain('disabled draft');
      };
      await denied('create_automation', { workspaceId: WORKSPACE, ...rule, confirm: true });
      await denied('update_automation', { ruleId: RULE, enabled: true, confirm: true });
      await denied('set_automation_enabled', { ruleId: RULE, enabled: true, confirm: true });
      await denied('run_nix_action', {
        operationId: 'CreateAutomation',
        path: { workspaceId: WORKSPACE },
        body: rule,
        confirm: true,
      });
      await denied('run_nix_action', {
        operationId: 'UpdateAutomation',
        path: { ruleId: RULE },
        body: { expectedRevision: 4, rule },
        confirm: true,
      });
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
      const saved = await connected.client.callTool({
        name: 'create_automation',
        arguments: { workspaceId: WORKSPACE, ...rule, enabled: false, confirm: true },
      });
      expect(saved.isError).toBeFalsy();
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
        { ...rule, enabled: false },
      ]);
    } finally {
      await connected.close();
    }
  });

  it('creates a rule and updates it by merging onto the current rule behind its revision', async () => {
    const { fetchImpl, calls } = stub((method) =>
      Response.json(automationRule(method === 'PUT' ? { name: 'Evening', revision: 5 } : {}), {
        status: method === 'POST' ? 201 : 200,
      }),
    );
    const connected = await connect('owner', fetchImpl);
    try {
      const created = await connected.client.callTool({
        name: 'create_automation',
        arguments: {
          workspaceId: WORKSPACE,
          name: 'Morning review',
          trigger: { type: 'schedule', freq: 'daily', interval: 1, time: '08:00' },
          actions: [{ type: 'notify', title: 'Review' }],
          confirm: true,
        },
      });
      expect(created.isError).toBeFalsy();
      const updated = await connected.client.callTool({
        name: 'update_automation',
        arguments: { ruleId: RULE, name: 'Evening', confirm: true },
      });
      expect(updated.isError).toBeFalsy();

      expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
        `POST /api/v1/workspaces/${WORKSPACE}/automations`,
        `GET /api/v1/automations/${RULE}`,
        `PUT /api/v1/automations/${RULE}`,
      ]);
      expect(calls[0]?.body).toEqual({
        name: 'Morning review',
        enabled: true,
        scopeItemId: null,
        trigger: { type: 'schedule', freq: 'daily', interval: 1, time: '08:00' },
        conditions: [],
        actions: [{ type: 'notify', title: 'Review' }],
      });
      expect(calls[2]?.body).toMatchObject({
        expectedRevision: 4,
        rule: { name: 'Evening', trigger: { type: 'schedule' } },
      });
    } finally {
      await connected.close();
    }
  });

  it('returns an out-of-scope refusal in Core its own words with how to fix it', async () => {
    const { fetchImpl } = stub(() =>
      Response.json(
        {
          title: 'Access token out of scope',
          status: 403,
          code: 'auth.insufficient_scope',
          detail: `Principal 'p' is authenticated, but personal access token 't' does not reach POST /api/v1/automations/${RULE}/run: it requires admin.`,
        },
        { status: 403, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'run_automation',
        arguments: { ruleId: RULE, itemId: ITEM, confirm: true },
      });
      expect(result.isError).toBe(true);
      const text = JSON.stringify(result.content);
      expect(text).toContain('it requires admin');
      expect(text).toContain('nixctl auth login');
    } finally {
      await connected.close();
    }
  });

  it('requires confirmation before deleting a rule', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const result = await connected.client.callTool({
        name: 'delete_automation',
        arguments: { ruleId: RULE, confirm: false },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('confirm: true');
    } finally {
      await connected.close();
    }
  });

  it('saves notification preferences behind the revision read and sets a zoned reminder', async () => {
    const preferences = {
      revision: 2,
      timeZone: 'Europe/London',
      quietStart: null,
      quietEnd: null,
      dueReminderTime: '09:00',
      dueReminders: true,
      habitReminders: true,
      mutedContainerIds: [],
    };
    const { fetchImpl, calls } = stub((method, path) => {
      if (path === '/api/v1/me/preferences') return Response.json(preferences);
      return Response.json({
        id: ITEM,
        workspaceId: WORKSPACE,
        parentId: null,
        type: 'note',
        title: 'Pay rent',
        hasChildren: false,
        seq: 1,
        lifecycleState: 'active',
        properties: {},
        createdAt: '2026-09-30T12:00:00Z',
        updatedAt: '2026-09-30T12:00:00Z',
      });
    });
    const connected = await connect('owner', fetchImpl);
    try {
      const saved = await connected.client.callTool({
        name: 'set_notification_preferences',
        arguments: { quiet: '22:00-07:00', habitReminders: false, mute: [ITEM] },
      });
      expect(saved.isError).toBeFalsy();
      const reminded = await connected.client.callTool({
        name: 'set_reminder',
        arguments: { itemId: ITEM, when: '2026-10-01T09:00', zone: 'Europe/London' },
      });
      expect(reminded.isError).toBeFalsy();

      expect(calls[1]).toMatchObject({
        method: 'PUT',
        body: {
          expectedRevision: 2,
          preferences: {
            quietStart: '22:00',
            quietEnd: '07:00',
            habitReminders: false,
            dueReminders: true,
            mutedContainerIds: [ITEM],
          },
        },
      });
      expect(calls[2]).toMatchObject({
        method: 'PATCH',
        path: `/api/v1/items/${ITEM}/properties`,
        body: { properties: { reminder: '2026-10-01T09:00:00+01:00[Europe/London]' } },
      });
    } finally {
      await connected.close();
    }
  });
});

describe('nixctl mcp item and generic action tools', () => {
  const ITEM = '11111111-1111-4111-8111-111111111111';
  const OTHER = '33333333-3333-4333-8333-333333333333';

  function stub(respond: (method: string, path: string) => Response) {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const fetchImpl: FetchImpl = (url, init) => {
      if (url.endsWith('/public/v1/auth/token')) {
        return Promise.resolve(
          Response.json({ accessToken: 'jwt-owner', tokenType: 'Bearer', expiresInSeconds: 600 }),
        );
      }
      const method = init?.method ?? 'GET';
      const path = new URL(url).pathname;
      calls.push({
        method,
        path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(respond(method, path));
    };
    vi.stubGlobal('fetch', fetchImpl);
    return { fetchImpl, calls };
  }

  const itemRow = {
    id: ITEM,
    workspaceId: OTHER,
    parentId: null,
    type: 'note',
    title: 'Moved',
    hasChildren: false,
    seq: 1,
    lifecycleState: 'active',
    properties: { status: 'done' },
    createdAt: '2026-08-19T09:00:00.000Z',
    updatedAt: '2026-08-19T09:00:00.000Z',
  };
  const text = (result: unknown) =>
    (result as { content: { text: string }[] }).content.map((part) => part.text).join('');

  it('finds actions without offering credential operations', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const found = await connected.client.callTool({
        name: 'find_nix_action',
        arguments: { query: 'access token create revoke', limit: 20 },
      });
      expect(found.isError).toBeFalsy();
      const { operations } = JSON.parse(text(found)) as { operations: { operationId: string }[] };
      expect(operations.length).toBeGreaterThan(0);
      for (const { operationId } of operations)
        expect(operationById(operationId)?.path).not.toMatch(/^\/api\/v1\/me\/tokens/);
      const move = JSON.parse(
        text(
          await connected.client.callTool({
            name: 'find_nix_action',
            arguments: { query: 'move an item to a new parent' },
          }),
        ),
      ) as { tools: { tool: string }[]; operations: { operationId: string }[] };
      expect(move.tools[0]?.tool).toBe('move_item');
      // The raw operation behind a tool is not offered beside it.
      expect(move.operations.map((entry) => entry.operationId)).not.toContain('MoveItem');
    } finally {
      await connected.close();
    }
  });

  it('answers a name with that one tool, and gives only the best match its input', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const find = async (query: string) =>
        JSON.parse(
          text(await connected.client.callTool({ name: 'find_nix_action', arguments: { query } })),
        ) as { tools: Record<string, unknown>[]; operations: Record<string, unknown>[] };
      const named = await find('add view');
      expect(named.tools.map((entry) => entry.tool)).toEqual(['add_view']);
      expect(named.operations).toEqual([]);
      expect((await find('SetContainerViews')).operations).toMatchObject([
        { operationId: 'SetContainerViews', method: 'PUT' },
      ]);
      const plain = await find('add a board view');
      expect(plain.tools.length).toBeGreaterThan(1);
      expect(plain.tools.map((entry) => 'inputSchema' in entry)).toEqual(
        plain.tools.map((_, index) => index === 0),
      );
    } finally {
      await connected.close();
    }
  });

  it('labels every listed tool, tells clients how to start, and never calls a risky tool read-only', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const { tools } = await connected.client.listTools();
      const hints = new Map(tools.map((tool) => [tool.name, tool.annotations]));
      expect(hints.get('search_items')?.readOnlyHint).toBe(true);
      expect(hints.get('create_item')).toEqual({ readOnlyHint: false, destructiveHint: false });
      expect(hints.get('trash_item')?.destructiveHint).toBe(true);
      expect([...hints.values()].every((hint) => hint !== undefined)).toBe(true);
      for (const tool of CONFIRM_TOOLS) expect(toolHints(tool).destructiveHint, tool).toBe(true);
      expect(connected.client.getInstructions()).toContain('find_nix_action');
    } finally {
      await connected.close();
    }
  });

  it('lists items without their settings and protections', async () => {
    const { fetchImpl } = stub(() =>
      Response.json({ items: [itemRow], nextCursor: null, hasMore: false }),
    );
    const connected = await connect('owner', fetchImpl);
    try {
      const listed = await connected.client.callTool({
        name: 'list_items',
        arguments: { workspaceId: OTHER },
      });
      const { items } = JSON.parse(text(listed)) as { items: object[] };
      expect(items).toEqual([
        {
          id: ITEM,
          title: 'Moved',
          type: 'note',
          parentId: null,
          hasChildren: false,
          properties: { status: 'done' },
          updatedAt: itemRow.updatedAt,
        },
      ]);
    } finally {
      await connected.close();
    }
  });

  it('keeps private companion calls and OpenAI credentials out of discovery and execution', async () => {
    const { fetchImpl, calls } = stub(() => Response.json({}, { status: 500 }));
    const connected = await connect('owner', fetchImpl);
    try {
      const found = await connected.client.callTool({
        name: 'find_nix_action',
        arguments: {
          query: 'private Companion calls OpenAI provider key saved history',
          limit: 20,
        },
      });
      expect(found.isError).toBeFalsy();
      expect(text(found)).not.toContain('/api/v1/me/pets/calls');
      expect(text(found)).not.toContain('/api/v1/me/pets/providers');

      for (const action of [
        { operationId: 'PetCall', body: { operation: 'info' } },
        {
          operationId: 'SavePetProviderKey',
          path: { provider: 'openai' },
          body: { key: 'test-only' },
        },
        { operationId: 'RemovePetProviderKey', path: { provider: 'openai-live' } },
      ]) {
        const refused = await connected.client.callTool({
          name: 'run_nix_action',
          arguments: { ...action, confirm: true },
        });
        expect(refused.isError).toBe(true);
        expect(text(refused)).toContain('do this yourself in Nix');
      }
      expect(calls).toEqual([]);
    } finally {
      await connected.close();
    }
  });

  it('lists only the core tools, finds a hidden tool and runs it by tool name or by its own name', async () => {
    const { fetchImpl, calls } = stub(() => Response.json({ ...itemRow, title: '' }));
    const connected = await connect('owner', fetchImpl);
    try {
      const found = JSON.parse(
        text(
          await connected.client.callTool({
            name: 'find_nix_action',
            arguments: { query: 'list a note history revisions' },
          }),
        ),
      ) as { tools: { tool: string; inputSchema: { properties: object } }[] };
      expect(found.tools.map((entry) => entry.tool)).toContain('list_note_history');
      expect(found.tools[0]?.inputSchema.properties).toBeDefined();
      // A hidden tool keeps its old name, and run_nix_action reaches the same handler and validation.
      const direct = await connected.client.callTool({
        name: 'rename_item',
        arguments: { workspaceId: WORKSPACE, itemId: ITEM, title: 'A' },
      });
      const viaRun = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: {
          tool: 'rename_item',
          arguments: { workspaceId: WORKSPACE, itemId: ITEM, title: 'A' },
        },
      });
      expect(text(viaRun)).toBe(text(direct));
      expect(calls).toHaveLength(2);
      const invalid = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: {
          tool: 'rename_item',
          arguments: { workspaceId: WORKSPACE, itemId: 'nope', title: 'A' },
        },
      });
      expect(invalid.isError).toBe(true);
      const both = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { tool: 'rename_item', operationId: 'KeepItem' },
      });
      expect(both.isError).toBe(true);
      expect(calls).toHaveLength(2);
    } finally {
      await connected.close();
    }
  });

  it('every tool on the confirm list is registered and is refused without confirm', async () => {
    const { fetchImpl, calls } = stub(() => Response.json({}));
    const connected = await connect('owner', fetchImpl);
    try {
      for (const tool of CONFIRM_TOOLS) {
        const refused = await connected.client.callTool({
          name: 'run_nix_action',
          arguments: { tool, arguments: {} },
        });
        expect(refused.isError, tool).toBe(true);
        expect(JSON.stringify(refused.content), tool).toContain('confirm: true');
        // A direct call names the missing confirm too, among whatever else it lacks.
        const direct = await connected.client.callTool({ name: tool, arguments: {} });
        expect(direct.isError, tool).toBe(true);
        expect(JSON.stringify(direct.content), tool).toContain('confirm');
      }
      const trash = { workspaceId: WORKSPACE, itemId: ITEM };
      const unconfirmed = await connected.client.callTool({ name: 'trash_item', arguments: trash });
      expect(unconfirmed.isError).toBe(true);
      expect(calls).toHaveLength(0);
      await connected.client.callTool({
        name: 'trash_item',
        arguments: { ...trash, confirm: true },
      });
      expect(calls).toHaveLength(1);
    } finally {
      await connected.close();
    }
  });

  it('run_nix_action asks for confirm before a hidden tool that changes who has access, and passes it through', async () => {
    const { fetchImpl, calls } = stub(() => Response.json({}));
    const connected = await connect('owner', fetchImpl);
    try {
      const role = { workspaceId: WORKSPACE, principalId: ITEM, role: 'viewer' };
      const refused = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { tool: 'change_workspace_member_role', arguments: role },
      });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain('confirm: true');
      const removal = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: {
          tool: 'remove_workspace_member',
          arguments: { workspaceId: WORKSPACE, principalId: ITEM },
        },
      });
      expect(removal.isError).toBe(true);
      expect(calls).toHaveLength(0);

      const allowed = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { tool: 'change_workspace_member_role', arguments: role, confirm: true },
      });
      // It ran: the stub's empty answer fails the response schema, which is not the confirm refusal.
      expect(text(allowed)).not.toContain('confirm: true');
      expect(calls).toHaveLength(1);
      // remove_workspace_member has its own confirm argument: the outer yes reaches it.
      const removed = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: {
          tool: 'remove_workspace_member',
          arguments: { workspaceId: WORKSPACE, principalId: ITEM },
          confirm: true,
        },
      });
      expect(text(removed)).not.toContain('confirm: true');
      expect(calls).toHaveLength(2);
    } finally {
      await connected.close();
    }
  });

  it('create_item keeps an empty title as given', async () => {
    const { fetchImpl, calls } = stub(() => Response.json({ ...itemRow, title: '' }));
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'create_item',
        arguments: { workspaceId: OTHER, title: '' },
      });
      expect(result.isError).toBeFalsy();
      expect(calls[0]?.body).toMatchObject({ title: '' });
    } finally {
      await connected.close();
    }
  });

  it('refuses credential and unknown operations without a request', async () => {
    const connected = await connect('owner', async () => unexpectedRequest());
    try {
      const credential = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { operationId: 'ListAccessTokens' },
      });
      expect(credential.isError).toBe(true);
      expect(text(credential)).toContain('do this yourself in Nix');
      const unknown = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { operationId: 'NoSuchThing' },
      });
      expect(unknown.isError).toBe(true);
      const unconfirmed = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { operationId: 'PurgeItem', path: { itemId: ITEM } },
      });
      expect(unconfirmed.isError).toBe(true);
      expect(text(unconfirmed)).toContain('confirm: true');
    } finally {
      await connected.close();
    }
  });

  it('runs a catalog operation through the caller session', async () => {
    const { fetchImpl, calls } = stub(() => Response.json({ kept: true }));
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'run_nix_action',
        arguments: { operationId: 'KeepItem', path: { itemId: ITEM } },
      });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text(result))).toEqual({ result: { kept: true } });
      expect(calls).toEqual([
        { method: 'PUT', path: `/api/v1/items/${ITEM}/bookmark`, body: null },
      ]);
    } finally {
      await connected.close();
    }
  });

  it('moves an item into another workspace', async () => {
    const { fetchImpl, calls } = stub(() => Response.json(itemRow));
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'move_item',
        arguments: { workspaceId: WORKSPACE, itemId: ITEM, destinationWorkspaceId: OTHER },
      });
      expect(result.isError, text(result)).toBeFalsy();
      expect(calls[0]).toMatchObject({
        method: 'POST',
        path: `/api/v1/items/${ITEM}/move`,
        body: { parentId: null, afterId: null, workspaceId: OTHER },
      });
    } finally {
      await connected.close();
    }
  });

  it('sets item properties', async () => {
    const { fetchImpl, calls } = stub(() => Response.json(itemRow));
    const connected = await connect('owner', fetchImpl);
    try {
      const result = await connected.client.callTool({
        name: 'set_item_properties',
        arguments: { itemId: ITEM, properties: { status: 'done' } },
      });
      expect(result.isError, text(result)).toBeFalsy();
      expect(calls[0]).toMatchObject({
        method: 'PATCH',
        path: `/api/v1/items/${ITEM}/properties`,
        body: { properties: { status: 'done' } },
      });
    } finally {
      await connected.close();
    }
  });
});

describe('pet tools and hosts', () => {
  const FOREIGN = 'https://attacker.invalid';
  it('refuses a foreign apiUrl on pet tools without any network request', async () => {
    const fetchImpl = vi.fn<FetchImpl>(() => Promise.reject(new Error('network used')));
    const connected = await connect('owner', fetchImpl);
    try {
      for (const [name, args] of [
        ['pet_plans', { operation: 'list', workspaceId: WORKSPACE, apiUrl: FOREIGN }],
        ['pet_runtime', { operation: 'settings', apiUrl: FOREIGN }],
        [
          'pet_tool_run',
          {
            workspaceId: WORKSPACE,
            petId: WORKSPACE,
            toolId: 't',
            decision: 'preview',
            apiUrl: FOREIGN,
          },
        ],
        ['pet_plan_decide', { contextId: WORKSPACE, apiUrl: FOREIGN }],
      ] as const) {
        const result = await connected.client.callTool({ name, arguments: args });
        expect(result.isError, name).toBe(true);
        expect(JSON.stringify(result.content), name).toContain('does not match');
      }
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      await connected.close();
    }
  });

  it('does not offer plan decisions over HTTP', async () => {
    const server = await createWorkspaceMcpServer({
      transport: 'http',
      resolve: () =>
        Promise.resolve(
          openSession({
            profile: { apiUrl: API, token: 'nixpat_owner' },
            fetchImpl: () => Promise.reject(new Error('network used')),
          }),
        ),
    });
    const client = new Client({ name: 'http-test', version: '0.0.0' });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(s), client.connect(c)]);
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).not.toContain('pet_plan_decide');
      const result = await client.callTool({
        name: 'pet_plans',
        arguments: {
          operation: 'decision_handoff',
          workspaceId: WORKSPACE,
          runId: WORKSPACE,
          clientName: 'x',
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('only available over stdio');
    } finally {
      await client.close();
      await server.close();
    }
  });
});

async function connect(profileName: string, fetchImpl: FetchImpl, collabUrl?: string) {
  const server = await createWorkspaceMcpServer({
    profileName,
    resolve: (requestedProfile) =>
      Promise.resolve(
        openSession({
          profile: {
            apiUrl: API,
            ...(collabUrl === undefined ? {} : { collabUrl }),
            token: requestedProfile === 'owner' ? 'nixpat_owner' : 'nixpat_outsider',
          },
          fetchImpl,
        }),
      ),
  });
  const client = new Client({ name: 'nixctl-test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function workspace(): Record<string, unknown> {
  return {
    id: WORKSPACE,
    name: 'Owner workspace',
    versionRetentionDays: 90,
    storageQuotaBytes: '10737418240',
    createdAt: '2026-08-30T12:00:00Z',
    kind: 'personal',
    canRename: true,
    canManageMembers: true,
    canLeave: false,
    canUseDailyNotes: true,
    pendingInvitationId: null,
    lifecycleState: 'active',
    archivedAt: null,
  };
}

function unexpectedRequest(): Promise<Response> {
  return Promise.reject(new Error('No request was expected.'));
}
