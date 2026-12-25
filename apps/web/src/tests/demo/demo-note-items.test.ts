import { createNixClient, items, navigation, structure, views } from '@nix/api-client';
import { expect, it } from 'vitest';
import { createDemoWorkspace, DEMO_WORKSPACE, PICNIC } from '../../demo/demo-core';
import { planNote } from '../../demo/demo-note-plan';

function demo() {
  const workspace = createDemoWorkspace();
  const client = createNixClient({
    baseUrl: 'https://demo.test',
    tokens: {
      getAccessToken: () => Promise.resolve('demo'),
      refreshAccessToken: () => Promise.resolve('demo'),
    },
    fetch: workspace.fetch,
  });
  const read = async () => {
    const result = await client.query(navigation.openItem(PICNIC), { forceRefresh: true });
    return result.children?.items ?? [];
  };
  const change = (id: string, patch: Record<string, string | boolean>) =>
    client.execute(structure.setItemProperties(id, patch));
  return {
    client,
    read,
    change,
    apply: (text: string) => workspace.organizer.apply(planNote(text)),
  };
}

it('reuses real rows on an edit, keeps moves and ticks, and can undo just the conversion', async () => {
  const { client, read, apply, change } = demo();
  const edit = apply('Ada: Book train\nSam: Check bags');
  const first = await read();
  expect(first.map((item) => item.title)).toEqual(['Book train', 'Check bags']);
  const train = first[0];
  if (!train) throw new Error('Expected first row');
  await change(train.id, { done: true, group: 'Sam' });
  await client.execute(
    items.createItem(DEMO_WORKSPACE, {
      parentId: PICNIC,
      type: 'note',
      title: 'My own item',
      properties: { group: 'Ada' },
    }),
  );
  expect(apply('Ada: Book train\nSam: Check bags')).toBeNull();
  const revision = apply('Ada: Book train\nMina: Collect tickets');
  const changed = await read();
  expect(changed.find((item) => item.id === train.id)?.properties).toMatchObject({
    done: true,
    group: 'Sam',
  });
  expect(changed.map((item) => item.title)).toEqual([
    'Book train',
    'Collect tickets',
    'My own item',
  ]);
  expect(
    (await client.query(structure.effectiveSchema(PICNIC), { forceRefresh: true })).properties.find(
      (field) => field.key === 'group',
    )?.options,
  ).toContain('Mina');
  revision?.undo();
  const restored = await read();
  expect(restored.map((item) => item.title)).toEqual(['Book train', 'Check bags', 'My own item']);
  expect(restored[0]?.properties).toMatchObject({ done: true, group: 'Sam' });
  edit?.undo();
  expect((await read()).map((item) => item.title)).toContain('My own item');
  const restoredSchema = await client.query(structure.effectiveSchema(PICNIC), {
    forceRefresh: true,
  });
  expect(restoredSchema.properties.find((field) => field.key === 'group')?.options).toContain(
    'Ada',
  );
  expect((await read()).map((item) => item.title)).toContain('Sandwiches');
});

it('preserves a renamed card and a card with children when replacing the original plan', async () => {
  const { client, read, apply } = demo();
  apply('Ada: Book train\nSam: Check bags\nSam: Fetch tickets');
  const [train, bags] = await read();
  if (!train || !bags) throw new Error('Expected a train and bags');
  await client.execute(items.renameItem(DEMO_WORKSPACE, train.id, 'Take the ferry'));
  await client.execute(
    items.createItem(DEMO_WORKSPACE, {
      parentId: bags.id,
      type: 'note',
      title: 'Pack camera',
    }),
  );
  apply('Luis: Buy flowers');
  const revised = await read();
  expect(revised.find((item) => item.id === train.id)?.title).toBe('Take the ferry');
  expect(revised.find((item) => item.id === bags.id)?.hasChildren).toBe(true);
  expect(revised.map((item) => item.title)).not.toContain('Fetch tickets');
  const schema = await client.query(structure.effectiveSchema(PICNIC), { forceRefresh: true });
  expect(schema.properties.find((field) => field.key === 'group')?.options).toEqual(
    expect.arrayContaining(['Luis', 'Ada', 'Sam']),
  );
});

it('shares the same progress when a checklist item is ticked or a board card is moved', async () => {
  const { client, read, apply, change } = demo();
  apply('Call Tom\nBuy balloons\n[x] Set a date');
  const tasks = await read();
  expect(tasks[2]?.properties).toMatchObject({ group: 'Done', done: true });
  const first = tasks[0];
  if (!first) throw new Error('Expected a task');
  expect((await change(first.id, { group: 'In progress' })).properties).toMatchObject({
    done: false,
  });
  expect((await change(first.id, { done: true })).properties).toMatchObject({ group: 'Done' });
  expect((await change(first.id, { done: false })).properties).toMatchObject({
    group: 'In progress',
  });
  expect((await change(first.id, { group: 'Done' })).properties).toMatchObject({ done: true });
  expect((await change(first.id, { group: 'To do' })).properties).toMatchObject({ done: false });
  expect((await client.query(views.containerViews(PICNIC))).default).toBe('document');
  expect((await demo().read()).map((item) => item.title)).not.toContain('Buy balloons');
});
