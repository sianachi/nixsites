import { afterEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { exportDownloadValue, publishSiteValue } from './commands/agent-records.ts';
import { createWorkspaceMcpServer } from './mcp.ts';
import { openSession } from './session.ts';

const API = 'https://core.test';
const ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE = '22222222-2222-4222-8222-222222222222';
const now = '2026-12-31T09:00:00.000Z';

const exported = (status: string) => ({
  id: ID,
  itemId: ID,
  workspaceId: WORKSPACE,
  format: 'pdf',
  scope: 'item',
  fileName: 'Note.pdf',
  mediaType: 'application/pdf',
  status,
  itemCount: 1,
  omittedCount: 0,
  byteLength: 5,
  sha256: 'a'.repeat(64),
  loss: [],
  omissions: [],
  failureCode: null,
  failureDetail: null,
  cancellationRequested: false,
  downloadReady: status === 'completed',
  createdAt: now,
  completedAt: null,
  expiresAt: null,
  uploadId: null,
});
const build = (status: string) => ({
  id: ID,
  siteId: ID,
  status,
  origin: 'manual',
  pageCount: 3,
  fileCount: 4,
  totalBytes: 10,
  loss: [],
  failureCode: status === 'failed' ? 'worker_failed' : null,
  createdAt: now,
  activatedAt: null,
});
const site = {
  id: ID,
  workspaceId: WORKSPACE,
  rootItemId: ID,
  slug: 'guide',
  layout: 'docs',
  settings: {
    name: 'Guide',
    description: '',
    accent: '',
    navigation: [],
    footerText: '',
    builtWithNix: false,
    language: 'en',
    noindex: false,
    author: null,
    typeface: 'rounded',
    headingMark: 'none',
    spacing: 'compact',
    themeItemId: null,
  },
  republishMode: 'manual',
  debounceSeconds: 60,
  status: 'draft',
  canManage: true,
  hostnames: [
    {
      hostname: 'guide.example.test',
      url: 'https://guide.example.test',
      kind: 'default',
      verified: true,
      primary: true,
      serveMode: 'serve',
      status: 'verified',
      checkedAt: null,
      checkError: null,
      managed: true,
      records: [],
    },
  ],
  excludedItemIds: [],
  datedCollections: [],
  liveBuild: null,
  latestBuild: null,
  createdAt: now,
  updatedAt: now,
  primaryHostname: 'guide.example.test',
  approvalRequired: false,
  approval: null,
};

function setup(states: { export?: string; build?: string } = {}) {
  const calls: { method: string; url: URL; body: unknown }[] = [];
  const fetchImpl = (input: string, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    return request.text().then((text) => {
      if (url.pathname === '/public/v1/auth/token')
        return Response.json({ accessToken: 'jwt', tokenType: 'Bearer', expiresInSeconds: 600 });
      calls.push({ method: request.method, url, body: text ? JSON.parse(text) : undefined });
      if (url.pathname.includes('/daily-notes/'))
        return Response.json({ itemId: ID, created: true });
      if (url.pathname.endsWith('/free-slots'))
        return Response.json({ timeZone: 'UTC', durationMinutes: 30, slots: [] });
      if (url.pathname.endsWith('/aggregate'))
        return Response.json({ total: 12, count: 3, skipped: 0, groups: [], truncated: false });
      if (url.pathname.endsWith('/download'))
        return Response.json({
          url: 'https://objects.test/file?signature=x',
          expiresAt: '2099-01-01T00:00:00.000Z',
          fileName: 'Note.pdf',
          mediaType: 'application/pdf',
          byteLength: 5,
          sha256: 'a'.repeat(64),
        });
      if (url.pathname.startsWith('/api/v1/exports'))
        return Response.json(exported(states.export ?? 'completed'));
      if (url.pathname.endsWith('/site')) return Response.json(site);
      if (url.pathname.startsWith('/api/v1/sites/'))
        return Response.json(build(states.build ?? 'live'));
      return Response.json({}, { status: 404 });
    });
  };
  vi.stubGlobal('fetch', fetchImpl);
  const session = openSession({ profile: { apiUrl: API, token: 'nixpat_x' }, fetchImpl });
  const connect = async () => {
    const server = await createWorkspaceMcpServer({
      transport: 'http',
      resolve: () => Promise.resolve(session),
    });
    const client = new Client({ name: 'test', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      return { isError: result.isError === true, text: JSON.stringify(result.content) };
    };
  };
  return { calls, session, connect };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('opens a daily note, finds free time and counts items with one call each', async () => {
  const { calls, connect } = setup();
  const call = await connect();
  const note = await call('open_daily_note', { workspaceId: WORKSPACE, date: '2026-12-31' });
  expect(note.text).toContain(`/w/${WORKSPACE}?item=${ID}`);
  await call('find_free_time', {
    workspaceId: WORKSPACE,
    from: '2027-01-04',
    to: '2027-01-08',
    durationMinutes: 30,
  });
  const sum = { workspaceId: WORKSPACE, parentId: ID, function: 'sum' };
  await call('summarize_items', { ...sum, property: 'cost', groupBy: 'status' });
  expect(calls.map(({ method, url }) => `${method} ${url.pathname}${url.search}`)).toEqual([
    `PUT /api/v1/workspaces/${WORKSPACE}/daily-notes/2026-12-31`,
    `GET /api/v1/workspaces/${WORKSPACE}/calendar/free-slots?from=2027-01-04&to=2027-01-08&durationMinutes=30`,
    `POST /api/v1/workspaces/${WORKSPACE}/query/aggregate`,
  ]);
  expect(calls[2]?.body).toMatchObject({
    scope: { parentId: ID },
    groupBy: { property: 'status' },
    aggregate: { function: 'sum', property: 'cost' },
  });
  // A sum without a property stops before Core.
  expect((await call('summarize_items', sum)).isError).toBe(true);
  expect(calls).toHaveLength(3);
});

it('exports to a download link, or says how to pick up one that is still running', async () => {
  const done = setup();
  const call = await done.connect();
  const result = await call('export_items', { itemId: ID, format: 'pdf', scope: 'subtree' });
  expect(result.text).toContain('https://objects.test/file');
  expect(done.calls[0]?.body).toMatchObject({ itemId: ID, format: 'pdf', scope: 'subtree' });

  const input = { itemId: ID, format: 'pdf', scope: 'item' as const };
  const slow = setup({ export: 'running' });
  await expect(exportDownloadValue(slow.session, input, undefined, 800)).resolves.toMatchObject({
    exportId: ID,
    status: 'running',
  });
  const failed = setup({ export: 'failed' });
  await expect(exportDownloadValue(failed.session, input)).rejects.toThrow('failed');
});

it('publishes a site only after a yes, and reports a build that failed or is still going', async () => {
  const live = setup();
  const call = await live.connect();
  expect((await call('publish_site', { itemId: ID })).isError).toBe(true);
  const viaRun = { tool: 'publish_site', arguments: { itemId: ID } };
  expect((await call('run_nix_action', viaRun)).isError).toBe(true);
  expect(live.calls).toEqual([]);
  const published = await call('publish_site', { itemId: ID, confirm: true });
  expect(published.text).toContain('https://guide.example.test');
  expect(live.calls[1]?.body).toMatchObject({ acknowledgeDisclosure: true, refreshPaths: false });

  const input = { itemId: ID, refreshPaths: false };
  const slow = setup({ build: 'building' });
  await expect(publishSiteValue(slow.session, input, undefined, 20)).resolves.toMatchObject({
    buildId: ID,
    status: 'building',
  });
  const failed = setup({ build: 'failed' });
  await expect(publishSiteValue(failed.session, input)).rejects.toThrow('worker_failed');
});
