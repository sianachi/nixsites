import { Worker } from 'node:worker_threads';

import type { RenderSiteInput, RenderedSite } from '@nix/site-render';

import { JobError } from './dispatch.ts';
import { fileBuffers } from './file-buffers.ts';

// Liquid limits each template separately. Bound the wall time for the entire site too.
const RENDER_LIMIT_MS = 10 * 60_000;

type Reply =
  { rendered: RenderedSite } | { code: 'site_render_failed' | 'site_too_large'; message: string };

/**
 * Keep synchronous themes off the event loop shared with collaboration and the companion.
 * The worker takes ownership of the job's images and downloads. The caller no longer needs them.
 */
export async function renderInThread(
  input: Omit<RenderSiteInput, 'previews'>,
  signal: AbortSignal,
  limitMs = RENDER_LIMIT_MS,
): Promise<RenderedSite> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./render-thread.ts', import.meta.url), {
    workerData: input,
    transferList: fileBuffers(input.assets.values(), input.downloads?.values() ?? []),
  });
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<RenderedSite>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new JobError(
            'site_render_failed',
            `Building the site took longer than ${String(limitMs / 60_000)} minutes, so it was stopped. With a custom layout, look for slow loops in its templates.`,
          ),
        );
      }, limitMs);
      abort = () => {
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', abort, { once: true });
      worker.once('message', (reply: Reply) => {
        if ('rendered' in reply) resolve(reply.rendered);
        else reject(new JobError(reply.code, reply.message));
      });
      worker.once('error', reject);
      worker.once('messageerror', reject);
      // After a reply or an error this is a no-op; alone it means the thread just died.
      worker.once('exit', (code) => {
        reject(new Error(`The render thread exited with code ${String(code)}.`));
      });
    });
  } finally {
    clearTimeout(timer);
    if (abort !== undefined) signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
