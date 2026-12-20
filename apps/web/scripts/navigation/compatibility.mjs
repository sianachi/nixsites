import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  callOperation,
  operationById,
  isHumanOnlyForTokens,
  isHumanOnlyOperation,
} from '@nix/api-client';
import { cliSession } from './pressure.mjs';

export async function compatibility(target, fixture, invoke) {
  const old = await import(
    pathToFileURL(path.resolve('frozen/packages/api-client/dist/index.js')).href
  );
  const { client, tokens, endpoints } = await cliSession(target);
  const frozen = old.createNixClient({ baseUrl: endpoints.apiUrl, tokens });
  const checks = [];
  const additions = [];
  const prior = JSON.parse(fs.readFileSync('frozen/backend/openapi/nix-api.json', 'utf8'));
  const current = JSON.parse(fs.readFileSync(target.key + '/contract.json', 'utf8'));
  for (const [url, methods] of Object.entries(current.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (prior.paths[url]?.[method] || !operation.operationId) continue;
      const record = operationById(operation.operationId);
      assert.ok(record);
      assert.equal(isHumanOnlyOperation(record), true);
      assert.equal(isHumanOnlyForTokens(record), true);
      additions.push(record.id);
      checks.push('interactive-only ' + record.id);
    }
  }
  process.env.NIX_API_URL = target.origin;
  process.env.NIX_SESSION_TOKEN = target.token;
  const cliCatalog = await invoke('api', 'list');
  for (const name of additions) assert.ok(cliCatalog.operations.some((row) => row.id === name));
  checks.push('nixctl api list');
  const expected = await invoke('item', 'get', fixture.Atlas.Brief);
  assert.equal(expected.title, 'Atlas Brief');
  checks.push('nixctl item get');
  for (const id of [fixture.Atlas.Brief, fixture.Atlas.Roadmap, fixture.Orion.Brief]) {
    const before = await frozen.query(old.items.itemById(id));
    assert.equal(before.id, id);
    assert.equal((await frozen.query(old.locks.getItemLock(id))).locked, false);
    checks.push('frozen item, lock');
    if (!target.baseline) {
      const path = { itemId: id };
      const read = (name) => old.callOperation(frozen, name, { path });
      const open = await callOperation(client, 'GetItemOpen', { path });
      const children = await old.callOperation(frozen, 'ListItems', {
        path: { workspaceId: before.workspaceId },
        query: { parentId: id, limit: 200 },
      });
      assert.deepEqual(open.children, children);
      const links = await read('GetBacklinks');
      assert.deepEqual(open.backlinks, {
        count: links.backlinks.length,
        truncated: links.truncated,
      });
      for (const [key, name] of Object.entries({
        item: 'GetItem',
        lock: 'GetItemLock',
        schema: 'GetEffectiveSchema',
        views: 'GetContainerViews',
        comments: 'ListComments',
      })) {
        assert.deepEqual(open[key], await read(name), name + ' differs from the pinned client');
      }
      checks.push('open parity');
    }
  }
  if (!target.baseline) {
    for (const workspaceId of [fixture.Atlas.ws, fixture.Orion.ws]) {
      const path = { workspaceId };
      const read = (name, query) => old.callOperation(frozen, name, { path, query });
      const open = await callOperation(client, 'GetWorkspaceOpen', { path });
      assert.deepEqual(open.workspace, await read('GetWorkspace'));
      assert.deepEqual(open.roots, await read('ListItems', { limit: 200 }));
      assert.deepEqual(open.templates, await read('ListTemplates'));
      assert.equal(open.templatesDeferred, false);
      const runs = await read('ListWorkspacePetRuns');
      assert.equal(open.petRunsDisabled, !runs.enabled && !runs.runs.length);
      checks.push('workspace parity');
      const bootstrap = await callOperation(client, 'GetAppBootstrap', {
        query: { workspaceId },
      });
      assert.deepEqual(bootstrap.initialWorkspace, open);
      for (const [section, name] of Object.entries({
        principal: 'GetCurrentPrincipal',
        workspaces: 'ListWorkspaces',
        uiSettings: 'GetUiSettings',
        petSettings: 'GetPetSettings',
        arrangement: 'GetWorkspaceArrangement',
        inbox: 'ListNotifications',
        bookmarks: 'GetBookmarks',
      })) {
        assert.deepEqual(bootstrap[section], await old.callOperation(frozen, name, {}), section);
      }
      checks.push('bootstrap parity');
    }
  }
  await verifyMcp(target, fixture.Atlas.Brief, additions);
  checks.push('MCP get_item, discovery and human-only refusal');
  const pathName = target.key + '-compatibility.json';
  fs.writeFileSync(pathName, JSON.stringify(checks, null, 2));
  console.log(target.key, 'passed', checks.length, 'client and discovery checks');
}

// Use the same in-memory transport as the CLI's protocol tests, with a real local session.
async function verifyMcp(target, itemId, additions) {
  const sdk = createRequire(new URL('../../../cli/package.json', import.meta.url));
  const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = sdk('@modelcontextprotocol/sdk/inMemory.js');
  const { createWorkspaceMcpServer } = await import('../../../cli/src/mcp.ts');
  const server = await createWorkspaceMcpServer({ resolve: () => cliSession(target) });
  const session = new Client({ name: 'navigation-lab', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), session.connect(b)]);
  const tool = (name, args) => session.callTool({ name, arguments: args });
  try {
    const row = await tool('get_item', { itemId });
    assert.equal(JSON.parse(row.content[0].text).id, itemId);
    for (const operationId of additions) {
      const found = await tool('find_nix_action', { query: operationId, limit: 20 });
      assert.ok(!found.isError);
      assert.ok(
        !JSON.parse(found.content[0].text).operations.some(
          (row) => row.operationId === operationId,
        ),
      );
      const refused = await tool('run_nix_action', { operationId });
      assert.ok(refused.isError);
      assert.match(refused.content[0].text, /yourself in Nix/);
    }
  } finally {
    await session.close();
    await server.close();
  }
}
