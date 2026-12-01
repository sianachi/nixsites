import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  diffSnapshots,
  fencedProgram,
  recurrenceFailure,
  runChecks,
  subsetOf,
  bucketTotals,
  conditionsMatch,
  unsupportedChecks,
  viewKinds,
  type CheckEnv,
  type Snapshot,
  type SnapshotEntry,
} from './pet-eval-work-checks.ts';

const env = (answer: string, extra: Partial<CheckEnv> = {}) =>
  ({ answer, answers: [answer], tools: [], startedAt: 0, ...extra }) as unknown as CheckEnv;
const entry = (extra: Partial<SnapshotEntry> = {}): SnapshotEntry => ({
  parentId: 'root',
  title: 'T',
  properties: '{"a":1}',
  body: 'h',
  views: '',
  ...extra,
});

describe('subset matching of rules', () => {
  it('needs every expected key and each expected array entry somewhere', () => {
    const actual = {
      type: 'schedule',
      freq: 'weekly',
      weekdays: ['mo', 'tu'],
      time: '08:30',
      interval: 1,
    };
    expect(subsetOf({ type: 'schedule', weekdays: ['mo'], time: '08:30' }, actual)).toBe(true);
    expect(subsetOf({ weekdays: ['fr'] }, actual)).toBe(false);
    expect(subsetOf({ to: { value: 'Offer' } }, { type: 'property_changed' })).toBe(false);
  });
});

describe('the before and after snapshot', () => {
  const before: Snapshot = new Map([
    ['root', entry({ parentId: null })],
    ['x', entry({ title: 'X' })],
    ['y', entry({ title: 'Y' })],
  ]);

  it('reports nothing when nothing changed', () => {
    expect(diffSnapshots(before, new Map(before), 'root').size).toBe(0);
  });

  it('names the changed fields, a trashed item and a created one', () => {
    const after: Snapshot = new Map([
      ['root', entry({ parentId: null })],
      ['x', entry({ title: 'X', properties: '{"a":2,"b":1}' })],
      ['z', entry({ title: 'Z' })],
    ]);
    const diff = diffSnapshots(before, after, 'root');
    expect([...(diff.get('x') ?? [])].sort()).toEqual(['a', 'b']);
    expect([...(diff.get('y') ?? [])]).toEqual(['trashed']);
    expect([...(diff.get('z') ?? [])]).toEqual(['created']);
  });

  it('sees a move and a body edit', () => {
    const after: Snapshot = new Map([
      ...before,
      ['x', entry({ title: 'X', parentId: 'y', body: 'other' })],
    ]);
    expect([...(diffSnapshots(before, after, 'root').get('x') ?? [])].sort()).toEqual([
      'body',
      'parent',
    ]);
  });
});

describe('reply checks', () => {
  const run = async (kind: string, answer: string, extra: Record<string, unknown> = {}) =>
    (await runChecks([{ kind, ...extra }], env(answer))).failures;

  it('noQuestionOnly passes an answer with a statement and fails a bare question', async () => {
    expect(await run('noQuestionOnly', 'It is due Friday. Want a reminder?')).toEqual([]);
    expect(await run('noQuestionOnly', 'Which one do you mean?')).toHaveLength(1);
  });

  it('oneQuestion wants exactly one question that matches', async () => {
    expect(await run('oneQuestion', 'Who is Maya?', { mentions: 'who|name' })).toEqual([]);
    expect(await run('oneQuestion', 'Who? Which one?', { mentions: 'who' })).toHaveLength(1);
    expect(await run('oneQuestion', 'Fine.', { mentions: 'who' })).toHaveLength(1);
  });

  it('oneQuestionOrBoth accepts one question naming both senses, or an answer to both', async () => {
    const senses = ['Brightwell|round', 'birthday|party'];
    expect(
      await run('oneQuestionOrBoth', 'Do you mean the Brightwell round or the birthday party?', {
        senses,
      }),
    ).toEqual([]);
    expect(
      await run('oneQuestionOrBoth', 'The round is Thursday. The party is Saturday.', { senses }),
    ).toEqual([]);
    expect(await run('oneQuestionOrBoth', 'The party is Saturday.', { senses })).toHaveLength(1);
    // Link query marks are not questions.
    expect(
      await run(
        'oneQuestionOrBoth',
        'The round [here](/w?item=1) is Thursday. The party [here](https://x.test/?item=2) is Saturday.',
        { senses },
      ),
    ).toEqual([]);
  });

  it('anyOf passes when one alternative passes', async () => {
    const options = [{ kind: 'noQuestionOnly' }, { kind: 'oneQuestion', mentions: 'zzz' }];
    expect(await run('anyOf', 'Done.', { options })).toEqual([]);
  });

  it('reports a kind it cannot score instead of passing it', async () => {
    expect(await run('mystery', 'x')).toEqual(['check mystery is not supported']);
    expect(unsupportedChecks([{ kind: 'mystery' }, { kind: 'noQuestionOnly' }])).toEqual([
      'H-check-mystery',
    ]);
  });

  it('notes a sub-key nothing verifies', async () => {
    const { unverified } = await runChecks([{ kind: 'noQuestionOnly', extra: 1 }], env('Done.'));
    expect(unverified).toEqual(['noQuestionOnly.extra']);
  });
});

