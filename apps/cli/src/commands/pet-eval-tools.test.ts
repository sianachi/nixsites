import { afterEach, expect, it, vi } from 'vitest';
import { items } from '@nix/api-client';
import { openSession } from '../session.ts';
import { buildFixture } from './pet-eval-chat.ts';
import { agentScenarios } from './agent-scenarios.ts';
import { mcpStep, petEvalTools } from './pet-eval-tools.ts';

const fixture = vi.hoisted(() => ({ build: vi.fn(), session: vi.fn(), requireEmpty: vi.fn() }));
vi.mock(import('@nix/companion'), async (original) => ({
  ...(await original()),
  executeBuild: fixture.build,
}));
vi.mock(import('./shared.ts'), async (original) => ({
  ...(await original()),
  resolveSession: fixture.session,
}));
vi.mock('./pet-eval-key.ts', () => ({ requireAgentWorkspace: fixture.requireEmpty }));

const workspaceId = '11111111-1111-4111-8111-111111111111';
const rootId = '22222222-2222-4222-8222-222222222222';
const exitCode = process.exitCode;
afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
});

function mockWorkspace() {
  const session = openSession({ profile: { apiUrl: 'http://localhost', token: 'test-only' } });
  fixture.session.mockResolvedValue(session);
  const send = vi
    .spyOn(session.client, 'execute')
    .mockResolvedValueOnce({ id: rootId })
    .mockResolvedValue(undefined);
  return { session, send };
}

async function interruptedReport(mode: string, filter = 'agent-row-change-*') {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  await petEvalTools(
    'test',
    { mode, workspace: workspaceId, allowWrites: true, case: filter },
    { json: true, isTty: false },
  );
  const text = stdout.mock.calls.map(([s]) => String(s)).join('');
  expect(text + stderr.mock.calls.map(([s]) => String(s)).join('')).not.toContain('private');
  expect(process.exitCode).toBe(1);
  return JSON.parse(text) as { results: unknown[]; total: number };
}

it('removes its own fixture when listing roots for the general chat suite fails', async () => {
  const { session, send } = mockWorkspace();
  fixture.build.mockResolvedValueOnce({ complete: true, ledger: [] });
  vi.spyOn(session.client, 'paginate').mockImplementation(() => {
    throw new Error('listing interrupted');
  });
  await expect(buildFixture(session, workspaceId, '2026-10-01')).rejects.toThrow(
    'listing interrupted',
  );
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]?.[0]).toEqual(items.deleteItem(workspaceId, rootId));
});

it('does not list or claim unrelated workspace roots for agent cases', async () => {
  const { session, send } = mockWorkspace();
  fixture.build.mockResolvedValueOnce({ complete: true, ledger: [] });
  const list = vi.spyOn(session.client, 'paginate').mockImplementation(() => {
    throw new Error('unexpected root listing');
  });
  const result = await buildFixture(session, workspaceId, '2026-10-01', 'agent');
  expect(result.rootId).toBe(rootId);
  expect(result.rootsBefore).toBeUndefined();
  expect(list).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(['partial', 'interrupted'])(
  'reports %s setup separately and removes only its own root',
  async (failure) => {
    const { session, send } = mockWorkspace();
    vi.spyOn(session.client, 'paginate').mockImplementation(() => {
      throw new Error('private path');
    });
    if (failure === 'interrupted') fixture.build.mockRejectedValueOnce(new Error('private input'));
    else
      fixture.build.mockResolvedValueOnce({
        complete: false,
        instruction: 'private response',
        ledger: [{ step: 'appendBody', status: 'failed' }],
      });
    const report = await interruptedReport('chat', 'agent-row-change-7');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toEqual(items.deleteItem(workspaceId, rootId));
    expect(report).toMatchObject({
      passed: 0,
      total: 1,
      modelCalls: 0,
      results: [{ id: 'agent-row-change-7', pass: false, calls: 0, failurePhase: 'setup' }],
    });
    if (failure === 'partial') expect(JSON.stringify(report)).toContain('appendBody');
  },
);

it('stops on an unconfirmed cleanup and reports how many cases were selected', async () => {
  const { send } = mockWorkspace();
  send.mockRejectedValue(new Error('private cleanup error'));
  fixture.build.mockRejectedValueOnce(new Error('private setup error'));
  const report = await interruptedReport('chat');
  expect(send).toHaveBeenCalledTimes(2);
  expect(report.total).toBeGreaterThan(1);
  expect(report.results).toMatchObject([{ failurePhase: 'cleanup', pass: false, calls: 0 }]);
});

it('preserves previous results and stops before building in a workspace that is no longer empty', async () => {
  const { send } = mockWorkspace();
  fixture.requireEmpty
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('private workspace name'));
  fixture.build.mockRejectedValueOnce(new Error('private setup error'));
  const report = await interruptedReport('call');
  expect(send).toHaveBeenCalledTimes(2);
  expect(report.total).toBeGreaterThan(2);
  expect(report.results).toMatchObject([
    { failurePhase: 'setup', pass: false },
    { failurePhase: 'workspace', pass: false, calls: 0 },
  ]);
});

it('maps every scenario step to an MCP tool or operation without companion names', () => {
  for (const { steps } of agentScenarios())
    for (const { operation, args } of steps) {
      const step = mcpStep(workspaceId, operation, args);
      expect(step.tool === undefined, operation).toBe(step.operationId !== undefined);
      expect(step.tool ?? '', operation).not.toMatch(/^nix_/);
    }
});
