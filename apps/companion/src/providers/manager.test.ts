import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { boot, harness, IDS, keyOf, request, tempDir, type Booted } from '../testing/testing.ts';
import { removeChatGptCredentials } from './manager.ts';

const open: Booted[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((item) => item.close()));
});

describe('the retired ChatGPT link', () => {
  it("deletes each home's saved sign-in and recipient record, and nothing else", () => {
    const dataDir = tempDir();
    const home = join(dataDir, `${IDS.tenant}-${IDS.principal}`);
    mkdirSync(home, { recursive: true });
    for (const name of ['auth.json', 'chatgpt-recipient.json', 'conversation.json'])
      writeFileSync(join(home, name), '{}');
    writeFileSync(join(dataDir, 'stray.txt'), 'x');

    removeChatGptCredentials(dataDir);

    expect(existsSync(join(home, 'auth.json'))).toBe(false);
    expect(existsSync(join(home, 'chatgpt-recipient.json'))).toBe(false);
    expect(existsSync(join(home, 'conversation.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'stray.txt'))).toBe(true);
  });

  it.each(['', 'chatgpt', 'openai-live'])(
    'answers 503 for a request whose provider is %j, without starting one',
    async (provider) => {
      let launches = 0;
      const app = await boot({
        launch: () => {
          launches += 1;
          throw new Error('no provider may start');
        },
      });
      open.push(app);
      const response = await app.call({
        operation: 'status',
        provider,
        workspaceId: '',
        petId: '',
      });
      expect(response.status).toBe(503);
      expect(launches).toBe(0);
    },
  );
});

describe('cancelling a plan after a companion restart', () => {
  async function savedPlan(adopted: boolean) {
    const dataDir = tempDir();
    const home = join(dataDir, `${IDS.tenant}-${IDS.principal}`);
    mkdirSync(home);
    const first = harness({ home });
    const start = request({ consentMode: 'plan', workspaceAccess: true });
    await first.account.handle(first.signal, start);
    first.transport.toolCall(1, 'call-one', 'nix_rename_item', {
      itemId: IDS.item,
      title: 'Reviewed name',
    });
    const binding = {
      toolId: 'call-one',
      runId: IDS.other,
      planId: IDS.request,
      planVersion: 1,
      reviewDigest: 'saved-review',
      stepId: IDS.item,
    };
    if (adopted)
      await first.account.handlePlanTools({
        ...start,
        operation: 'plan_tools_adopt',
        planPayload: JSON.stringify({ bindings: [binding] }),
      });
    const file = join(home, keyOf(start) + '.json');
    const before = readFileSync(file, 'utf8');
    const current = await boot({ config: { dataDir } });
    open.push(current);
    const resolve = (changes: Record<string, unknown> = {}) => ({
      operation: 'plan_tools_resolve',
      planPayload: JSON.stringify({
        binding,
        result: 'Cancelled',
        success: false,
        lockedContent: false,
        ...changes,
      }),
    });
    const cancel = {
      operation: 'plan_tools_cancel',
      planPayload: JSON.stringify({ toolIds: ['call-one'], runId: binding.runId }),
    };
    return { current, binding, resolve, cancel, file, before };
  }

  it.each([false, true])(
    'reports only an inactive source for an exact unstarted cancellation, adopted=%s',
    async (adopted) => {
      const { current, binding, resolve, cancel, file, before } = await savedPlan(adopted);
      const payload = adopted ? resolve() : cancel;
      const expected = adopted
        ? { resolved: false, sourceInactive: true }
        : { cancelled: false, sourceInactive: true };
      const cold = await current.call(payload);
      expect(cold.status).toBe(200);
      expect(await cold.json()).toEqual(expected);
      expect(current.manager.accounts.size).toBe(0);
      expect(current.fake.methods()).toEqual([]);
      const reopened = await current.call({ operation: 'read' });
      expect(reopened.status).toBe(200);
      const restored = await current.call(payload);
      expect(restored.status).toBe(200);
      expect(await restored.json()).toEqual(expected);
      expect((await current.call(resolve({ success: true }))).status).toBe(409);
      expect(
        (await current.call(resolve({ binding: { ...binding, planVersion: 2 } }))).status,
      ).toBe(409);
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(current.fake.replies).toHaveLength(0);
    },
  );

  it('keeps unavailable, mismatched and already successful receipts unresolved without launching a provider', async () => {
    const { current, binding, resolve, cancel, file, before } = await savedPlan(true);
    for (const payload of [
      resolve({ success: true }),
      resolve({ binding: { ...binding, reviewDigest: 'other-review' } }),
      { ...resolve(), principalId: IDS.other },
      { ...resolve(), rootItemId: IDS.other },
      { ...cancel, planPayload: JSON.stringify({ toolIds: ['another-call'], runId: IDS.other }) },
      { ...cancel, planPayload: JSON.stringify({ toolIds: ['call-one'], runId: IDS.item }) },
      { operation: 'plan_tools_inspect', planPayload: JSON.stringify({ toolIds: ['call-one'] }) },
    ])
      expect((await current.call(payload)).status).toBe(409);
    expect((await current.call({ ...resolve(), rootItemId: 'malformed' })).status).toBe(400);
    expect((await current.call({ ...resolve(), conversationItemId: IDS.other })).status).toBe(400);
    expect((await current.call({ ...resolve(), messageId: IDS.other })).status).toBe(400);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(before).toContain('"status":"adopted"');
    writeFileSync(file, before.replace('"status":"adopted"', '"status":"completed"'));
    expect((await current.call(resolve())).status).toBe(409);
    writeFileSync(file, before.replace('"planBinding":', '"invalidBinding":'));
    expect((await current.call(cancel)).status).toBe(409);
    writeFileSync(
      file,
      before
        .replace('"status":"adopted"', '"status":"interrupted"')
        .replace('"planBinding":', '"planBinding":null,"invalidBinding":'),
    );
    expect((await current.call(cancel)).status).toBe(409);
    writeFileSync(file, '{}');
    expect((await current.call(resolve())).status).toBe(409);
    expect(current.manager.accounts.size).toBe(0);
    expect(current.fake.methods()).toEqual([]);
  });
});
