import { parentPort, workerData } from 'node:worker_threads';

import {
  loadPreviewRasterizer,
  renderSite,
  SiteManifestError,
  SiteSizeError,
  type RenderSiteInput,
} from '@nix/site-render';

import { fileBuffers } from './file-buffers.ts';

const input = workerData as Omit<RenderSiteInput, 'previews'>;
if (parentPort === null) throw new Error('The site renderer needs a worker thread.');
try {
  // The rasterizer is a function, so it must be loaded in the worker.
  const rendered = renderSite({ ...input, previews: await loadPreviewRasterizer() });
  parentPort.postMessage({ rendered }, fileBuffers(rendered.files));
} catch (error) {
  if (error instanceof SiteSizeError)
    parentPort.postMessage({ code: 'site_too_large', message: error.message });
  else if (error instanceof SiteManifestError)
    parentPort.postMessage({ code: 'site_render_failed', message: error.message });
  else throw error;
}
