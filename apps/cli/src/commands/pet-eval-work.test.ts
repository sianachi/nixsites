import { describe, expect, it } from 'vitest';
import { chatCaseSchema } from '@nix/structure-spec';
import {
  blockedBy,
  fillerText,
  fixtureNodes,
  readBuilt,
  readWorkCases,
  scoreAnswer,
  scoreWaitingGroup,
  selectWorkCases,
  substituteSlots,
  todoOf,
  validateCases,
  withinTarget,
  type Built,
  type WorkCase,
  type WorkRecord,
} from './pet-eval-work.ts';
import { makeDocx, makePdf, makeXlsx, makeZip } from './pet-eval-work-files.ts';

const none: Built = { gaps: new Set(), harness: new Set() };
const record = (id: string, extra: Partial<WorkRecord> = {}): WorkRecord => ({
  id,
  batch: 1,
  category: 1,
  difficulty: 'easy',
  mode: 'single',
  pass: true,
  outcome: 'done',
  failures: [],
  durationMs: 1,
  timeTargetMs: null,
  costUsd: 0,
  recordedAt: '2026-12-01T00:00:00.000Z',
  attempt: 1,
  ...extra,
});

const named = (cases: readonly WorkCase[], id: string): WorkCase => {
  const found = cases.find((entry) => entry.id === id);
  if (!found) throw new Error(`No case ${id}`);
  return found;
};

describe('the work cases', () => {
  it('holds every scenario, each with a chat part the evaluator accepts', async () => {
    const cases = await readWorkCases();
    expect(cases.length).toBeGreaterThanOrEqual(240);
    expect(new Set(cases.map((entry) => entry.id)).size).toBe(cases.length);
    for (const entry of cases)
      expect(chatCaseSchema.safeParse(entry.chat).success, entry.id).toBe(true);
    expect(
      [1, 2, 3, 4].map((batch) => cases.filter((entry) => entry.batch === batch).length),
    ).toEqual([50, 50, 50, 50]);
  });

  it('validates against the fixtures: nodes exist and patterns compile', async () => {
    const { problems } = validateCases(await readWorkCases(), fixtureNodes);
    expect(problems).toEqual([]);
  });

  it('keeps the multi-turn first prompt as the chat prompt and the rest as turns', async () => {
    const entry = (await readWorkCases()).find((candidate) => candidate.id === 'w-1-10');
    expect(entry?.chat.prompt).toBe("What's on the go-live checklist?");
    expect(entry?.turns?.map((turn) => turn.prompt)).toEqual([
      "What's on the go-live checklist?",
      'which of those are still open?',
    ]);
  });

  it('keeps a waiting group pet that is also scored out of the chat schema', async () => {
    const entry = (await readWorkCases()).find((candidate) => candidate.id === 'w-5-15');
    expect(entry?.groupWaits?.perPet?.b).toMatch(/slot/);
    expect(entry?.chat.group?.replyAll).toEqual([]);
  });
});

describe('what is blocked and what runs', () => {
  const base = { blockedBy: [], newChecks: [] } as unknown as WorkCase;

  it('blocks a case by a missing capability until built.json lists it', () => {
    const entry = { ...base, blockedBy: ['G-remind'] } as WorkCase;
    expect(blockedBy(entry, none)).toEqual(['G-remind']);
    expect(blockedBy(entry, { gaps: new Set(['G-remind']), harness: new Set() })).toEqual([]);
  });

  it('blocks a case whose check kind this harness cannot score', () => {
    const entry = { ...base, newChecks: [{ kind: 'mystery' }] } as unknown as WorkCase;
    expect(blockedBy(entry, none)).toEqual(['H-check-mystery']);
  });

  it('runs the fixture-site web cases once G-webchat and H-website are built, and keeps the live-internet ones blocked', async () => {
    const built = readBuilt();
    const cases = await readWorkCases();
    expect(blockedBy(named(cases, 'w-1-01'), built)).toEqual([]);
    expect(blockedBy(named(cases, 'w-4-01'), built)).toEqual([]);
    expect(blockedBy(named(cases, 'w-4-03'), built)).toEqual(['H-liveweb']);
  });

  it('runs never-run cases, skips passed ones, and retries only failures on request', () => {
    const cases = ['a', 'b', 'c'].map((id) => ({ ...base, id })) as WorkCase[];
    const existing = new Map([
      ['a', record('a')],
      ['b', record('b', { pass: false, outcome: 'done' })],
    ]);
    expect(
      todoOf(cases, existing, none, { retryFailed: false }).run.map((entry) => entry.id),
    ).toEqual(['c']);
    expect(
      todoOf(cases, existing, none, { retryFailed: true }).run.map((entry) => entry.id),
    ).toEqual(['b']);
    expect(
      todoOf(cases.slice(0, 1), existing, none, { retryFailed: false, force: true }).run,
    ).toHaveLength(1);
  });

  it('lists a blocked case under blocked, never under run', () => {
    const cases = [{ ...base, id: 'x', blockedBy: ['G-webchat'] }] as WorkCase[];
    const todo = todoOf(cases, new Map(), none, { retryFailed: false });
    expect(todo.run).toEqual([]);
    expect(todo.blocked).toEqual([{ id: 'x', by: ['G-webchat'] }]);
  });

  it('selects by batch, id, prefix and comma list', async () => {
    const cases = await readWorkCases();
    expect(selectWorkCases(cases, { batch: '2' })).toHaveLength(50);
    expect(selectWorkCases(cases, { case: 'w-1-01,w-1-02' }).map((entry) => entry.id)).toEqual([
      'w-1-01',
      'w-1-02',
    ]);
    expect(selectWorkCases(cases, { case: 'w-12-*' })).toHaveLength(10);
    expect(selectWorkCases(cases, { category: '9' }).every((entry) => entry.category === 9)).toBe(
      true,
    );
    expect(() => selectWorkCases(cases, { batch: '8' })).toThrow();
  });
});

