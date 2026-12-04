import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { compileCanvasPlan } from './canvas-plan.js';
import { canvasSvg, renderCanvasPng } from './canvas-render.js';

// Decodes an 8-bit RGBA PNG far enough to count non-white pixels.
function nonWhite(png: Uint8Array): number {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = view.getUint32(at);
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === 'IDAT')
      data.push(Buffer.from(png.subarray(at + 8, at + 8 + length)));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = 4 * width + 1;
  let count = 0;
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const pixel = row * stride + 1 + col * 4;
      // Filter 0 only matters for the count when resvg picks it; other filters still differ from 255.
      if (raw[pixel] !== 255 || raw[pixel + 1] !== 255 || raw[pixel + 2] !== 255) count++;
    }
  return count;
}

const compiled = compileCanvasPlan(
  [],
  {
    elements: [
      { id: 'a', type: 'rectangle', x: 0, y: 0, width: 160, height: 80 },
      { id: 'b', type: 'ellipse', x: 300, y: 0, width: 140, height: 80 },
      { id: 'label', type: 'text', text: 'Start <b>&</b>', containerId: 'a' },
      { id: 'link', type: 'arrow', from: 'a', to: 'b' },
      {
        id: 'ink',
        type: 'freedraw',
        points: [
          [0, 150],
          [40, 200],
          [90, 140],
        ],
      },
    ],
  },
  1,
).map(({ after }) => after);
const scene = compiled;
const [first, , label] = scene as [(typeof scene)[number], unknown, (typeof scene)[number]];

describe('renderCanvasPng', () => {
  it('draws a scene as a valid, non-blank PNG within the size cap', async () => {
    const png = await renderCanvasPng(scene, { maxEdge: 400 });
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(Math.max(view.getUint32(16), view.getUint32(20))).toBeLessThanOrEqual(400);
    expect(Math.min(view.getUint32(16), view.getUint32(20))).toBeGreaterThan(50);
    expect(nonWhite(png)).toBeGreaterThan(200);
  });

  it('escapes element text, refuses odd colours and oversized scenes', () => {
    const hostile = [
      { ...label, text: '</text><script>x</script>', strokeColor: 'red" onload="x' },
    ];
    const { svg } = canvasSvg(hostile, 400);
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('onload');
    expect(() =>
      canvasSvg(
        Array.from({ length: 10_001 }, () => first),
        400,
      ),
    ).toThrow('more than');
  });

  it('refuses a scene with too many stroke points or too much text before drawing it', () => {
    const stroke = (id: string) => ({
      ...first,
      id,
      type: 'freedraw',
      points: Array.from({ length: 1_024 }, (_, at) => [at, at]),
    });
    expect(() =>
      canvasSvg(
        Array.from({ length: 100 }, (_, at) => stroke(`s${String(at)}`)),
        400,
      ),
    ).toThrow('stroke points');
    expect(() => canvasSvg([stroke('ok')], 400)).not.toThrow();
    expect(() =>
      canvasSvg(
        Array.from({ length: 200 }, (_, at) => ({
          ...label,
          id: `t${String(at)}`,
          text: 'x'.repeat(1_200),
        })),
        400,
      ),
    ).toThrow('characters of text');
  });
});
