import { describe, expect, it } from 'vitest';

import type { StructureProperty } from '@nix/structure-spec';
import { checkCustomProgram } from './custom-program.js';

const effective: StructureProperty[] = [
  { key: 'status', label: 'Status', type: 'select', options: ['New'], required: false },
];
const FILE = '11111111-1111-4111-8111-111111111111';
const check = (program: string) => checkCustomProgram(program, effective, 'program');
const starter = `root = Stack([heading, table])
heading = Text("Items", "title")
rows = Query("list_items", {parentId: $container}, {items: []})
table = Table(["Title", "Status"], @Each(rows.items, "item", [item.title, item.properties.status]), "Items")`;

describe('checkCustomProgram', () => {
  it('accepts a program that parses and reads fields the item has', () => {
    expect(check(starter)).toEqual([]);
  });

  it('accepts a chart with a missing observation between reported days', () => {
    expect(
      check(
        'root = Chart("line", "Balance", ["Mon","Tue","Wed","Thu"], [{label:"Net",values:[-7,null,0,9]}])',
      ),
    ).toEqual([]);
  });

  it('names the statement of a component the library does not have', () => {
    const [problem] = check('root = Stack([x])\nx = Gauge(3)');
    expect(problem?.message).toContain('Gauge');
    expect(problem?.message).toContain('(line 2)');
  });

  it('refuses an unfinished program and a missing root', () => {
    expect(check('root = Stack([Text("a"')[0]?.message).toContain('cut off');
    expect(check('x = Text("a")')[0]?.message).toContain('no root');
  });

  it('refuses a property key the item lacks, with its line, and keeps a label or row field', () => {
    const missing = check(starter.replace('properties.status', 'properties.owner'));
    expect(missing).toHaveLength(1);
    expect(missing[0]?.message).toContain("'owner' is not a field of this item");
    expect(missing[0]?.message).toContain('(line 4)');
    const filtered = (property: string) =>
      check(
        starter.replace(
          '{parentId: $container}',
          `{parentId: $container, query: {filters: [{property: "${property}", operator: "equals", value: "a"}]}}`,
        ),
      );
    expect(filtered('owner')[0]?.message).toContain("'owner'");
    expect(filtered('Status')).toEqual([]);
    expect(filtered('title')).toEqual([]);
  });

  it('refuses no key when the program reads anything but its own children', () => {
    const other = starter.replace('parentId: $container', 'parentId: "other"');
    expect(check(other.replace('properties.status', 'properties.owner'))).toEqual([]);
  });

  it('refuses a URL for Image and Video and an unsafe Link, and accepts ids and https', () => {
    const one = (call: string) => check(`root = Stack([${call}])`);
    expect(one('Image("https://x.test/a.png", "A")')[0]?.message).toContain('not a URL');
    expect(one('Video("https://x.test/a.mp4", "A")')[0]?.message).toContain('not a URL');
    expect(one(`Image("${FILE}", "A")`)).toEqual([]);
    expect(one('Link("Go", "javascript:alert(1)")')[0]?.message).toContain('https');
    expect(one('Link("Go", "http://x.test")')).toHaveLength(1);
    expect(one('Link("Go", "https://x.test")')).toEqual([]);
    expect(one(`Link("Go", "${FILE}")`)).toEqual([]);
  });
});
