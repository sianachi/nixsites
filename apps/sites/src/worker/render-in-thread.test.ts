import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import {
  loadPreviewRasterizer,
  parseSiteManifest,
  parseSitePages,
  prepareDownload,
  renderSite,
  type RenderSiteInput,
} from '@nix/site-render';
import { describe, expect, it, vi } from 'vitest';

import { fileBuffers } from './file-buffers.ts';
import { renderInThread } from './render-in-thread.ts';

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../packages/site-render/src/__fixtures__/blog',
);
const read = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURE, name), 'utf8'));
const manifest = parseSiteManifest(read('manifest.json'));
const pages = parseSitePages(read('pages.json'), manifest);
const site: RenderSiteInput = {
  manifest,
  pages,
  bodies: new Map(),
  assets: new Map(),
};
const signal = new AbortController().signal;

function customSite(): RenderSiteInput {
  const theme = pages.at(-1);
  if (theme === undefined) throw new Error('The fixture has no pages.');
  return {
    ...site,
    manifest: {
      ...manifest,
      layout: 'custom',
      settings: { ...manifest.settings, themeItemId: theme.itemId },
    },
    pages: [...pages.slice(0, -1), { ...theme, properties: { files: ['nix-file:f0'] } }],
    downloads: new Map([
      [
        'f0',
        prepareDownload(
          new TextEncoder().encode('<main>{{ nix.body | raw }}</main>'),
          'text/plain',
          'theme.txt',
        ),
      ],
    ]),
    fileNames: new Map([['f0', 'layout.liquid']]),
  };
}

describe('renderInThread', () => {
  it('renders the same bytes as rendering in place', async () => {
    const inPlace = renderSite({ ...site, previews: await loadPreviewRasterizer() });
    const threaded = await renderInThread(site, signal);
    const plain = (files: typeof inPlace.files) =>
      files.map((file) => ({ ...file, bytes: Buffer.from(file.bytes).toString('base64') }));
    expect(plain(threaded.files)).toEqual(plain(inPlace.files));
    expect(threaded.loss).toEqual(inPlace.loss);
  });

  it('deduplicates shared files and leaves buffers backing partial views with the caller', () => {
    const file = { bytes: new Uint8Array(64) };
    const partial = { bytes: new Uint8Array(32).subarray(1) };
    expect(fileBuffers([file], [file, partial])).toEqual([file.bytes.buffer]);
  });

  it('lets the event loop run while a custom layout is rendering', async () => {
    const input = customSite();
    const theme = input.downloads?.get('f0')?.bytes;
    expect(theme?.length).toBeGreaterThan(0);
    const work = renderInThread(input, signal);
    expect(theme?.length).toBe(0);
    const tick = setImmediate('tick');
    expect(await Promise.race([work, tick])).toBe('tick');
    expect((await work).files.length).toBeGreaterThan(0);
  });

  it('stops a build at its whole-site deadline', async () => {
    vi.useFakeTimers();
    try {
      const work = renderInThread(customSite(), signal, 60_000);
      vi.advanceTimersByTime(60_000);
      await expect(work).rejects.toMatchObject({
        code: 'site_render_failed',
        message: expect.stringContaining('took longer than') as string,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports oversized output before returning any files', async () => {
    await expect(
      renderInThread({ ...customSite(), maxRenderedBytes: 1 }, signal),
    ).rejects.toMatchObject({
      code: 'site_too_large',
    });
  });

  it('reports a theme mistake with its message', async () => {
    const missing: RenderSiteInput = { ...site, manifest: { ...manifest, layout: 'custom' } };
    await expect(renderInThread(missing, signal)).rejects.toMatchObject({
      code: 'site_render_failed',
      message: 'The custom layout needs a theme page.',
    });
  });

  it('stops when the job is aborted', async () => {
    const work = new AbortController();
    const running = renderInThread(customSite(), work.signal);
    work.abort(new Error('lease lost'));
    await expect(running).rejects.toThrow('lease lost');
  });
});
