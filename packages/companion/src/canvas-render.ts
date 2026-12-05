/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { canvasElementBounds, type CanvasElement } from './canvas-plan.js';

/**
 * A picture of a drawing for a model: boxes, text, strokes and arrows as plain SVG, rasterised by
 * resvg compiled to WASM, so it needs no browser and no native module. Element text and colours are
 * untrusted workspace data: text is escaped, colours are checked, and nothing references a URL.
 *
 * design-token-exempt-file: the SVG is rasterised outside the browser, where no token resolves.
 */

/** The scene size the pet's canvas tools already accept. */
export const CANVAS_RENDER_MAX_ELEMENTS = 10_000;
/** Totals per render, from the plan's own limits (1,024 points a stroke, 1,200 characters a text): about a hundred of each at full size. */
export const CANVAS_RENDER_MAX_POINTS = 100_000;
export const CANVAS_RENDER_MAX_TEXT = 200_000;
const MARGIN = 24;
const require = createRequire(import.meta.url);

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const colour = (value: unknown, fallback: string): string =>
  typeof value === 'string' && /^(?:#[0-9a-f]{3,8}|transparent)$/iu.test(value)
    ? value === 'transparent'
      ? 'none'
      : value
    : fallback;
const escape = (value: string): string =>
  value.replace(/[&<>"']/gu, (char) => `&#${String(char.charCodeAt(0))};`);
// Control characters other than tab, newline and carriage return are not valid in XML text.
const clean = (value: string): string =>
  value
    .split('')
    .filter((char) => char.charCodeAt(0) >= 32 || '\t\n\r'.includes(char))
    .join('');

function points(element: CanvasElement): [number, number][] {
  const list = Array.isArray(element.points) ? element.points : [];
  const x = num(element.x);
  const y = num(element.y);
  return list.flatMap((entry): [number, number][] =>
    Array.isArray(entry) && typeof entry[0] === 'number' && typeof entry[1] === 'number'
      ? [[x + entry[0], y + entry[1]]]
      : [],
  );
}

function paint(element: CanvasElement): string {
  const width = num(element.strokeWidth, 2);
  const dash =
    element.strokeStyle === 'dashed'
      ? ` stroke-dasharray="${String(width * 4)} ${String(width * 3)}"`
      : element.strokeStyle === 'dotted'
        ? ` stroke-dasharray="${String(width)} ${String(width * 2)}"`
        : '';
  const opacity = Math.min(100, Math.max(0, num(element.opacity, 100))) / 100;
  return `fill="${colour(element.backgroundColor, 'none')}" stroke="${colour(element.strokeColor, '#1d1f20')}" stroke-width="${String(width)}" stroke-linecap="round" stroke-linejoin="round" opacity="${String(opacity)}"${dash}`;
}

function arrowHead(tip: [number, number], from: [number, number], element: CanvasElement): string {
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const size = 6 + num(element.strokeWidth, 2) * 3;
  const wing = (turn: number): string =>
    `${(tip[0] - size * Math.cos(angle + turn)).toFixed(1)},${(tip[1] - size * Math.sin(angle + turn)).toFixed(1)}`;
  return `<polyline points="${wing(0.45)} ${tip.join(',')} ${wing(-0.45)}" ${paint({ ...element, backgroundColor: 'transparent', strokeStyle: 'solid' })}/>`;
}

function shape(element: CanvasElement): string {
  const x = num(element.x);
  const y = num(element.y);
  const w = Math.abs(num(element.width));
  const h = Math.abs(num(element.height));
  const turn = num(element.angle);
  const spin =
    turn === 0
      ? ''
      : ` transform="rotate(${String((turn * 180) / Math.PI)} ${String(x + w / 2)} ${String(y + h / 2)})"`;
  const body = (() => {
    switch (element.type) {
      case 'rectangle':
        return `<rect x="${String(x)}" y="${String(y)}" width="${String(w)}" height="${String(h)}" rx="${element.roundness ? '8' : '0'}" ${paint(element)}/>`;
      case 'diamond':
        return `<polygon points="${String(x + w / 2)},${String(y)} ${String(x + w)},${String(y + h / 2)} ${String(x + w / 2)},${String(y + h)} ${String(x)},${String(y + h / 2)}" ${paint(element)}/>`;
      case 'ellipse':
        return `<ellipse cx="${String(x + w / 2)}" cy="${String(y + h / 2)}" rx="${String(w / 2)}" ry="${String(h / 2)}" ${paint(element)}/>`;
      case 'image':
        // The bytes live in a workspace file, not in the scene: draw a labelled frame instead.
        return `<rect x="${String(x)}" y="${String(y)}" width="${String(w)}" height="${String(h)}" fill="#eeeeee" stroke="#999999" stroke-dasharray="6 4"/><text x="${String(x + w / 2)}" y="${String(y + h / 2)}" font-size="14" text-anchor="middle" fill="#666666">image</text>`;
      case 'text': {
        const size = num(element.fontSize, 20);
        const height = num(element.lineHeight, 1.25) * size;
        const align =
          element.textAlign === 'center'
            ? 'middle'
            : element.textAlign === 'right'
              ? 'end'
              : 'start';
        const left = align === 'middle' ? x + w / 2 : align === 'end' ? x + w : x;
        const lines = clean(typeof element.text === 'string' ? element.text : '').split('\n');
        return `<text font-size="${String(size)}" text-anchor="${align}" fill="${colour(element.strokeColor, '#1d1f20')}" opacity="${String(num(element.opacity, 100) / 100)}">${lines
          .map(
            (line, index) =>
              `<tspan x="${String(left)}" y="${String(y + size * 0.85 + index * height)}">${escape(line)}</tspan>`,
          )
          .join('')}</text>`;
      }
      case 'line':
      case 'arrow':
      case 'freedraw': {
        const path = points(element);
        if (path.length < 2) return '';
        const stroke = `<polyline points="${path.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ')}" ${paint({ ...element, backgroundColor: 'transparent' })}/>`;
        const last = path.at(-1);
        const first = path[0];
        const before = path.at(-2);
        const second = path[1];
        return element.type !== 'arrow' || !last || !first || !before || !second
          ? stroke
          : `${stroke}${element.endArrowhead ? arrowHead(last, before, element) : ''}${element.startArrowhead ? arrowHead(first, second, element) : ''}`;
      }
      default:
        return '';
    }
  })();
  return body === '' || spin === '' ? body : `<g${spin}>${body}</g>`;
}

/** The scene as an SVG string and its pixel size. Exported for tests. */
export function canvasSvg(
  elements: readonly CanvasElement[],
  maxEdge: number,
): { svg: string; width: number; height: number } {
  if (elements.length > CANVAS_RENDER_MAX_ELEMENTS)
    throw new Error(`The canvas has more than ${String(CANVAS_RENDER_MAX_ELEMENTS)} elements.`);
  // One large scene must not stall the companion's event loop: refuse before building any SVG.
  let totalPoints = 0;
  let totalText = 0;
  for (const element of elements) {
    if (element.isDeleted) continue;
    if (Array.isArray(element.points)) totalPoints += element.points.length;
    if (typeof element.text === 'string') totalText += element.text.length;
  }
  if (totalPoints > CANVAS_RENDER_MAX_POINTS)
    throw new Error(`The canvas has more than ${String(CANVAS_RENDER_MAX_POINTS)} stroke points.`);
  if (totalText > CANVAS_RENDER_MAX_TEXT)
    throw new Error(
      `The canvas has more than ${String(CANVAS_RENDER_MAX_TEXT)} characters of text.`,
    );
  const visible = elements
    .filter((element) => !element.isDeleted)
    .map((element, order) => ({ element, order }))
    .sort(
      (a, b) =>
        (a.element.index ?? '').localeCompare(b.element.index ?? '', 'en') || a.order - b.order,
    )
    .map(({ element }) => element);
  const boxes = visible.flatMap((element) => {
    const bounds = canvasElementBounds(element);
    return bounds === null ? [] : [bounds];
  });
  const [minX, minY, maxX, maxY] =
    boxes.length === 0
      ? [0, 0, 256, 256]
      : [
          Math.min(...boxes.map((b) => b.x)),
          Math.min(...boxes.map((b) => b.y)),
          Math.max(...boxes.map((b) => b.x + b.width)),
          Math.max(...boxes.map((b) => b.y + b.height)),
        ];
  const width = maxX - minX + MARGIN * 2;
  const height = maxY - minY + MARGIN * 2;
  const scale = Math.min(maxEdge / Math.max(width, height), 2);
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(pixelWidth)}" height="${String(pixelHeight)}" viewBox="${String(minX - MARGIN)} ${String(minY - MARGIN)} ${String(width)} ${String(height)}" font-family="Nunito Sans"><rect x="${String(minX - MARGIN)}" y="${String(minY - MARGIN)}" width="${String(width)}" height="${String(height)}" fill="#ffffff"/>${visible.map(shape).join('')}</svg>`;
  return { svg, width: pixelWidth, height: pixelHeight };
}

/** A WOFF 1.0 font as the plain SFNT (TTF/OTF) resvg reads: each table inflated, offsets rebuilt. */
function woffToSfnt(woff: Uint8Array): Uint8Array {
  const view = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
  if (view.getUint32(0) !== 0x774f4646) throw new Error('Not a WOFF font.');
  const count = view.getUint16(12);
  const tables = Array.from({ length: count }, (_, index) => {
    const at = 44 + index * 20;
    const offset = view.getUint32(at + 4);
    const compressed = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    const raw = woff.subarray(offset, offset + compressed);
    return {
      tag: view.getUint32(at),
      checksum: view.getUint32(at + 16),
      data: compressed < length ? new Uint8Array(inflateSync(raw)) : raw,
    };
  });
  let size = 12 + 16 * count;
  for (const table of tables) size += (table.data.length + 3) & ~3;
  const out = new Uint8Array(size);
  const write = new DataView(out.buffer);
  const power = 2 ** Math.floor(Math.log2(count));
  write.setUint32(0, view.getUint32(4));
  write.setUint16(4, count);
  write.setUint16(6, power * 16);
  write.setUint16(8, Math.log2(power));
  write.setUint16(10, count * 16 - power * 16);
  let offset = 12 + 16 * count;
  tables.forEach((table, index) => {
    const at = 12 + index * 16;
    write.setUint32(at, table.tag);
    write.setUint32(at + 4, table.checksum);
    write.setUint32(at + 8, offset);
    write.setUint32(at + 12, table.data.length);
    out.set(table.data, offset);
    offset += (table.data.length + 3) & ~3;
  });
  return out;
}

let ready: Promise<Uint8Array[]> | null = null;

// shortcut: Latin glyphs only (Nunito Sans), so other scripts draw as blanks; add a fallback font
// when a drawing in another script has to be read.
function loadFonts(): Promise<Uint8Array[]> {
  ready ??= (async () => {
    await initWasm(readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
    return ['400', '700'].map((weight) =>
      woffToSfnt(
        new Uint8Array(
          readFileSync(
            require.resolve(
              `@fontsource/nunito-sans/files/nunito-sans-latin-${weight}-normal.woff`,
            ),
          ),
        ),
      ),
    );
  })();
  // A failed load is not cached, so the next call tries again.
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

/** PNG bytes of the visible elements on a white ground, longest edge at most `maxEdge` pixels. */
export async function renderCanvasPng(
  elements: readonly CanvasElement[],
  options: { maxEdge?: number } = {},
): Promise<Uint8Array> {
  const { svg } = canvasSvg(elements, Math.min(Math.max(options.maxEdge ?? 1568, 64), 4096));
  const fontBuffers = await loadFonts();
  const resvg = new Resvg(svg, {
    font: { fontBuffers, defaultFontFamily: 'Nunito Sans', sansSerifFamily: 'Nunito Sans' },
    fitTo: { mode: 'original' },
  });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}
