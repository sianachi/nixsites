import ipaddr from 'ipaddr.js';
import type { Browser, BrowserContext, Route } from 'playwright';
import { fetch } from 'undici';

import { BrowserFault, type CaptureCommand } from './contracts.ts';
import { readLimited } from './network.ts';

const viewport = { width: 1280, height: 800 };
const readyTimeoutMs = 10_000;
const quietMs = 400;
const bodyLimit = 8 << 20;
const pngLimit = 2 << 20;
const requestLimit = 400;
const forwardedRequestHeaders = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'if-none-match',
];
const forwardedResponseHeaders = [
  'cache-control',
  'content-type',
  'content-security-policy',
  'etag',
  'x-content-type-options',
];

/**
 * [SEC] Opens the install's own app, signed in with a short-lived look token, and returns one PNG of one view.
 *
 * The page is the only place JavaScript runs in this worker, so everything it can reach is decided here:
 *  - Chromium keeps the launch rules every other command uses (a proxy that refuses all connections and no
 *    name resolution), so a request this file does not answer itself goes nowhere, WebSockets included.
 *  - Every request the page makes is answered by this file. Only the configured app origin (exact scheme, host
 *    and port) is fetched; any other origin, any redirect and any other `/auth/` path is aborted.
 *  - The app asks `/auth/session` for its short-lived token; this file answers with the look token. The token is
 *    never in a URL, a cookie or storage, and is sent only to the app origin by the app's own requests.
 *  - One fresh context per call, no storage or service workers, downloads and permissions denied, closed afterwards.
 */
/**
 * The token and the pages travel to the app origin in the clear on plain HTTP, so HTTP is accepted only inside the
 * install's own network: a loopback or private address, or a single-label service name. Anything else needs HTTPS.
 */
export function appOriginAllowed(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(host))
    return ['loopback', 'private', 'uniqueLocal'].includes(ipaddr.process(host).range());
  return !host.includes('.');
}

export async function captureView(
  browser: Browser,
  appOrigin: string,
  command: CaptureCommand,
  cancellation: AbortSignal,
): Promise<string> {
  if (!appOriginAllowed(appOrigin)) throw new BrowserFault('capture_unavailable');
  const session = sessionFor(command.token);
  const context = await browser.newContext({
    acceptDownloads: false,
    javaScriptEnabled: true,
    serviceWorkers: 'block',
    permissions: [],
    viewport,
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const close = (): void => {
    void context.close().catch(() => undefined);
  };
  cancellation.addEventListener('abort', close, { once: true });
  try {
    cancellation.throwIfAborted();
    const activity = { inflight: 0, last: Date.now(), requests: 0 };
    await context.route('**/*', (route) =>
      answer(route, appOrigin, session, activity, cancellation),
    );
    let windows = 0;
    context.on('page', (opened) => {
      // The app never opens a second window; one that appears is closed unread.
      if (++windows > 1) void opened.close().catch(() => undefined);
    });
    const page = await context.newPage();
    page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined));
    page.setDefaultTimeout(readyTimeoutMs);
    const deadline = Date.now() + readyTimeoutMs;
    const address = new URL(`/w/${command.workspaceId}`, appOrigin);
    address.searchParams.set('item', command.itemId);
    address.searchParams.set('view', command.viewId);
    await page
      .goto(address.href, { waitUntil: 'domcontentloaded', timeout: readyTimeoutMs })
      .catch(() => {
        throw new BrowserFault('capture_failed');
      });
    await ready(page, activity, deadline);
    const png = await shoot(page);
    if (!new URL(page.url()).pathname.startsWith('/w/'))
      throw new BrowserFault('capture_not_signed_in');
    if (png.byteLength > pngLimit) throw new BrowserFault('capture_failed');
    return png.toString('base64');
  } finally {
    cancellation.removeEventListener('abort', close);
    await context.close().catch(() => undefined);
  }
}

/**
 * What the app needs on its own origin, from how it is built and served: the shell (`/`, `/w/*`), the build output
 * (`/assets/`, `/excalidraw-assets/`, `/pdf-assets/`), the pet art (`/pets/`), the manifest and icons at the root,
 * `/web-config.json`, Core's `/api/v1/*` and the one session answer. Everything else is aborted, explicitly including
 * `/public/*`, `/collab/*`, `/mcp*`, `/internal/*` and every other `/auth/*`. `path` is already lower-cased.
 */
export function allowedPath(path: string): boolean {
  if (path.includes('..') || path.includes('\\') || /%(2e|2f|5c)/.test(path)) return false;
  return (
    path === '/' ||
    path === '/w' ||
    path === '/auth/session' ||
    path === '/web-config.json' ||
    path === '/manifest.webmanifest' ||
    /^\/nix-[\w.-]+\.(png|svg)$/.test(path) ||
    ['/w/', '/api/v1/', '/assets/', '/excalidraw-assets/', '/pdf-assets/', '/pets/'].some(
      (prefix) => path.startsWith(prefix),
    )
  );
}

