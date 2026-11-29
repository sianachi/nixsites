import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatCaseResult } from './pet-eval-chat.ts';
import { openEvalCheckpoint } from './pet-eval-checkpoint.ts';

const identity = {
  digest: 'fixture-and-case-sha',
  workspace: 'workspace-id',
  pet: 'pet-id',
  model: 'test-model',
  runs: 2,
  allowWrites: true,
};
const secret = 'provider returned a private document';
const safeCodes = [
  'pets.budget_exhausted',
  'pets.history_sharing_unverified',
  'pets.provider_overloaded',
  'pets.provider_stream_interrupted',
  'pets.provider_stream_truncated',
  'pets.provider_stream_error',
];
const failed: ChatCaseResult = {
  id: 'review-brief',
  run: 1,
  model: identity.model,
  outcome: 'done',
  pass: false,
  failures: [secret, ...safeCodes.map((code) => `error: ${code}`)],
  tools: [{ operation: 'read_note', decision: 'declined', reason: secret, success: false, ms: 5 }],
  answer: null,
  answerLength: 12,
  citations: { valid: 1, invalid: 0 },
  feedback: [{ code: secret, source: 'answer' }],
  durationMs: 45,
};

describe('live evaluation checkpoints', () => {
  let dir: string;
  let path: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nix-checkpoint-'));
    path = join(dir, 'run.sqlite');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('recovers failed attempts and can replace their verdict after an explicit retry', async () => {
    const first = await openEvalCheckpoint(path, identity);
    first.record(failed);
    first.close();
    expect((await readFile(path)).includes(secret)).toBe(false);

    const resumed = await openEvalCheckpoint(path, identity);
    try {
      expect(resumed.result(failed.id, 2)).toBeUndefined();
      expect(resumed.result(failed.id, 1)).toMatchObject({
        pass: false,
        failures: ['Checkpoint recorded 7 failed checks.', ...safeCodes],
        tools: [{ operation: 'read_note', decision: 'declined', success: false }],
      });
      resumed.record({ ...failed, pass: true, failures: [] });
      expect(resumed.result(failed.id, 1)?.pass).toBe(true);
    } finally {
      resumed.close();
    }
  });

  it('keeps ownership after a committed result and rejects changed fixtures or targets', async () => {
    const first = await openEvalCheckpoint(path, identity);
    try {
      first.record(failed);
      await expect(openEvalCheckpoint(path, identity)).rejects.toThrow(/using this checkpoint/);
    } finally {
      first.close();
    }
    for (const changed of [{ digest: 'different' }, { workspace: 'other' }, { model: null }])
      await expect(openEvalCheckpoint(path, { ...identity, ...changed })).rejects.toThrow(
        /different evaluation/,
      );
    const resumed = await openEvalCheckpoint(path, identity);
    try {
      expect(resumed.result(failed.id, 1)?.pass).toBe(false);
    } finally {
      resumed.close();
    }
  });
});
