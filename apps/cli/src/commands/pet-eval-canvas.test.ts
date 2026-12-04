import { chatCaseSchema } from '@nix/structure-spec';
import { describe, expect, it } from 'vitest';
import type { CanvasElement } from '../canvas-body.ts';
import { checkCanvasScene, checkProgram } from './pet-eval-canvas.ts';

const el = (extra: Record<string, unknown>): CanvasElement =>
  ({ version: 1, versionNonce: 1, ...extra }) as CanvasElement;

/** Two labelled boxes joined by one arrow, a freehand stroke and a deleted box. */
const scene: CanvasElement[] = [
  el({ id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 50, groupIds: ['g1'] }),
  el({ id: 'a-text', type: 'text', text: 'Start', containerId: 'a', x: 10, y: 10 }),
  el({ id: 'b', type: 'rectangle', x: 0, y: 200, width: 100, height: 50, groupIds: ['g1'] }),
  el({ id: 'b-text', type: 'text', text: 'Review', containerId: 'b', x: 10, y: 210 }),
  el({
    id: 'ab',
    type: 'arrow',
    x: 50,
    y: 50,
    width: 0,
    height: 150,
    points: [
      [0, 0],
      [0, 150],
    ],
    startBinding: null,
    endBinding: null,
  }),
  el({ id: 'scribble', type: 'freedraw', x: 300, y: 0, width: 10, height: 10 }),
  el({ id: 'gone', type: 'rectangle', x: 0, y: 0, width: 1, height: 1, isDeleted: true }),
];

const canvas = (fields: Record<string, unknown>) => {
  const [assertion] = chatCaseSchema.parse({
    id: 'c',
    prompt: 'x',
    asserts: [{ kind: 'canvas', item: 'draw', ...fields }],
  }).asserts;
  if (assertion?.kind !== 'canvas') throw new Error('expected a canvas assertion');
  return assertion;
};
const score = (fields: Record<string, unknown>) => checkCanvasScene(canvas(fields), scene);

describe('canvas assertions', () => {
  it('counts live elements by type and ignores deleted ones', () => {
    expect(
      score({
        count: [
          { type: 'rectangle', equals: 2 },
          { type: 'arrow', min: 1 },
          { type: '*', max: 6 },
        ],
      }),
    ).toBeUndefined();
    expect(score({ count: [{ type: 'rectangle', equals: 3 }] })).toMatch(/has 2 'rectangle'/);
    expect(score({ count: [{ type: 'arrow', equals: 0 }] })).toMatch(/has 1 'arrow'/);
  });

  it('finds text, including a shape label', () => {
    expect(score({ hasText: ['^review$'] })).toBeUndefined();
    expect(score({ hasText: ['Done'] })).toMatch(/no text matching/);
  });

  it('checks that an element lies inside a region, named by id or by its text', () => {
    const below = { x: -10, y: 150, width: 200, height: 200 };
    expect(score({ inside: [{ element: { text: 'Review' }, region: below }] })).toBeUndefined();
    expect(score({ inside: [{ element: { id: 'a' }, region: below }] })).toMatch(/outside/);
    expect(score({ inside: [{ element: { id: 'nope' }, region: below }] })).toMatch(/no placed/);
  });

  it('finds an arrow joining two elements by its end points', () => {
    expect(score({ joins: [{ from: { text: 'Start' }, to: { text: 'Review' } }] })).toBeUndefined();
    expect(score({ joins: [{ from: { id: 'a' }, to: { id: 'scribble' } }] })).toMatch(/no arrow/);
  });

  it('lets loose text stand for the clean shape around it', () => {
    const loose = [
      el({ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 100, height: 60 }),
      el({ id: 't1', type: 'text', text: 'Plan', x: 30, y: 20, width: 40, height: 20 }),
      el({ id: 'r2', type: 'rectangle', x: 300, y: 0, width: 100, height: 60 }),
      el({ id: 't2', type: 'text', text: 'Build', x: 330, y: 20, width: 40, height: 20 }),
      el({
        id: 'ar',
        type: 'arrow',
        x: 100,
        y: 30,
        points: [
          [0, 0],
          [200, 0],
        ],
      }),
    ];
    expect(
      checkCanvasScene(
        canvas({ joins: [{ from: { text: 'Plan' }, to: { text: 'Build' } }] }),
        loose,
      ),
    ).toBeUndefined();
  });

  it('prefers a bound arrow end over distance', () => {
    const bound = [
      ...scene.filter((e) => e.id !== 'ab'),
      el({
        id: 'far',
        type: 'arrow',
        x: 900,
        y: 900,
        points: [
          [0, 0],
          [5, 5],
        ],
        startBinding: { elementId: 'a' },
        endBinding: { elementId: 'b' },
      }),
    ];
    expect(
      checkCanvasScene(canvas({ joins: [{ from: { id: 'a' }, to: { id: 'b' } }] }), bound),
    ).toBeUndefined();
  });

  it('checks groups and absent ids', () => {
    expect(score({ grouped: [[{ id: 'a' }, { text: 'Review' }]] })).toBeUndefined();
    expect(score({ grouped: [[{ id: 'a' }, { id: 'scribble' }]] })).toMatch(/does not group/);
    expect(score({ absentIds: ['gone', 'zzz'] })).toBeUndefined();
    expect(score({ absentIds: ['ab'] })).toMatch(/still has/);
  });

  it('rejects an invalid text pattern in a canvas assertion', () => {
    expect(() => canvas({ hasText: ['('] })).toThrow(/Invalid regular expression/);
  });
});

describe('program assertions', () => {
  const [assertion] = chatCaseSchema.parse({
    id: 'p',
    prompt: 'x',
    asserts: [
      {
        kind: 'program',
        item: 'shelf',
        fields: ['rating'],
        absent: ['genre'],
        components: ['Table'],
      },
    ],
  }).asserts;
  if (assertion?.kind !== 'program') throw new Error('expected a program assertion');

  it('needs a non-empty program that names the fields and components', () => {
    expect(checkProgram(assertion, 'x = Table(a, item.properties.rating)')).toBeUndefined();
    expect(checkProgram(assertion, null)).toMatch(/no saved program/);
    expect(checkProgram(assertion, '  ')).toMatch(/no saved program/);
    expect(checkProgram(assertion, 'x = Table(a)')).toMatch(/field 'rating'/);
    expect(checkProgram(assertion, 'Table(rating, genre)')).toMatch(/names 'genre'/);
    expect(checkProgram(assertion, 'rating')).toMatch(/never uses Table/);
  });
});
