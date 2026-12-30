import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';
import { createInMemoryTokenStore } from '../auth.js';
import { createNixClient } from '../client.js';
import { server, testUrl, TEST_BASE_URL } from '../testing/server.js';
import { changeStructure, setItemProperties } from './structure.js';

it('keeps the companion review outside the property bag and preserves legacy patches', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const properties = { points: 4 };
  const review = {
    workspaceId: '22222222-2222-4222-8222-222222222222',
    parentId: '33333333-3333-4333-8333-333333333333',
    updatedAt: '2026-10-01T12:13:14.123456Z',
    viewId: 'today',
    viewVersion: 'revision',
  };
  expect(setItemProperties(id, properties).body).toEqual({ properties });
  expect(setItemProperties(id, properties, false).body).toEqual({ properties, strict: false });
  expect(setItemProperties(id, properties, true, review).body).toEqual({
    properties,
    strict: true,
    companionReview: review,
  });
});

it('previews without invalidating data, then submits the reviewed version and undo receipt', async () => {
  const id = 'a1111111-1111-4111-8111-111111111111';
  const sent: unknown[] = [];
  server.use(
    http.post(testUrl('/api/v1/items/' + id + '/structure-changes'), async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({
        version: 'checked',
        truncated: false,
        items: [
          { id, title: 'Example', depth: 0, parentId: null, before: {}, after: {}, issues: [] },
        ],
        issues: [],
        undoToken: sent.length === 2 ? 'receipt' : null,
      });
    }),
  );
  const client = createNixClient({
    baseUrl: TEST_BASE_URL,
    tokens: createInMemoryTokenStore({
      initialAccessToken: 'token',
      refresh: () => Promise.resolve(null),
    }),
  });
  const schema = { properties: [], inherit: true };
  const plan = { baseSchema: schema, schema, choices: [], views: { views: [], default: null } };
  const preview = changeStructure(id, { ...plan, apply: false });
  expect(preview.invalidates).toEqual([]);
  const { version } = await client.execute(preview);
  const apply = changeStructure(id, { ...plan, apply: true, expectedPreview: version });
  expect(apply.invalidates).toContainEqual(['items']);
  const { undoToken } = await client.execute(apply);
  if (!undoToken) throw new Error('Expected an undo receipt');
  await client.execute(changeStructure(id, { undoToken }));
  expect(sent).toEqual([
    { ...plan, apply: false },
    { ...plan, apply: true, expectedPreview: 'checked' },
    { undoToken: 'receipt' },
  ]);
});