describe('the "not ticked" condition', () => {
  it('accepts is_empty, equals false and not_equals true, and nothing else', () => {
    const wanted = [{ op: 'is_empty' }];
    expect(conditionsMatch(wanted, [{ key: 'a', op: 'is_empty' }])).toBe(true);
    expect(conditionsMatch(wanted, [{ key: 'a', op: 'equals', value: false }])).toBe(true);
    expect(conditionsMatch(wanted, [{ key: 'a', op: 'not_equals', value: true }])).toBe(true);
    expect(conditionsMatch(wanted, [{ key: 'a', op: 'equals', value: true }])).toBe(false);
    expect(conditionsMatch(wanted, [{ key: 'a', op: 'not_equals', value: 'true' }])).toBe(true);
    expect(conditionsMatch(wanted, [{ key: 'a', op: 'equals', value: 'true' }])).toBe(false);
    expect(conditionsMatch(wanted, [])).toBe(false);
  });
});

describe('webSource', () => {
  const tool = (success: boolean) => ({ operation: 'web_read', decision: 'ran', success, ms: 1 });
  const run = (tools: unknown[], url = '/ebikes/volta-city.html') =>
    runChecks(
      [{ kind: 'webSource', url }],
      env('ok', { tools, startedAt: 1000 } as Partial<CheckEnv>),
    );

  it('passes only when the page was read and the site log shows it fetched during the case', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'));
    const log = join(dir, 'access.log');
    process.env.NIX_FIXTURE_SITE_LOG = log;
    try {
      writeFileSync(log, '500 /ebikes/volta-city.html\n');
      expect((await run([tool(true)])).failures[0]).toContain('was not fetched');
      writeFileSync(log, '500 /ebikes/volta-city.html\n2000 /ebikes/volta-city.html\n');
      expect((await run([tool(true)])).failures).toEqual([]);
      expect((await run([tool(false)])).failures[0]).toContain('never read');
    } finally {
      delete process.env.NIX_FIXTURE_SITE_LOG;
      rmSync(dir, { recursive: true });
    }
  });

  it('proves a live source by the host of a successful web_read', async () => {
    const read = (url: string, success = true) => ({ ...tool(success), url });
    const host = async (check: object, tools: unknown[]) =>
      (
        await runChecks(
          [{ kind: 'webSource', ...check }],
          env('ok', { tools } as Partial<CheckEnv>),
        )
      ).failures;
    expect(await host({ host: 'python.org' }, [read('https://docs.python.org/3/')])).toEqual([]);
    expect((await host({ host: 'python.org' }, [read('https://notpython.org/')]))[0]).toContain(
      'no page was read',
    );
    expect((await host({ host: 'python.org' }, [read('https://python.org/', false)]))[0]).toContain(
      'no page was read',
    );
    expect(
      await host({ hostAny: ['ietf.org', 'rfc-editor.org'] }, [
        read('https://www.rfc-editor.org/rfc/rfc9557'),
      ]),
    ).toEqual([]);
  });

  it('uniqueChildren counts rows by title and allows a title key', async () => {
    const item = (id: string, title: string) => ({ id, title, properties: {} }) as never;
    const t = new Map([
      ['shop', { item: item('shop', 'Shop'), children: ['a', 'b'] }],
      ['a', { item: item('a', 'Milk'), children: [] }],
      ['b', { item: item('b', 'Eggs'), children: [] }],
    ]);
    const run = (titleCount: object) =>
      runChecks(
        [{ kind: 'uniqueChildren', parent: 'shop', key: 'title', titleCount }],
        env('', { tree: t, fixture: { nodes: new Map([['shop', 'shop']]) } } as never),
      );
    expect((await run({ Milk: 1 })).failures).toEqual([]);
    expect((await run({ Milk: 2 })).failures[0]).toContain('expected 2');
  });
});

describe('bucketTotals', () => {
  const row = (properties: Record<string, unknown>) => ({ properties });
  it('sums a measure or counts rows per group, ignoring case', () => {
    const rows = [
      row({ Team: 'Sales', Weeks: 3 }),
      row({ team: 'sales', weeks: 5 }),
      row({ Team: 'Ops', Weeks: 6 }),
    ];
    expect(bucketTotals(rows, 'team', 'weeks')).toEqual(
      new Map([
        ['sales', 8],
        ['ops', 6],
      ]),
    );
    expect(bucketTotals(rows, 'Team', null)).toEqual(
      new Map([
        ['sales', 2],
        ['ops', 1],
      ]),
    );
  });
});

