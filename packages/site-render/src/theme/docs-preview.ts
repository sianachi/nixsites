import { readFileSync } from 'node:fs';

import { SITE_PALETTE } from '@nix/design-tokens/site';

import { escapeHtml } from '../html/escape.js';
import type { SiteBuildManifest } from '../manifest.js';
import { entriesOf, type SitePreview } from '../site-model.js';
import { readableAccent } from './css.js';
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, wrapTitle } from './preview-image.js';

const MAX_LABELS = 6;
const FONT = 'Nunito Sans';
let icon: Buffer | undefined;

/** The official icon from apps/web/public, bundled for the standalone site worker. */
export function docsIcon(): Buffer {
  return (icon ??= readFileSync(new URL('../../assets/nix-icon-192.png', import.meta.url)));
}

function labelsFor(page: SitePreview): string[] {
  const node = page.current;
  if (node?.page.path !== page.path) return [];
  if (node.children.length > 0) {
    const children = node.collection === null ? node.children : entriesOf(node);
    return children.slice(0, MAX_LABELS).map((child) => child.page.title);
  }
  return (node.prose?.headings ?? [])
    .filter((heading) => heading.level <= 3 && heading.text.trim().length > 0)
    .slice(0, MAX_LABELS)
    .map((heading) => heading.text);
}

// Strip invalid XML characters, including a lone surrogate in an imported title.
// eslint-disable-next-line no-control-regex -- This removes invalid characters before rasterization.
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu;

function clean(value: string): string {
  return value.slice(0, 512).replace(NOT_XML, '').trim();
}

function text(
  value: string,
  x: number,
  y: number,
  size: number,
  weight: number,
  fill: string,
): string {
  return `<text x="${String(x)}" y="${String(y)}" font-size="${String(size)}" font-weight="${String(weight)}" fill="${fill}">${escapeHtml(value.replace(NOT_XML, ''))}</text>`;
}

export function docsPreviewSvg(manifest: SiteBuildManifest, page: SitePreview): string {
  const labels = labelsFor(page).map(clean).filter(Boolean);
  const palette = SITE_PALETTE.light;
  const accent = readableAccent(manifest.settings.accent, palette);
  const hasTree = labels.length > 0;
  const width = hasTree ? 592 : 1040;
  const size = hasTree ? 76 : 88;
  const title = clean(page.title) || clean(manifest.settings.name);
  const titleLines = wrapTitle(title, size, 3, width);
  const description = clean(page.description || page.caption);
  const descriptionLines = description === title ? [] : wrapTitle(description, 34, 2, width);
  const height = titleLines.length * 86 + descriptionLines.length * 44;
  const top = Math.round(349 - height / 2);
  const titleHtml = titleLines
    .map((line, index) => text(line, 64, top + 69 + index * 86, size, 800, palette.text))
    .join('');
  const descriptionHtml = descriptionLines
    .map((line, index) =>
      text(line, 67, top + titleLines.length * 86 + 39 + index * 44, 34, 400, palette.muted),
    )
    .join('');
  const parent = page.current?.parent;
  const brand =
    page.path === '/'
      ? manifest.canonicalOrigin.replace(/^https?:\/\//, '')
      : parent?.parent == null
        ? manifest.settings.name
        : `${manifest.settings.name} / ${parent.page.title}`;
  const brandLine = wrapTitle(clean(brand), 35, 1)[0] ?? '';
  const treeTop = Math.round(PREVIEW_HEIGHT / 2 - 38 * (labels.length - 1));
  const tree = hasTree
    ? `<path d="M710 ${String(treeTop - 28)}V${String(treeTop + 76 * (labels.length - 1) - 12)}" stroke="${palette.border}" stroke-width="3"/>` +
      labels
        .map((label, index) => {
          const y = treeTop + index * 76;
          const line = wrapTitle(label, 32, 1, 350)[0] ?? '';
          return `<path d="M710 ${String(y - 14)}v2q0 12 12 12h25" fill="none" stroke="${palette.border}" stroke-width="3"/><rect x="740" y="${String(y - 8)}" width="16" height="16" rx="3" fill="${accent}"/>${text(line, 776, y + 11, 32, 700, palette.text)}`;
        })
        .join('')
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${String(PREVIEW_WIDTH)}" height="${String(PREVIEW_HEIGHT)}" font-family="${FONT}"><defs><clipPath id="copy"><rect x="60" y="126" width="${String(width + 30)}" height="455"/></clipPath><clipPath id="tree"><rect x="700" y="76" width="436" height="478"/></clipPath></defs><rect width="100%" height="100%" fill="${palette.ground}"/><image x="52" y="41" width="80" height="80" xlink:href="data:image/png;base64,${docsIcon().toString('base64')}"/>${text(brandLine, 144, 94, 35, 700, accent)}<g clip-path="url(#copy)">${titleHtml}${descriptionHtml}</g><g clip-path="url(#tree)">${tree}</g></svg>`;
}
