import { describe, it, expect, vi } from 'vitest';
import { NixApiError } from '@nix/api-client';
import { withEvaluationKey, restoreAfterThrottle } from './pet-eval-key.ts';
import type { Session } from '../session.ts';

const testOnly = { OPENAI_API_KEY_FOR_TEST: 'test-fixture-never-sent' };
const entry = { provider: 'openai', savedAt: '2026-01-01T00:00:00Z', keyHint: 'sent' };
const petId = 'test-pet';
function fixture(
  options: {
    existing?: boolean;
    remote?: boolean;
    pat?: boolean;
    refuse?: boolean;
    automatic?: boolean;
  } = {},
) {
  let key: typeof entry | undefined = options.existing ? entry : undefined;
  const client = {
    query: vi.fn(({ operation }: { operation: string }) => {
      if (operation === 'pets.settings')
        return Promise.resolve({
          settings: {
            enabled: true,
            activePetId: petId,
            memoryMode: 'off',
            profiles: [
              {
                id: petId,
                provider: 'openai',
                instructions: '',
                applyWithoutAsking: options.automatic ?? false,
              },
            ],
          },
        });
      if (operation === 'pets.providers') return Promise.resolve({ keys: key ? [key] : [] });
      throw new Error('unexpected query');
    }),
    execute: vi.fn(({ operation, body }: { operation: string; body?: { key: string } }) => {
      if (operation === 'pets.saveProviderKey') {
        if (options.refuse) return Promise.reject(new Error(String(body?.key)));
        key = entry;
        return Promise.resolve(key);
      }
      if (operation === 'pets.removeProviderKey') {
        key = undefined;
        return Promise.resolve();
      }
      throw new Error('unexpected write');
    }),
  };
  const session = {
    client,
    authKind: options.pat ? 'token' : 'interactive',
    endpoints: {
      apiUrl: 'http://127.0.0.1:8000',
      collabUrl: options.remote ? 'wss://remote.example.test' : 'ws://localhost:8001',
    },
  } as unknown as Session;
  return {
    session,
    client,
    connected: () => key !== undefined,
    replace: () => {
      key = { ...entry, savedAt: '2026-01-02T00:00:00Z' };
    },
  };
}
describe('evaluation cleanup after a Core rate refusal', () => {
  const throttled = NixApiError.fromProblemDetails(429, { code: 'request.rate_limited' }, 2);
  it('removes the original temporary key after a pre-dispatch throttle', async () => {
    vi.useFakeTimers();
    try {
      const { session, client, connected } = fixture();
      const run = vi.fn(() => {
        client.execute.mockRejectedValueOnce(throttled);
        return Promise.resolve();
      });
      const result = withEvaluationKey(session, petId, testOnly, run);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(connected()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(connected()).toBe(false);
      expect(run).toHaveBeenCalledOnce();
      expect(client.execute).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it('waits once, then checks the current provider again without repeating the run', async () => {
    vi.useFakeTimers();
    try {
      const { session, client, connected, replace } = fixture();
      const run = vi.fn(() => {
        client.execute.mockRejectedValueOnce(throttled);
        return Promise.resolve();
      });
      const result = expect(withEvaluationKey(session, petId, testOnly, run)).rejects.toThrow(
        /removal/,
      );
      await vi.advanceTimersByTimeAsync(1_999);
      expect(connected()).toBe(true);
      replace();
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(connected()).toBe(true);
      expect(run).toHaveBeenCalledOnce();
      expect(client.execute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('reports both failures without echoing private error details', async () => {
    const { session, client } = fixture();
    const run = () => {
      client.execute.mockRejectedValueOnce(new Error('private cleanup details'));
      return Promise.reject(new Error('private provider details'));
    };
    const result = withEvaluationKey(session, petId, testOnly, run);
    await expect(result).rejects.toThrow(/^The evaluation failed\. Test key removal/);
    await expect(result).rejects.not.toThrow(/private/);
    expect(client.execute).toHaveBeenCalledTimes(2);
  });
  it('does not retry an uncertain write, a provider refusal or a missing delay', async () => {
    for (const failure of [
      NixApiError.fromStatus(503),
      NixApiError.fromProblemDetails(429, { code: 'pets.provider_rate_limited' }, 2),
      NixApiError.fromProblemDetails(429, { code: 'request.rate_limited' }),
    ]) {
      const restore = vi.fn().mockRejectedValue(failure);
      await expect(restoreAfterThrottle(restore)).rejects.toBe(failure);
      expect(restore).toHaveBeenCalledOnce();
    }
  });
});

describe('OpenAI evaluation key', () => {
  it.each([{ remote: true }, { pat: true }, { existing: true }, { automatic: true }])(
    'refuses a non-isolated setup before saving anything (%o)',
    async (opts) => {
      const { session, client } = fixture(opts);
      const run = vi.fn(() => Promise.resolve());
      await expect(withEvaluationKey(session, petId, testOnly, run)).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
      expect(client.execute).not.toHaveBeenCalled();
    },
  );
  it('refuses a missing key even if an unrelated variable is present', async () => {
    const { session, client } = fixture();
    await expect(
      withEvaluationKey(session, petId, { OPENAI_API_KEY: 'unused' }, () => Promise.resolve()),
    ).rejects.toThrow(/unavailable/);
    expect(client.query).not.toHaveBeenCalled();
  });
  it('honors the selected variable even when both are present and removes only the temporary key', async () => {
    const { session, client, connected } = fixture();
    const both = { ...testOnly, OPENAI_API_KEY: 'standard-fixture-never-sent' };
    const run = () => Promise.resolve();
    await withEvaluationKey(session, petId, both, run, 'OPENAI_API_KEY');
    expect(client.execute.mock.calls[0]?.[0].body?.key).toBe(both.OPENAI_API_KEY);
    expect(connected()).toBe(false);
    await withEvaluationKey(session, petId, both, run, 'OPENAI_API_KEY_FOR_TEST');
    expect(client.execute.mock.calls[2]?.[0].body?.key).toBe(both.OPENAI_API_KEY_FOR_TEST);
    expect(connected()).toBe(false);
  });
  it('never falls back to a test key when the requested standard variable is unavailable', async () => {
    const { session, client } = fixture();
    await expect(
      withEvaluationKey(session, petId, testOnly, () => Promise.resolve(), 'OPENAI_API_KEY'),
    ).rejects.toThrow(/OPENAI_API_KEY is unavailable/);
    expect(client.query).not.toHaveBeenCalled();
    expect(client.execute).not.toHaveBeenCalled();
  });
  it('redacts errors that contain the explicitly selected standard key', async () => {
    const { session } = fixture({ refuse: true });
    const both = { ...testOnly, OPENAI_API_KEY: 'standard-fixture-never-sent' };
    await expect(
      withEvaluationKey(session, petId, both, () => Promise.resolve(), 'OPENAI_API_KEY'),
    ).rejects.toThrow(
      /^Could not confirm test key setup\. Check Settings > AI on the local test account before retrying\.$/,
    );
  });
  it('redacts the provider error when setup fails', async () => {
    const { session } = fixture({ refuse: true });
    await expect(
      withEvaluationKey(session, petId, testOnly, () => Promise.resolve()),
    ).rejects.toThrow(
      /^Could not confirm test key setup\. Check Settings > AI on the local test account before retrying\.$/,
    );
  });
  it.each([true, false])('verifies removal on exit even when the run fails (%s)', async (fails) => {
    const { session, connected, client } = fixture();
    const result = withEvaluationKey(session, petId, testOnly, () => {
      expect(connected()).toBe(true);
      return fails ? Promise.reject(new Error('scenario failed')) : Promise.resolve();
    });
    if (fails) await expect(result).rejects.toThrow('scenario failed');
    else await result;
    expect(connected()).toBe(false);
    expect(client.execute.mock.calls.map(([v]) => v.operation)).toEqual([
      'pets.saveProviderKey',
      'pets.removeProviderKey',
    ]);
  });
  it('preserves a key replaced during an evaluation', async () => {
    const { session, connected, replace, client } = fixture();
    await expect(
      withEvaluationKey(session, petId, testOnly, () => {
        replace();
        return Promise.resolve();
      }),
    ).rejects.toThrow(/removal/);
    expect(client.execute).toHaveBeenCalledOnce();
    expect(connected()).toBe(true);
  });
});
