import fs from 'node:fs';
import assert from 'node:assert/strict';
export async function seed(cli) {
  let writes = 0;
  const spaces = await cli('ws', 'list');
  const first = spaces.workspaces.find((w) => w.name === 'Acme Engineering');
  assert.ok(first);
  const second =
    spaces.workspaces.find((w) => w.name === 'Acme Operations') ??
    (await cli('ws', 'create', 'Acme Operations'));
  assert.ok(second.id);
  const cfg = fs.existsSync('items.json')
    ? JSON.parse(fs.readFileSync('items.json'))
    : { items: {}, bodies: {} };
  const persist = () => fs.writeFileSync('items.json', JSON.stringify(cfg, null, 2));
  async function create(ws, title, parent, props = {}) {
    const key = ws + '/' + title;
    if (cfg.items[key]) return cfg.items[key];
    // Allow room in the normal writes window for schema, view and document operations.
    if (writes === 100) {
      console.log('Waiting for the next fixture write window');
      await new Promise((resolve) => setTimeout(resolve, 61000));
      writes = 0;
    }
    writes++;
    const row = await cli(
      'item',
      'create',
      '--workspace',
      ws,
      '--title',
      title,
      ...(parent ? ['--parent', parent] : []),
      '--idempotency-key',
      'ad001220-0000-4000-8000-' + String(Object.keys(cfg.items).length + 1).padStart(12, '0'),
      ...Object.entries(props).flatMap(([k, v]) => ['--prop', k + '=' + v]),
    );
    assert.ok(row.id);
    cfg.items[key] = row.id;
    persist();
    return row.id;
  }
  const content = async (id, marker, n) => {
    const words =
      'The team reviewed the release checklist and the remaining work for this week. We walked through the open issues, checked the results together and recorded decisions for the next planning meeting.';
    const markdown = [
      marker + ' begins here.',
      ...Array.from(
        { length: n },
        (_, i) =>
          (i % 6 === 0 ? '## Week ' + (i / 6 + 1) + '\n\n' : '') +
          'Entry ' +
          (i + 1) +
          '. ' +
          words,
      ),
      'End of ' + marker + '.',
    ].join('\n\n');
    if (!cfg.bodies[id]) {
      fs.writeFileSync('note.md', markdown);
      await cli('note', 'write', id, '--file', 'note.md');
    }
    const actual = JSON.stringify(await cli('note', 'read', id));
    assert.ok(
      actual.includes(marker + ' begins here.') && actual.includes('End of ' + marker + '.'),
    );
    cfg.bodies[id] = {
      marker,
      words: markdown.split(/\s+/g).filter((t) => t !== '##').length,
      bytes: Buffer.byteLength(markdown),
    };
    persist();
  };
  const set = async (name, id, data) => {
    fs.writeFileSync('spec.json', JSON.stringify(data));
    return cli(name, 'set', id, '--file', 'spec.json');
  };
  const pad = (n) => String(n).padStart(2, '0');
  for (const wi of [1, 2]) {
    const ws = (wi === 1 ? first : second).id;
    const pref = wi === 1 ? 'Atlas' : 'Orion';
    const names = [
      'Landing',
      'Brief',
      'Journal',
      'Archive',
      'Roadmap',
      'Meeting notes',
      'Research',
      'Design',
      'Customers',
      'Reference',
      'Budget',
      'Changelog',
    ];
    const ids = { ws, pref };
    for (const name of names) ids[name] = await create(ws, pref + ' ' + name);
    cfg[pref] = ids;
    persist();
    console.log(pref, 'roots ready');
    await content(ids.Landing, pref + ' overview', 4);
    await content(ids.Brief, pref + ' planning', 16);
    await content(ids.Journal, pref + ' journal', 48);
    console.log(pref, 'bodies ready');
    for (let j = 1; j <= 24; j++) {
      const sub = await create(ws, pref + ' Project ' + pad(j), ids.Archive);
      if (j === 1) {
        ids.project = sub;
        for (let k = 1; k <= 16; k++) {
          const leaf = await create(ws, pref + ' Study ' + pad(k), sub);
          if (k === 1) {
            ids.leaf = leaf;
            await content(leaf, pref + ' research', 16);
          }
        }
      }
    }
    console.log(pref, 'branch ready');
    const phases = ['Planned', 'Active', 'Review', 'Done'];
    const tbl = 'v-table',
      bd = 'v-board';
    const fields = [
      { key: 'status', label: 'Status', type: 'select', options: phases, required: false },
      { key: 'points', label: 'Points', type: 'number', options: [], required: false },
    ];
    const views = [
      { id: tbl, kind: 'sheet', name: 'Work sheet', columns: ['status', 'points'] },
      { id: bd, kind: 'board', name: 'Stage board', groupBy: 'status', columns: [] },
      { id: 'v-list', kind: 'list', name: 'Task list', columns: [] },
    ];
    if (!cfg[pref + 'Schema']) {
      await set('schema', ids.Roadmap, { properties: fields, inherit: true });
      await set('views', ids.Roadmap, { views, default: tbl });
      cfg[pref + 'Schema'] = true;
      persist();
    }
    for (let j = 1; j <= 64; j++)
      await create(ws, pref + ' Task ' + pad(j), ids.Roadmap, {
        status: phases[(j - 1) % 4],
        points: (j % 8) + 1,
      });
    const saved = await cli('views', 'get', ids.Roadmap);
    assert.equal(saved.default, tbl);
    assert.deepEqual(
      saved.views.map((v) => [v.kind, v.name, v.renderable]),
      views.map((v) => [v.kind, v.name, true]),
    );
    const rows = await cli('item', 'ls', '--workspace', ws, '--parent', ids.Roadmap);
    assert.equal(rows.count, 64);
    for (const r of rows.items) {
      const idx = Number(r.title.slice(-2));
      const check = await cli('item', 'get', r.id);
      assert.equal(check.properties.status, phases[(idx - 1) % 4]);
      assert.equal(check.properties.points, (idx % 8) + 1);
    }
    console.log(pref, 'saved views verified', rows.count, 'rows');
    const count = async (parent) =>
      (await cli('item', 'ls', '--workspace', ws, ...(parent ? ['--parent', parent] : []))).count;
    assert.equal(await count(ids.Archive), 24);
    assert.equal(await count(ids.project), 16);
    ids.roots = await count();
    assert.equal(ids.roots, 12);
    persist();
    console.log(pref, ids.roots, 'total roots');
  }
  console.log(
    'Validated',
    Object.keys(cfg.items).length,
    'fixture items',
    Object.values(cfg.bodies).map((b) => b.words),
  );
}
