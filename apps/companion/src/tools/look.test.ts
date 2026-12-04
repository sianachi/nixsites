import type { NixClient } from '@nix/api-client';
import { describe, expect, it } from 'vitest';

import { lookAtItem, type LookInput } from './look.ts';
import { previewPetCanvas } from './pet-canvas.ts';

const WS = '0192f0e0-0000-7000-8000-000000000001';
const ITEM = '0192f0e0-0000-7000-8000-000000000002';
const OTHER = '0192f0e0-0000-7000-8000-000000000003';
const DOC = '0192f0e0-0000-7000-8000-000000000004';

const box = { type: 'rectangle', x: 0, y: 0, width: 160, height: 80 };

/** A collab stub serving the canvas the existing preview path builds from `plan`. */
async function collab(plan: object[]): Promise<typeof fetch> {
  const empty = () => Promise.resolve(Response.json({ docId: DOC, headSeq: '0', updates: [] }));
  const { update } = await previewPetCanvas({
    collabUrl: 'http://collab.test',
    itemId: ITEM,
    token: 't',
    fetchImpl: empty,
    plan: { elements: plan },
  });
  return () =>
    Promise.resolve(Response.json({ docId: DOC, headSeq: '1', updates: [{ seq: '1', update }] }));
}

async function setup(item: object, locked = false, plan: object[] = [{ id: 'a', ...box }]) {
  const rendered: number[] = [];
  const core = {
    query: (op: { operation: string }) =>
      Promise.resolve(op.operation === 'items.get' ? item : { locked }),
  } as unknown as NixClient;
  const input: LookInput = {
    core,
    collabUrl: 'http://collab.test',
    token: 'turn-token',
    workspaceId: WS,
    itemId: ITEM,
    signal: new AbortController().signal,
    fetchImpl: await collab(plan),
    render: (e) => {
      rendered.push(e.length);
      return Promise.resolve(new Uint8Array([137, 80, 78, 71]));
    },
  };
  return { input, rendered };
}

const canvas = { id: ITEM, workspaceId: WS, type: 'canvas', title: 'Plan', settings: {} };

describe('lookAtItem', () => {
  it('pictures a canvas through the renderer and skips elements that link to other items', async () => {
    const { input, rendered } = await setup(canvas, false, [
      { id: 'a', ...box },
      { id: 'b', ...box, nixItemId: OTHER },
    ]);
    const out = await lookAtItem(input);
    expect(out.success).toBe(true);
    expect(out.image).toBe('data:image/png;base64,iVBORw==');
    expect(out.sourceItemIds).toEqual([ITEM]);
    expect(rendered).toEqual([1]);
  });

  it('gives a view the text fallback and renders nothing', async () => {
    const { input, rendered } = await setup({ ...canvas, type: 'collection' });
    const out = await lookAtItem(input);
    expect(out).toMatchObject({ success: false, image: '' });
    expect(out.text).toContain('cannot show pictures of views');
    expect(rendered).toEqual([]);
  });

  it('gives a locked canvas no picture', async () => {
    const { input, rendered } = await setup(canvas, true);
    expect(await lookAtItem(input)).toMatchObject({
      success: false,
      image: '',
      lockedContent: true,
    });
    expect(rendered).toEqual([]);
  });

  it('refuses an item withheld from pets and one in another workspace', async () => {
    const withheld = await setup({ ...canvas, settings: { withholdFromPets: true } });
    expect(await lookAtItem(withheld.input)).toMatchObject({ success: false, image: '' });
    const elsewhere = await setup({ ...canvas, workspaceId: OTHER });
    expect(await lookAtItem(elsewhere.input)).toMatchObject({ success: false, image: '' });
    expect(withheld.rendered.length + elsewhere.rendered.length).toBe(0);
  });
});
