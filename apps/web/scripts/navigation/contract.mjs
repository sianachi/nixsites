// Verify all operations and components from an existing release, including transitive schemas.
// Usage from the repo root: node apps/web/scripts/navigation/contract.mjs <reference SHA>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import ts from 'typescript';
import assert from 'node:assert/strict';

const ref = process.argv[2];
assert.match(ref, /^[a-f0-9]{7,40}$/);
const allowed = new Map([
  ['GetItemOpen', 'GET /api/v1/items/{itemId}/open'],
  ['GetWorkspaceOpen', 'GET /api/v1/workspaces/{workspaceId}/open'],
  ['GetAppBootstrap', 'GET /api/v1/me/bootstrap'],
  ['GetMessageThread', 'GET /api/v1/items/{itemId}/thread'],
  ['GetItemPath', 'GET /api/v1/items/{itemId}/path'],
  ['GetHabitTrackers', 'GET /api/v1/workspaces/{workspaceId}/habits'],
  ['GetHiddenItemTitles', 'GET /api/v1/workspaces/{workspaceId}/hidden-item-titles'],
  ['StreamMyChanges', 'POST /api/v1/me/changes/stream'],
  ['GetMyDay', 'GET /api/v1/workspaces/{workspaceId}/my-day'],
]);
const load = (file) => [
  JSON.parse(
    execFileSync('git', ['show', ref + ':' + file], {
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
    }),
  ),
  JSON.parse(fs.readFileSync(file, 'utf8')),
];
const [oldApi, api] = load('backend/openapi/nix-api.json');
const [oldPolicy, policy] = load('packages/api-client/src/pet-capabilities.json');
function compare(oldApi, oldPolicy) {
  let operations = 0;
  assert.deepEqual(api.openapi, oldApi.openapi);
  for (const [path, entry] of Object.entries(oldApi.paths)) {
    for (const [method, original] of Object.entries(entry)) {
      assert.deepEqual(api.paths[path]?.[method], original, method + ' ' + path);
      if (original.operationId) operations++;
    }
  }
  for (const [type, entries] of Object.entries(oldApi.components)) {
    for (const [key, value] of Object.entries(entries))
      assert.deepEqual(api.components[type]?.[key], value, type + '/' + key);
  }
  for (const [key, value] of Object.entries(oldPolicy))
    assert.deepEqual(policy[key], value, 'policy ' + key);
  for (const [path, entry] of Object.entries(api.paths)) {
    for (const [method, op] of Object.entries(entry)) {
      if (!op.operationId || oldApi.paths[path]?.[method]) continue;
      assert.equal(allowed.get(op.operationId), method.toUpperCase() + ' ' + path, op.operationId);
      assert.equal(policy[op.operationId]?.mode, 'human', op.operationId);
    }
  }
  const catalog = Object.entries(api.paths)
    .filter(([path]) => path.startsWith('/api/v1/'))
    .flatMap(([, p]) => Object.values(p).map((op) => op.operationId))
    .filter(Boolean);
  assert.equal(catalog.length, new Set(catalog).size);
  assert.deepEqual(
    Object.keys(policy)
      .filter((id) => policy[id].path?.startsWith('/api/v1/'))
      .sort(),
    catalog.sort(),
  );
  return {
    operations,
    schemas: Object.keys(oldApi.components.schemas).length,
    added: catalog.filter((id) => !(id in oldPolicy)),
  };
}

console.log(JSON.stringify({ ref, ...compare(oldApi, oldPolicy) }));
const previous = process.argv[3];
if (previous) {
  assert.match(previous, /^[a-z][a-z0-9-]{0,31}$/);
  assert.ok(process.env.LAB);
  const read = (name) =>
    JSON.parse(fs.readFileSync(process.env.LAB + '/' + previous + '/' + name + '.json', 'utf8'));
  console.log(JSON.stringify({ previous, ...compare(read('contract'), read('pet-capabilities')) }));
}

// Check the generated TypeScript surface too. An unchanged wire schema alone
// cannot catch a generated alias being renamed by a collision with a new one.
function signatures(source) {
  const file = ts.createSourceFile('api.ts', source, ts.ScriptTarget.Latest, true);
  const result = new Map();
  function collect(prefix, members) {
    for (const member of members) {
      const key = prefix + '.' + member.name.getText(file);
      if (key === 'components.schemas' && ts.isTypeLiteralNode(member.type))
        collect(key, member.type.members);
      else result.set(key, member.getText(file));
    }
  }
  for (const statement of file.statements) {
    if (ts.isInterfaceDeclaration(statement)) collect(statement.name.text, statement.members);
    else if (ts.isTypeAliasDeclaration(statement))
      result.set(statement.name.text, statement.getText(file));
  }
  assert.ok(result.size > 800);
  return result;
}
const generated = 'packages/api-client/src/generated/api.ts';
const now = signatures(fs.readFileSync(generated, 'utf8'));
function compareTypes(label, source) {
  const prior = signatures(source);
  for (const [name, text] of prior)
    assert.equal(now.get(name), text, 'Generated type changed ' + name);
  console.log(
    JSON.stringify({ typesFrom: label, signatures: prior.size, additional: now.size - prior.size }),
  );
}
compareTypes(
  ref,
  execFileSync('git', ['show', ref + ':' + generated], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }),
);
if (previous)
  compareTypes(previous, fs.readFileSync(process.env.LAB + '/' + previous + '/api.ts', 'utf8'));