type Page = Awaited<ReturnType<BrowserContext['newPage']>>;
interface Activity {
  inflight: number;
  last: number;
  requests: number;
}

/** The app's session answer for this token: a signed-in person-shaped record whose token is the look token. */
function sessionFor(token: string): string {
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    throw new BrowserFault('capture_token_invalid');
  }
  const { exp, sub } = (claims ?? {}) as { exp?: unknown; sub?: unknown };
  if (typeof exp !== 'number' || typeof sub !== 'string' || exp * 1000 - Date.now() < 5_000) {
    throw new BrowserFault('capture_token_invalid');
  }
  return JSON.stringify({
    authenticated: true,
    configured: true,
    mode: 'local',
    setupRequired: false,
    accountUrl: null,
    profile: { subject: sub, name: 'Picture of a view' },
    accessToken: token,
    expiresAt: new Date(exp * 1000).toISOString(),
  });
}

async function answer(
  route: Route,
  appOrigin: string,
  session: string,
  activity: Activity,
  cancellation: AbortSignal,
): Promise<void> {
  const request = route.request();
  const method = request.method();
  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    await route.abort('blockedbyclient');
    return;
  }
  const path = url.pathname.toLowerCase();
  if (
    url.origin !== appOrigin ||
    url.username ||
    url.password ||
    ++activity.requests > requestLimit ||
    !['GET', 'HEAD', 'POST'].includes(method) ||
    !allowedPath(path)
  ) {
    await route.abort('blockedbyclient');
    return;
  }
  if (path === '/auth/session') {
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: session,
    });
    return;
  }
  activity.inflight++;
  try {
    const headers: Record<string, string> = {};
    const sent = request.headers();
    for (const name of forwardedRequestHeaders) {
      const value = sent[name];
      if (value !== undefined) headers[name] = value;
    }
    const body = request.postDataBuffer();
    const response = await fetch(url, {
      method,
      headers,
      ...(body === null || method === 'GET' || method === 'HEAD' ? {} : { body }),
      redirect: 'manual',
      signal: AbortSignal.any([cancellation, AbortSignal.timeout(8_000)]),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      await route.abort('blockedbyclient');
      return;
    }
    const reply: Record<string, string> = {};
    for (const name of forwardedResponseHeaders) {
      const value = response.headers.get(name);
      if (value !== null) reply[name] = value;
    }
    await route.fulfill({
      status: response.status,
      headers: reply,
      body: Buffer.from(await readLimited(response, bodyLimit)),
    });
  } catch {
    await route.abort('failed').catch(() => undefined);
  } finally {
    activity.inflight--;
    activity.last = Date.now();
  }
}

/** The view has drawn once the shell's main region holds text, nothing on the page is busy, and the app has gone quiet. */
async function ready(page: Page, activity: Activity, deadline: number): Promise<void> {
  const left = (): number => deadline - Date.now();
  try {
    await page.waitForFunction(
      () => {
        const main = document.querySelector('main');
        return (
          main !== null &&
          main.innerText.trim().length > 0 &&
          document.querySelector('[aria-busy="true"]') === null
        );
      },
      undefined,
      { timeout: Math.max(left(), 1), polling: 100 },
    );
  } catch {
    throw new BrowserFault('capture_timeout');
  }
  for (;;) {
    // A refused token sends the app to its sign-in page; that is a failure, never a picture.
    if (!new URL(page.url()).pathname.startsWith('/w/'))
      throw new BrowserFault('capture_not_signed_in');
    if (activity.inflight === 0 && Date.now() - activity.last >= quietMs) return;
    if (left() <= 0) throw new BrowserFault('capture_timeout');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function shoot(page: Page): Promise<Buffer> {
  // The viewport is 1280 by 800, so the longest edge is 1280, under the 1568 cap by construction.
  const box = await page.locator('main').first().boundingBox();
  const clip = box
    ? {
        x: Math.max(0, Math.floor(box.x)),
        y: Math.max(0, Math.floor(box.y)),
        width: Math.min(viewport.width, Math.ceil(box.width)),
        height: Math.min(viewport.height, Math.ceil(box.height)),
      }
    : { x: 0, y: 0, ...viewport };
  const edge = (value: number): number => Math.max(1, Math.min(value, 1568));
  return page.screenshot({
    type: 'png',
    animations: 'disabled',
    clip: { ...clip, width: edge(clip.width), height: edge(clip.height) },
  });
}
