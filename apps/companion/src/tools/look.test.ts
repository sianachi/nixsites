import type { NixClient } from '@nix/api-client';
import { describe, expect, it } from 'vitest';

import { lookAtItem, type LookInput } from './look.ts';
import { fetchViewPicture } from './server-tools.ts';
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

const view = { ...canvas, type: 'collection' };

describe('looking at a view', () => {
  it('returns the picture Core draws, holding later writes and counting every row as a source', async () => {
    const { input } = await setup(view);
    const asked: string[][] = [];
    input.viewId = 'list-1';
    input.viewPicture = (itemId, viewId) => {
      asked.push([itemId, viewId]);
      return Promise.resolve(new Uint8Array([137, 80, 78, 71]));
    };
    const out = await lookAtItem(input);
    expect(asked).toEqual([[ITEM, 'list-1']]);
    expect(out).toMatchObject({
      success: true,
      image: 'data:image/png;base64,iVBORw==',
      sourceItemIds: [ITEM],
      lockedContent: true,
      unbounded: true,
    });
  });

  it('answers with the text note when Core has no picture to give', async () => {
    const { input } = await setup(view);
    input.viewId = 'list-1';
    input.viewPicture = () => Promise.resolve(undefined);
    expect(await lookAtItem(input)).toMatchObject({ success: false, image: '' });
    expect((await lookAtItem(input)).text).toContain('cannot show pictures of views');
  });

  it('asks for no picture of a locked, withheld or foreign item, or of a view with no id', async () => {
    let asked = 0;
    const viewPicture = () => {
      asked++;
      return Promise.resolve(new Uint8Array([1]));
    };
    for (const [item, locked] of [
      [view, true],
      [{ ...view, settings: { withholdFromPets: true } }, false],
      [{ ...view, workspaceId: OTHER }, false],
    ] as const) {
      const { input } = await setup(item, locked);
      expect(await lookAtItem({ ...input, viewId: 'list-1', viewPicture })).toMatchObject({
        success: false,
        image: '',
      });
    }
    const { input } = await setup(view);
    expect(await lookAtItem({ ...input, viewPicture })).toMatchObject({ success: false });
    expect(asked).toBe(0);
  });
});

describe('fetchViewPicture', () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const reply = (status: number, type: string, body: Uint8Array | string) => () =>
    Promise.resolve(new Response(body, { status, headers: { 'content-type': type } }));

  it('sends the pet turn token to Core only and returns the PNG', async () => {
    let seen: { url: string; auth: string | null } | undefined;
    const bytes = await fetchViewPicture(
      'http://core.test',
      'turn-token',
      ITEM,
      'list-1',
      new AbortController().signal,
      (input, init) => {
        seen = {
          url: new Request(input, init).url,
          auth: new Headers(init?.headers).get('authorization'),
        };
        return reply(200, 'image/png', png)();
      },
    );
    expect(seen).toEqual({
      url: `http://core.test/api/v1/items/${ITEM}/look?viewId=list-1`,
      auth: 'Bearer turn-token',
    });
    expect(bytes).toEqual(png);
  });

  it('reads a refusal, a wrong content type or a dropped connection as no picture', async () => {
    const signal = new AbortController().signal;
    expect(
      await fetchViewPicture(
        'http://core.test',
        't',
        ITEM,
        'v',
        signal,
        reply(404, 'application/problem+json', '{}'),
      ),
    ).toBeUndefined();
    expect(
      await fetchViewPicture(
        'http://core.test',
        't',
        ITEM,
        'v',
        signal,
        reply(200, 'text/html', '<p>'),
      ),
    ).toBeUndefined();
    expect(
      await fetchViewPicture('http://core.test', 't', ITEM, 'v', signal, () =>
        Promise.reject(new Error('down')),
      ),
    ).toBeUndefined();
  });
});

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
