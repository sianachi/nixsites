import { createHash } from 'node:crypto';
import { createNixClient, health, NixApiError } from '@nix/api-client';
import { z } from 'zod';
import { printResult, type OutputOptions } from '../output.ts';

function coreOrigin(value: string): string {
  const message =
    '--api-url must be an HTTP(S) origin without credentials, a path, query or fragment.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(message);
  }
  if (
    value !== value.trim() ||
    value.length > 2048 ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  )
    throw new Error(message);
  return url.origin;
}

const browserSessionSchema = z.object({ authenticated: z.boolean(), configured: z.boolean() });

async function checkBrowserSession(origin: string, signal?: AbortSignal): Promise<void> {
  const response = await fetch(new URL('/auth/session', origin), {
    credentials: 'omit',
    redirect: 'error',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(5000)]),
  }).catch(() => {
    throw new Error('The browser-session endpoint could not be reached.');
  });
  if (!response.ok)
    throw new Error(`The browser-session endpoint returned HTTP ${String(response.status)}.`);
  const parsed = await response
    .json()
    .then((value: unknown) => browserSessionSchema.safeParse(value))
    .catch(() => null);
  if (
    response.headers.get('content-type')?.split(';', 1)[0]?.trim() !== 'application/json' ||
    !parsed?.success
  )
    throw new Error('The browser-session endpoint returned an unexpected response.');
}

async function checkWebHost(origin: string, signal?: AbortSignal): Promise<void> {
  async function probe(path: string, expected = [200]) {
    const response = await fetch(new URL(path, origin), {
      credentials: 'omit',
      redirect: 'manual',
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10000)]),
    });
    if (!expected.includes(response.status)) {
      await response.body?.cancel();
      throw new Error(`Unexpected HTTP ${String(response.status)} for ${path}.`);
    }
    return response;
  }

  const index = await probe('/');
  const csp = index.headers.get('content-security-policy') ?? '';
  const shell = await index.text();
  const boot = /<script>([\s\S]+?)<\/script>/.exec(shell.replace(/<!--[\s\S]*?-->/g, ''))?.[1];
  if (!boot || !csp.includes(`'sha256-${createHash('sha256').update(boot).digest('base64')}'`))
    throw new Error('The app shell bootstrap script does not match its security policy.');
  if (
    !/(^|;)\s*frame-ancestors 'none'\s*($|;)/.test(csp) ||
    index.headers.get('x-frame-options') !== 'DENY' ||
    !index.headers.get('cache-control')?.includes('no-cache')
  )
    throw new Error('The app shell, cache policy or script security policy is invalid.');

  for (const path of ['/setup', '/w/health-check']) {
    if ((await (await probe(path)).text()) !== shell)
      throw new Error(`Missing application shell for ${path}.`);
  }
  const config = await probe('/web-config.json');
  const webConfig = z.object({
    landing: z.boolean(),
    demo: z.boolean(),
    release: z.object({ version: z.string(), commit: z.string() }),
  });
  if (
    !config.headers.get('cache-control')?.includes('no-store') ||
    !webConfig.safeParse(await config.json().catch(() => null)).success
  )
    throw new Error('The public configuration or its cache policy is invalid.');
  const worker = await probe('/service-worker.js');
  await worker.body?.cancel();
  if (
    !worker.headers.get('cache-control')?.includes('no-store') ||
    !worker.headers.get('content-type')?.includes('javascript')
  )
    throw new Error('The service worker or its cache policy is invalid.');
  for (const path of [
    '/assets/missing.js',
    '/api/v1/missing',
    '/internal/health',
    '/collab/internal/health',
    '/public/v1/auth/jwks',
    '/storage/transfer',
  ]) {
    const response = await probe(
      path,
      path === '/storage/transfer' ? [403, 404] : path === '/api/v1/missing' ? [401, 404] : [404],
    );
    await response.body?.cancel();
  }
}

/** Probes public Core routes without reading a profile or acquiring any credentials. */
export async function readHealth(
  apiUrl: string,
  output: OutputOptions,
  signal?: AbortSignal,
  { checkSession, checkWeb }: { checkSession?: boolean; checkWeb?: boolean } = {},
): Promise<void> {
  const origin = coreOrigin(apiUrl);
  const client = createNixClient({
    baseUrl: origin,
    timeoutMs: 5000,
    tokens: {
      getAccessToken: () => null,
      refreshAccessToken: () => Promise.resolve(null),
    },
  });
  const [alive, status] = await Promise.all([
    client.query(health.liveness(), { forceRefresh: true, signal }).catch((error: unknown) => {
      if (error instanceof NixApiError && error.status === 404) return { status: 'private' };
      throw error;
    }),
    client.query(health.serviceStatus(), { forceRefresh: true, signal }),
  ]);
  if (checkWeb) {
    if (alive.status !== 'private')
      throw new Error('The private liveness probe is publicly accessible.');
    await checkWebHost(origin, signal);
  }
  if (checkSession) await checkBrowserSession(origin, signal);
  printResult(
    {
      apiUrl: origin,
      liveness: alive.status,
      ...status,
      dependenciesChecked: false,
      ...(checkWeb ? { web: 'available' } : {}),
      ...(checkSession ? { browserSession: 'available' } : {}),
    },
    output,
  );
}