describe('scoring', () => {
  const slots = { a: { id: 'pa', name: 'A' }, b: { id: 'pb', name: 'B' }, c: undefined };
  const entry = {
    chat: { group: { to: ['a', 'b'] } },
    groupWaits: { expect: 'waits', perPet: { b: 'slot|capacity' }, replyNot: ['I added it'] },
  } as unknown as WorkCase;
  const state = (petId: string, status: string) => ({ petId, status }) as never;

  it('passes when one pet waits and the other replies as required', () => {
    expect(
      scoreWaitingGroup(
        entry,
        slots,
        [state('pa', 'working'), state('pb', 'answered')],
        [{ authorId: 'pb', name: 'B', text: 'Check the slot capacity.' }],
      ),
    ).toEqual([]);
  });

  it('fails when the waiting pet answered or the checker did not', () => {
    const failures = scoreWaitingGroup(
      entry,
      slots,
      [state('pa', 'answered'), state('pb', 'answered')],
      [{ authorId: 'pb', name: 'B', text: 'Looks fine.' }],
    );
    expect(failures.join('|')).toMatch(/pet a was answered/);
    expect(failures.join('|')).toMatch(/pet b reply lacks/);
  });

  it('grades time against the target per turn and leaves it ungraded without one', () => {
    expect(withinTarget({ timeTargetMs: 10_000 }, [9_000, 12_000])).toBe(false);
    expect(withinTarget({ timeTargetMs: 10_000 }, [9_000, 8_000])).toBe(true);
    expect(withinTarget({ timeTargetMs: null }, [1])).toBeUndefined();
  });
});

describe('fixtures and files', () => {
  it('builds the same filler text every time', () => {
    expect(fillerText(7, 250)).toBe(fillerText(7, 250));
    expect(fillerText(7, 250).split(' ')).toHaveLength(250);
  });

  it('writes a PDF whose text sits in plain content, and ZIP-based files with their parts', () => {
    expect(new TextDecoder().decode(makePdf(['Policy HM-448211 (renewal)']))).toContain(
      '(Policy HM-448211 \\(renewal\\)) Tj',
    );
    const names = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);
    expect(names(makeDocx(['Deposit 1,450 GBP']))).toContain('word/document.xml');
    expect(
      names(
        makeXlsx([
          ['Item', 'Unit price'],
          ['Tape', 1.8],
        ]),
      ),
    ).toContain('xl/worksheets/sheet1.xml');
    expect([...makeZip({ 'a.txt': 'hi' }).slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('knows the nodes of the scale fixture as work-reading plus the archive', () => {
    const nodes = fixtureNodes('work-scale');
    expect(nodes?.has('rd-mom-hl')).toBe(true);
    expect(nodes?.has('archive')).toBe(true);
  });
});

describe('scoreAnswer', () => {
  it('scores a turn whose checks hold only `all`', async () => {
    const checks = { all: ['six'] } as unknown as Parameters<typeof scoreAnswer>[0];
    expect(await scoreAnswer(checks, 'six lines', 'turn 1')).toEqual([]);
    expect(await scoreAnswer(checks, 'none', 'turn 1')).toHaveLength(1);
  });

  it('scores a turn with only `any` without throwing', async () => {
    const checks = { any: ['six'] } as unknown as Parameters<typeof scoreAnswer>[0];
    expect(await scoreAnswer(checks, 'six', 'turn 1')).toEqual([]);
    expect(await scoreAnswer(checks, 'none', 'turn 1')).toHaveLength(1);
  });
});

describe('substituteSlots', () => {
  it('names the pets in their slots and leaves emails alone', () => {
    const slots = { a: { name: 'Owl' }, b: { name: 'Fox' }, c: undefined };
    expect(substituteSlots('@a design it, @b check it, @c x, me@a.com', slots)).toBe(
      '@Owl design it, @Fox check it, @c x, me@a.com',
    );
  });
});
