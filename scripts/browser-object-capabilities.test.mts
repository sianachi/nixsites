import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import webConfig, {
  contentSecurityPolicy,
  parseObjectStorePublicOrigin,
} from '../apps/web/vite.config.ts';

const repo = new URL('../', import.meta.url);

test('accepts one exact safe object-store origin and refuses ambiguous values', () => {
  assert.equal(
    parseObjectStorePublicOrigin('https://objects.example.test:9443/'),
    'https://objects.example.test:9443',
  );
  assert.equal(parseObjectStorePublicOrigin('http://127.0.0.1:7070'), 'http://127.0.0.1:7070');

  for (const value of [
    '',
    ' https://objects.example.test',
    'http://objects.example.test',
    'ftp://objects.example.test',
    'https://user@objects.example.test',
    'https://objects.example.test/storage',
    'https://objects.example.test?mode=public',
    'https://objects.example.test#public',
    'https://one.example.test https://two.example.test',
  ]) {
    assert.throws(() => parseObjectStorePublicOrigin(value));
  }
});

test('the browser CSP admits local blob reads and exactly the configured object-store origin', () => {
  const policy = contentSecurityPolicy('https://objects.example.test:9443');
  const connectSource = policy
    .split(';')
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith('connect-src '));

  assert.equal(connectSource, "connect-src 'self' blob: https://objects.example.test:9443");
  assert.doesNotMatch(connectSource ?? '', /(?:^|\s)(?:https:|http:|\*)($|\s)/u);
});

test('Vite removes the fail-closed meta fallback and serves the configured CSP as a header', async () => {
  const html = await readFile(new URL('apps/web/index.html', repo), 'utf8');
  const plugin = webConfig.plugins?.find(
    (candidate) =>
      typeof candidate === 'object' &&
      candidate !== null &&
      'name' in candidate &&
      candidate.name === 'nix-configured-content-security-policy',
  );
  assert.ok(plugin !== undefined && typeof plugin === 'object');
  assert.ok('transformIndexHtml' in plugin && typeof plugin.transformIndexHtml === 'function');

  const transformed = plugin.transformIndexHtml(html);
  assert.equal(typeof transformed, 'string');
  assert.doesNotMatch(String(transformed), /http-equiv="Content-Security-Policy"/u);

  const expected = contentSecurityPolicy('http://localhost:7070');
  const developmentExpected = expected.replace(
    /script-src 'self' [^;]+/u,
    "script-src 'self' 'unsafe-inline'",
  );
  assert.equal(webConfig.server?.headers?.['Content-Security-Policy'], developmentExpected);
  assert.equal(webConfig.preview?.headers?.['Content-Security-Policy'], expected);
});

test('the public API policy admits only the configured object origin', async () => {
  const policy = await readFile(new URL('backend/src/Nix.Api/Hosting/web-csp.txt', repo), 'utf8');
  for (const name of ['connect-src', 'media-src']) {
    assert.equal(
      policy
        .split(';')
        .map((value) => value.trim())
        .find((value) => value.startsWith(name)),
      `${name} 'self' blob: {storage}`,
    );
  }
});

test('production Compose pins worker capabilities to the selected provider', async () => {
  const compose = await readFile(new URL('deploy/compose.prod.yml', repo), 'utf8');
  assert.ok(
    compose.includes('Nix__ObjectStorage__PublicOrigin: ${NIX_OBJECT_STORE_PUBLIC_ORIGIN:-}'),
  );
  assert.ok(
    compose.includes(
      'NIX_SITES_OBJECT_ORIGINS: ${NIX_OBJECT_STORE_ENDPOINT:-},${NIX_OBJECT_STORE_PUBLIC_ORIGIN:-${NIX_PUBLIC_ORIGIN}}',
    ),
  );
  assert.ok(compose.includes('NIX_STORAGE_PROVIDER: ${NIX_STORAGE_PROVIDER:-s3}'));
});