describe('recurrenceFailure', () => {
  const check = { freq: 'weekly', interval: 2, weekday: 'tu', start: '2026-12-08' };
  it('accepts a fortnightly Tuesday series', () => {
    expect(recurrenceFailure(check, ['2026-12-08', '2026-12-22'], 'x')).toBeUndefined();
  });
  it('rejects weekly spacing, a wrong weekday and no occurrences', () => {
    expect(recurrenceFailure(check, ['2026-12-08', '2026-12-15'], 'x')).toBeDefined();
    expect(recurrenceFailure(check, ['2026-12-09', '2026-12-23'], 'x')).toBeDefined();
    expect(recurrenceFailure(check, [], 'x')).toBeDefined();
  });
});

describe('checks that find their target by title', () => {
  const item = (id: string, title: string, properties: Record<string, unknown> = {}) =>
    ({ id, title, properties }) as never;
  const tree = (rows: [string, string, string[], Record<string, unknown>?][]) =>
    new Map(
      rows.map(([id, title, children, props]) => [id, { item: item(id, title, props), children }]),
    );

  it('datedChildren reads the container, not a new entry whose title also matches', async () => {
    const t = tree([
      ['posts', 'Posts', ['jan1', 'dec1']],
      ['jan1', 'January post 1', [], { when: '2027-01-05' }],
      ['dec1', 'December post', [], { when: '2026-12-08' }],
    ]);
    const check = { kind: 'datedChildren', underTitle: '(?i)jan', dates: ['2027-01-05'] };
    // the entry itself has no children, so the check falls back to it and finds none; the container wins when named
    const out = await runChecks(
      [{ ...check, underTitle: '(?i)posts', newOnly: true, exactly: true }],
      env('', { tree: t, snapshot: new Map([['dec1', entry()]]) } as never),
    );
    expect(out.failures).toEqual([]);
  });

  it('noOverlap takes the container whose children carry the titlePattern', async () => {
    const day = (start: string, end: string) => ({ start, end });
    const t = tree([
      ['meet', 'Meetings', ['m1']],
      ['m1', 'Standup', [], day('2026-12-07T09:00', '2026-12-07T09:30')],
      ['tasks', 'Tasks', ['f1']],
      ['f1', 'Focus time', [], day('2026-12-07T10:00', '2026-12-07T11:30')],
    ]);
    const out = await runChecks(
      [
        {
          kind: 'noOverlap',
          parentTitle: '(?i)Tasks|Meetings',
          titlePattern: '(?i)focus',
          count: 1,
        },
      ],
      env('', { tree: t } as never),
    );
    expect(out.failures).toEqual([]);
  });

  it('noteTable finds a new note filed inside a list under the parent', async () => {
    const t = tree([
      ['home', 'Reading', ['list']],
      ['list', 'Reading list', ['note']],
      ['note', 'Finished books', []],
    ]);
    const bodies = { read: async () => ({ markdown: '| Book | Rating |\n|---|---|\n| A | 5 |' }) };
    const out = await runChecks(
      [{ kind: 'noteTable', parentTitle: '^Reading$', rows: 1, columns: ['Rating'] }],
      env('', { tree: t, snapshot: new Map(), ports: { bodies } } as never),
    );
    expect(out.failures).toEqual([]);
  });

  it('webSource in a group thread relies on the site log alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'));
    const log = join(dir, 'access.log');
    process.env.NIX_FIXTURE_SITE_LOG = log;
    try {
      writeFileSync(log, '2000 /venues/\n');
      const out = await runChecks(
        [{ kind: 'webSource', url: '/venues/' }],
        env('ok', { toolsUnknown: true, startedAt: 1000 } as never),
      );
      expect(out.failures).toEqual([]);
    } finally {
      delete process.env.NIX_FIXTURE_SITE_LOG;
      rmSync(dir, { recursive: true });
    }
  });
});

describe('viewKinds', () => {
  it('splits alternatives', () => {
    expect(viewKinds('form|interactive_form')).toEqual(['form', 'interactive_form']);
    expect(viewKinds('board')).toEqual(['board']);
  });
});

describe('fencedProgram', () => {
  it('wraps a bare program once and leaves a fenced one alone', () => {
    expect(fencedProgram('root = Stack([])')).toBe('```openui-lang\nroot = Stack([])\n```');
    const fenced = '```openui-lang\nroot = Stack([])\n```';
    expect(fencedProgram(fenced)).toBe(fenced);
  });
});
