// @vitest-environment node

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Crawlers that build a link preview (Reddit, X, Slack, Discord, LinkedIn) read index.html and do
 * not run the app. These tags are the card for the public pages. Published sites draw their own.
 */

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const html = readFileSync(join(appRoot, 'index.html'), 'utf8');

const DESCRIPTION =
  'An open-source, self-hosted workspace for notes, tasks, projects and calendars. Connect your AI agents through MCP.';
const TITLE = 'Nixsites | Your workspace, Your data, Your AI';
const IMAGE = 'https://nixsites.com/nixsites-og-v2.png';
const PAGE = 'https://nixsites.com/';
const ALT =
  'Nixsites. Your workspace, Your data, Your AI. Pip the owl stands beside a blue folder, a project checklist and a calendar.';

function meta(key: string): string {
  const pattern = new RegExp(
    `<meta\\s+(?:name|property)="${key}"\\s+content="([^"]*)"\\s*/?>`,
    'u',
  );
  const value = pattern.exec(html)?.[1];
  if (value === undefined) {
    throw new Error(`no meta ${key}`);
  }
  return value;
}

function pngDimensions(path: string): readonly [number, number] {
  const bytes = readFileSync(path);
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe('link previews for the public pages', () => {
  it('describes the page for Open Graph and Twitter cards', () => {
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(meta('description')).toBe(DESCRIPTION);
    expect(meta('og:type')).toBe('website');
    expect(meta('og:site_name')).toBe('Nixsites');
    expect(meta('og:title')).toBe(TITLE);
    expect(meta('og:description')).toBe(DESCRIPTION);
    expect(meta('og:url')).toBe(PAGE);
    expect(meta('og:image')).toBe(IMAGE);
    expect(meta('og:image:type')).toBe('image/png');
    expect(meta('og:image:width')).toBe('1200');
    expect(meta('og:image:height')).toBe('630');
    expect(meta('og:image:alt')).toBe(ALT);
    expect(meta('twitter:card')).toBe('summary_large_image');
    expect(meta('twitter:title')).toBe(TITLE);
    expect(meta('twitter:description')).toBe(DESCRIPTION);
    expect(meta('twitter:url')).toBe(PAGE);
    expect(meta('twitter:image')).toBe(IMAGE);
    expect(meta('twitter:image:alt')).toBe(ALT);
  });

  it('ships the preview image at the path the card names, 1200 by 630', () => {
    const path = new URL(IMAGE).pathname;
    expect(pngDimensions(join(appRoot, 'public', path))).toEqual([1200, 630]);
  });
});
