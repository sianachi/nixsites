import { describe, expect, it } from 'vitest';
import {
  appliedChanges,
  dueDateValue,
  failureNote,
  fireCount,
  stageOf,
} from './pet-eval-work-unattended.ts';

describe('stageOf', () => {
  it('scores each check where its state exists: chat, routine on, first run, end', () => {
    expect(stageOf({ kind: 'uniqueChildren', after: 'chat' })).toBe('chat');
    expect(stageOf({ kind: 'automation', status: 'proposed then enabled by the harness' })).toBe(
      'enabled',
    );
    expect(stageOf({ kind: 'uniqueChildren', after: 'run 1 (no change)' })).toBe('run1');
    expect(stageOf({ kind: 'uniqueChildren', after: 'run 2' })).toBe('run2');
    expect(stageOf({ kind: 'notification', afterRun: 2 })).toBe('run2');
  });
});

describe('fireCount', () => {
  it('fires once for one unversioned check, twice for a second check, a v2 check or noNewWrites', () => {
    const run = { kind: 'petRun' };
    expect(fireCount([run])).toBe(1);
    expect(fireCount([run, { ...run, noNewWrites: true }])).toBe(2);
    expect(
      fireCount([
        { ...run, siteVersion: 'v1' },
        { ...run, siteVersion: 'v2' },
      ]),
    ).toBe(2);
  });
});

describe('appliedChanges', () => {
  it('counts reversible results and applied proposals, not waiting ones', () => {
    expect(
      appliedChanges({
        results: [{ reversible: true }, { reversible: false }],
        proposals: [{ status: 'applied' }, { status: 'pending' }],
      }),
    ).toBe(2);
    expect(appliedChanges({ results: [], proposals: [] })).toBe(0);
  });
});

describe('dueDateValue', () => {
  it('puts date + offset three minutes before now', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    expect(dueDateValue(now, -1440)).toBe('2026-12-02T09:57:00+00:00[Etc/UTC]');
    expect(dueDateValue(now, 0)).toBe('2026-12-01T09:57:00+00:00[Etc/UTC]');
  });
});

describe('failureNote', () => {
  it('names the run own stage, code and message', () => {
    expect(failureNote({ failure: { stage: 'apply', code: 'x.y', message: 'boom' } })).toBe(
      ' (apply: x.y: boom)',
    );
    expect(failureNote({})).toBe('');
  });
});
