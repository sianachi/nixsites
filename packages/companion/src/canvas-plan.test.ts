import { describe, expect, it } from 'vitest';
import {
  compileCanvasPlan,
  invertCanvasChanges,
  type CanvasChange,
  type CanvasElement,
} from './canvas-plan.js';

const itemId = '0b2e6724-a955-4027-908d-37e283040101';
const start = { id: 'start', type: 'rectangle', x: 0, y: 0, width: 180, height: 80 };
const finish = { id: 'finish', type: 'diamond', x: 280, y: 0, width: 160, height: 80 };
const label = { id: 'start-label', type: 'text', text: 'Start', containerId: 'start' };
const arrow = { id: 'connection', type: 'arrow', from: 'start', to: 'finish' };

describe('native canvas plans', () => {
  it('builds editable, bound Excalidraw elements with group and Nix card metadata', () => {
    const changes = compileCanvasPlan(
      [],
      {
        elements: [
          { ...start, nixItemId: itemId, groupIds: ['flow'] },
          { ...finish, groupIds: ['flow'] },
          label,
          arrow,
          {
            id: 'stroke',
            type: 'freedraw',
            points: [
              [150, 100],
              [160, 90],
              [170, 100],
            ],
          },
        ],
      },
      10,
    );
    expect(changes.map(({ before }) => before)).toEqual([null, null, null, null, null]);
    const elements = new Map(changes.map(({ after }) => [after.id, after]));
    expect(elements.get('start')).toMatchObject({
      type: 'rectangle',
      groupIds: ['flow'],
      version: 1,
      link: `nix://item/${itemId}`,
      customData: { nix: { kind: 'item', itemId } },
      boundElements: [
        { id: 'start-label', type: 'text' },
        { id: 'connection', type: 'arrow' },
      ],
    });
    expect(elements.get('connection')).toMatchObject({
      type: 'arrow',
      x: 188,
      y: 40,
      points: [
        [0, 0],
        [84, 0],
      ],
      startBinding: { elementId: 'start', focus: 0, gap: 8 },
      endBinding: { elementId: 'finish', focus: 0, gap: 8 },
    });
    expect(elements.get('start-label')).toMatchObject({
      type: 'text',
      containerId: 'start',
      text: 'Start',
    });
    expect(elements.get('stroke')).toMatchObject({
      type: 'freedraw',
      points: [
        [0, 0],
        [10, -10],
        [20, 0],
      ],
      simulatePressure: true,
    });
  });

  it('moves a box and its connector, then undoes the proposal without touching a separate edit', () => {
    const scene = compileCanvasPlan([], { elements: [start, finish, label, arrow] }, 10).map(
      ({ after }) => after,
    );
    const changed = compileCanvasPlan(scene, { elements: [{ ...start, x: 30 }] }, 20);
    expect(changed.map(({ after }) => after.id).sort()).toEqual([
      'connection',
      'start',
      'start-label',
    ]);
    expect(changed.find(({ after }) => after.id === 'connection')?.after).toMatchObject({
      x: 218,
      y: 40,
      points: [
        [0, 0],
        [54, 0],
      ],
      version: 2,
    });
    const next = scene.map(
      (element) =>
        changed.find(({ after }) => element.id === after.id)?.after ?? { ...element, version: 2 },
    );
    const undo = invertCanvasChanges(next, changed, 30);
    expect(undo.map(({ after }) => after.id).sort()).toEqual([
      'connection',
      'start',
      'start-label',
    ]);
    expect(undo.find(({ after }) => after.id === 'start')?.after).toMatchObject({
      x: 0,
      version: 3,
    });
    const contested = next.map((element) =>
      element.id === 'start' ? { ...element, x: 60, version: 3 } : element,
    );
    expect(() => invertCanvasChanges(contested, changed, 30)).toThrow('changed since this action');
  });

  it('detaches a removed box and guards locked or invalid proposals', () => {
    const scene = compileCanvasPlan([], { elements: [start, finish, label, arrow] }, 10).map(
      ({ after }) => after,
    );
    const removal = compileCanvasPlan(scene, { remove: ['start'] }, 20);
    expect(removal.find(({ after }) => after.id === 'start-label')?.after.isDeleted).toBe(true);
    expect(removal.find(({ after }) => after.id === 'connection')?.after.startBinding).toBeNull();
    expect(() => compileCanvasPlan([], { elements: [start, start] }, 20)).toThrow('only once');
    expect(() =>
      compileCanvasPlan([], { elements: [{ ...start, link: 'https://example.org' }] }, 20),
    ).toThrow();
    expect(() =>
      compileCanvasPlan(
        scene.map((element) => ({ ...element, locked: true })),
        { elements: [{ ...start, x: 30 }] },
        20,
      ),
    ).toThrow('locked in the drawing');
  });

  describe('editing existing elements', () => {
    const fileItemId = '0b2e6724-a955-4027-908d-37e283040102';
    const base = compileCanvasPlan([], { elements: [start, finish, label, arrow] }, 10).map(
      ({ after }) => after,
    );
    const merge = (scene: CanvasElement[], changes: CanvasChange[]) => {
      const byId = new Map(scene.map((element) => [element.id, element]));
      for (const { after } of changes) byId.set(after.id, after);
      return [...byId.values()];
    };
    // Version, nonce and timestamp always differ after an undo; everything else must be restored.
    const plain = (scene: CanvasElement[]) =>
      scene
        .map((element) => ({ ...element, version: 0, versionNonce: 0, updated: 0 }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const roundTrip = (plan: unknown, scene = base) => {
      const changes = compileCanvasPlan(scene, plan, 20);
      const after = merge(scene, changes);
      const undone = merge(after, invertCanvasChanges(after, changes, 30));
      // Elements the plan created end up deleted; those that existed return to how they were.
      expect(plain(undone.filter((element) => scene.some(({ id }) => id === element.id)))).toEqual(
        plain(scene),
      );
      return { changes, after };
    };

    it('moves, resizes, restyles and retexts, re-anchoring connectors and labels', () => {
      const { after } = roundTrip({
        update: [
          { id: 'start', x: 30, width: 200, style: { strokeColor: '#ff0000' } }, // design-token-exempt: canvas element data
          { id: 'finish', y: 100 },
        ],
      });
      const get = (key: string) => after.find((element) => element.id === key);
      expect(get('start')).toMatchObject({ x: 30, width: 200, strokeColor: '#ff0000' }); // design-token-exempt: canvas element data
      expect(get('start-label')).toMatchObject({ x: 130 - Number(get('start-label')?.width) / 2 });
      expect(get('connection')?.x).toBeGreaterThan(218);
      expect(get('connection')?.points).not.toEqual([
        [0, 0],
        [84, 0],
      ]);
      const retext = roundTrip({ update: [{ id: 'start-label', text: 'Begin', fontSize: 28 }] });
      expect(retext.after.find((element) => element.id === 'start-label')).toMatchObject({
        text: 'Begin',
        fontSize: 28,
      });
      expect(() => compileCanvasPlan(base, { update: [{ id: 'start-label', x: 5 }] }, 20)).toThrow(
        'follows its container',
      );
      expect(() => compileCanvasPlan(base, { update: [{ id: 'connection', x: 5 }] }, 20)).toThrow(
        'follows its boxes',
      );
    });

    it('re-points a stroke and moves it by its origin', () => {
      const withStroke = [
        ...base,
        ...compileCanvasPlan(
          base,
          {
            elements: [
              {
                id: 'ink',
                type: 'line',
                points: [
                  [0, 200],
                  [50, 250],
                ],
              },
            ],
          },
          12,
        ).map(({ after }) => after),
      ];
      const { after } = roundTrip(
        {
          update: [
            {
              id: 'ink',
              points: [
                [10, 10],
                [20, 90],
                [60, 40],
              ],
            },
          ],
        },
        withStroke,
      );
      expect(after.find((element) => element.id === 'ink')).toMatchObject({
        x: 10,
        y: 10,
        width: 50,
        height: 80,
      });
      roundTrip({ update: [{ id: 'ink', x: 5, y: 6 }] }, withStroke);
    });

    it('erases a region, clears the canvas, and detaches connectors like remove', () => {
      const { after } = roundTrip({ eraseRegion: { x: -10, y: -10, width: 200, height: 100 } });
      const deleted = after.filter((element) => element.isDeleted).map((element) => element.id);
      expect(deleted.sort()).toEqual(['start', 'start-label']);
      expect(after.find((element) => element.id === 'connection')?.startBinding).toBeNull();
      const cleared = roundTrip({ clear: true });
      expect(cleared.after.every((element) => element.isDeleted)).toBe(true);
      expect(() => compileCanvasPlan([], { clear: true }, 20)).toThrow('no changes');
    });

    it('changes stacking order', () => {
      const front = roundTrip({ order: [{ id: 'start', to: 'front' }] });
      const index = (scene: CanvasElement[], key: string) =>
        String(scene.find((element) => element.id === key)?.index);
      expect(index(front.after, 'start') > index(front.after, 'connection')).toBe(true);
      expect(index(front.after, 'start') > index(front.after, 'finish')).toBe(true);
      const back = roundTrip({ order: [{ id: 'finish', to: 'back' }] });
      expect(index(back.after, 'finish') < index(back.after, 'start')).toBe(true);
      expect(index(back.after, 'finish') < index(back.after, 'connection')).toBe(true);
    });

    it('groups with a box label, then ungroups', () => {
      const grouped = roundTrip({ group: [['start', 'finish']] });
      const group = grouped.after.find((element) => element.id === 'start')?.groupIds;
      expect(group).toHaveLength(1);
      expect(grouped.after.find((element) => element.id === 'start-label')?.groupIds).toEqual(
        group,
      );
      const loose = roundTrip({ ungroup: ['start'] }, grouped.after);
      expect(loose.after.find((element) => element.id === 'start')?.groupIds).toEqual([]);
      expect(loose.after.find((element) => element.id === 'finish')?.groupIds).toEqual(group);
      expect(() => compileCanvasPlan(base, { ungroup: ['start'] }, 20)).toThrow('not in a group');
    });

    it('places a workspace file as an image the editor can load', () => {
      const { after } = roundTrip({
        elements: [{ id: 'pic', type: 'image', fileItemId, x: 0, y: 200, width: 120, height: 80 }],
      });
      expect(after.find((element) => element.id === 'pic')).toMatchObject({
        type: 'image',
        fileId: fileItemId,
        status: 'saved',
        customData: { nix: { kind: 'file', itemId: fileItemId } },
      });
    });
  });
});
