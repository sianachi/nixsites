import { describe, expect, it } from 'vitest';
import { canShareRead, parseWorkspaceCall } from '../call-results.js';
import { liveCallToolArguments } from '../live-call-tools.js';
import { runWorkspaceTool } from '../run.js';
import { createFakePorts } from '../testing/fake-ports.js';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const itemId = '22222222-2222-4222-8222-222222222222';
const ruleId = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const rule = {
  id: ruleId,
  workspaceId,
  scopeItemId: itemId,
  name: 'Daily',
  enabled: false,
  revision: 1,
  lastRunAt: null,
  consecutiveFailures: 0,
  trigger: { type: 'schedule', freq: 'daily', time: '10:00', timeZone: 'UTC', private: 'hidden' },
  actions: [{ type: 'notify', body: 'private body' }],
  conditions: [{ key: 'private condition' }],
};
const availability = {
  timeZone: 'UTC',
  durationMinutes: 30,
  entriesTruncated: false,
  sourceItemIds: [itemId],
  slots: [
    { start: '2099-04-09T08:00:00Z[UTC]', end: '2099-04-09T08:30:00Z[UTC]', private: 'hidden' },
  ],
};
const runs = {
  items: [
    {
      ruleId,
      itemId,
      status: 'completed',
      reason: 'private body',
      createdAt: '2099-01-10T10:00:00Z',
    },
  ],
  nextCursor: null,
};
const scope = { workspaceAccess: true, readOnly: false, rootItemId: '' };

function setup(actionId: string, response: unknown, owner = rule) {
  const { ports, query, execute, signal } = createFakePorts();
  const raw = JSON.stringify({
    actionId,
    ...(actionId === 'ListAutomationRuns' || actionId === 'GetAutomation'
      ? { path: { ruleId } }
      : {}),
    ...(actionId === 'GetWorkspaceFreeSlots'
      ? { params: { from: '2099-04-09', to: '2099-04-09', includeSourceIds: false } }
      : {}),
  });
  const input = liveCallToolArguments('nix_run_action', raw, scope)?.arguments ?? '';
  const args = parseWorkspaceCall(input);
  if (!args) throw new Error('Missing call');
  let locked = false,
    withheld = false,
    returnedId = itemId;
  query.mockImplementation(({ operation }: { operation: string }) => {
    switch (operation) {
      case 'items.getWorkspacePetProtection':
        return Promise.reject(new Error('No workspace administration scope'));
      case 'items.get':
        return Promise.resolve({
          id: returnedId,
          workspaceId,
          settings: { withholdFromPets: withheld },
        });
      case 'locks.get':
        return Promise.resolve({ locked });
      case 'automations.get':
        return Promise.resolve(owner);
      case 'operations.' + actionId:
        return Promise.resolve(response);
      default:
        throw new Error('Unexpected request ' + operation);
    }
  });
  return {
    query,
    execute,
    read: (boundedVoiceRead = true) =>
      runWorkspaceTool(ports, workspaceId, input, signal, { boundedVoiceRead }),
    share: (result: Awaited<ReturnType<typeof runWorkspaceTool>>) =>
      canShareRead(ports.core, workspaceId, args, result, signal),
    mismatch: () => {
      returnedId = other;
    },
    withhold: () => {
      withheld = true;
    },
    lock: () => {
      locked = true;
    },
  };
}

describe('bounded catalog reads for shared tools', () => {
  it.each([
    ['GetWorkspaceFreeSlots', availability, '08:30'],
    ['ListAutomations', { items: [rule] }, '10:00'],
    ['GetAutomation', rule, '10:00'],
    ['ListAutomationRuns', runs, 'completed'],
  ] as const)(
    'verifies specific sources for %s without workspace management and checks again before sharing',
    async (actionId, response, expected) => {
      const test = setup(actionId, response);
      const result = await test.read();
      expect(result.text).toContain(expected);
      expect(result.text).not.toMatch(/private|hidden|sourceItemIds|conditions|actions/);
      expect(result).toMatchObject({
        readOnly: true,
        lockedContent: false,
        unboundedSourceProvenance: false,
        sourceItemIds: [itemId],
      });
      expect(test.execute).not.toHaveBeenCalled();
      expect(test.query).not.toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'items.getWorkspacePetProtection' }),
        expect.anything(),
      );
      expect(await test.share(result)).toBe(true);
      if (actionId === 'GetWorkspaceFreeSlots') {
        expect(test.query).toHaveBeenCalledWith(
          expect.objectContaining({
            query: expect.objectContaining({ includeSourceIds: true }) as unknown,
          }),
          expect.anything(),
        );
        expect(result.text).not.toContain(itemId);
        expect(result.text).toContain('Visible timed events only');
      }
      test.withhold();
      expect(await test.share(result)).toBe(false);
      await expect(test.read()).rejects.toThrow(/withheld/);
      const covered = setup(actionId, response);
      const beforeLock = await covered.read();
      covered.lock();
      expect(await covered.share(beforeLock)).toBe(false);
      expect((await covered.read()).lockedContent).toBe(true);
    },
  );

  it('limits non-manager chat to a stripped response with a checked scope', async () => {
    const test = setup('GetAutomation', rule);
    const result = await test.read(false);
    expect(result.text).toContain('Daily');
    expect(result.text).not.toContain('private');
    expect(result.sourceItemIds).toEqual([itemId]);
    test.withhold();
    await expect(test.read(false)).rejects.toThrow(/withheld/);
  });

  it('refuses a calendar contributor that cannot be matched to the requested item', async () => {
    const test = setup('GetWorkspaceFreeSlots', availability);
    test.mismatch();
    await expect(test.read()).rejects.toThrow(/withheld/);
  });

  it('requires every contributor to pass the item visibility check', async () => {
    const test = setup('GetWorkspaceFreeSlots', {
      ...availability,
      sourceItemIds: [itemId, other],
    });
    await expect(test.read()).rejects.toThrow(/withheld/);
  });

  it.each([
    ['GetWorkspaceFreeSlots', { ...availability, sourceItemIds: undefined }],
    [
      'GetWorkspaceFreeSlots',
      { ...availability, sourceItemIds: Array.from({ length: 26 }, () => itemId) },
    ],
    ['GetWorkspaceFreeSlots', { ...availability, entriesTruncated: true }],
    ['GetWorkspaceFreeSlots', { ...availability, slots: [{ start: 'private', end: 'text' }] }],
    ['GetAutomation', { ...rule, id: other }],
    ['ListAutomations', { items: [{ ...rule, workspaceId: other }] }],
    ['ListAutomationRuns', { ...runs, items: [{ ...runs.items[0], ruleId: other }] }],
  ] as const)('rejects incomplete or mismatched %s', async (actionId, response) => {
    await expect(setup(actionId, response).read()).rejects.toThrow(/Cannot verify/);
  });
  it('blocks the history of a rule from another workspace before querying any runs', async () => {
    const test = setup('ListAutomationRuns', runs, { ...rule, workspaceId: other });
    await expect(test.read()).rejects.toThrow(/another workspace/);
    expect(test.query).toHaveBeenCalledTimes(1);
  });
});
