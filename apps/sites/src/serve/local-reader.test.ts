import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readServeConfig } from './config.ts';
import { createLocalReader } from './local-reader.ts';

describe('the read-only publication mount', () => {
  let root: string;
  const key = 'sites/123/builds/456/index.html';

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'nix-published-'));
    await mkdir(join(root, 'sites/123/builds/456'), { recursive: true });
    await writeFile(join(root, key), 'abcdef');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('works without S3 settings and serves a bounded byte range', async () => {
    const config = readServeConfig({
      NIX_STORAGE_PROVIDER: 'local',
      NIX_SITES_ALLOWED_SUFFIX: 'sites.test',
      NIX_SITES_OBJECT_PATH: root,
    });
    expect(config.storage).toEqual({ provider: 'local', path: root });
    const reader = createLocalReader(root);
    const head = await reader.open(key, 'HEAD');
    expect(head).toMatchObject({ status: 200, length: 6, body: null });
    const full = await reader.open(key, 'GET');
    expect(await new Response(full?.body).text()).toBe('abcdef');
    const slice = await reader.open(key, 'GET', 'bytes=2-4');
    expect(slice).toMatchObject({
      status: 206,
      length: 3,
      contentRange: 'bytes 2-4/6',
      etag: head?.etag,
    });
    expect(await new Response(slice?.body).text()).toBe('cde');
    const suffix = await reader.open(key, 'GET', 'bytes=-2');
    expect(await new Response(suffix?.body).text()).toBe('ef');
    expect(await reader.open(key, 'GET', 'bytes=6-')).toMatchObject({
      status: 416,
      contentRange: 'bytes */6',
      body: null,
    });
  });

  it('refuses unpublished paths, traversal and links even on the mounted volume', async () => {
    const reader = createLocalReader(root);
    await writeFile(join(root, 'private'), 'private');
    await symlink(join(root, 'private'), join(root, 'sites/link'));
    await symlink(root, join(root, 'sites/alias'));
    for (const path of [
      'private',
      '../private',
      'sites/../private',
      'sites/link',
      'sites/alias/private',
      '.staging',
      'sites/missing',
    ]) {
      expect(await reader.open(path, 'GET')).toBeNull();
    }
  });
});
