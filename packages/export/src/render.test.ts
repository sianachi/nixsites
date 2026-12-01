import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { FIXTURE_DOCUMENT, nixSchema } from '@nix/editor-schema';
import { describe, expect, it } from 'vitest';

import { createLossReport } from './loss.js';
import { documentFromRender, parseRenderDocument } from './render-from.js';
import { RENDER_VERSION, renderDocument, type RenderDocument } from './render.js';

/**
 * Shared with the Go worker's exporter and importer tests. `UPDATE_FIXTURES=1 vitest run` rewrites
 * it from the editor-schema fixture document, so the file is TypeScript-authored.
 */
const FIXTURE = new URL('../../../fixtures/nix-render-v1.json', import.meta.url);

function render(body: unknown): RenderDocument {
  const report = createLossReport();
  const tree = renderDocument(body, { itemId: 'item', report });
  if (tree === null) throw new Error('fixture body did not render');
  return tree;
}

describe('nix-render', () => {
  it('matches the shared fixture, which the Go worker reads', () => {
    const tree = render(FIXTURE_DOCUMENT);
    const expected = { prosemirror: FIXTURE_DOCUMENT, render: tree };
    if (process.env.UPDATE_FIXTURES === '1' || !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, `${JSON.stringify(expected, null, 2)}\n`);
    }
    const stored = JSON.parse(readFileSync(FIXTURE, 'utf8')) as typeof expected;
    expect(stored).toEqual(expected);
    expect(tree.version).toBe(RENDER_VERSION);
  });

  it('carries table cell alignment through the render tree and back, and ignores unknown values', () => {
    const cell = (type: string, text: string, align: string | null) => ({
      type,
      attrs: { colspan: 1, rowspan: 1, colwidth: null, align },
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    const body = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                cell('tableHeader', 'A', null),
                cell('tableHeader', 'B', 'center'),
                cell('tableHeader', 'C', 'right'),
              ],
            },
            {
              type: 'tableRow',
              content: [
                cell('tableCell', '1', null),
                cell('tableCell', '2', 'center'),
                cell('tableCell', '3', 'right'),
              ],
            },
          ],
        },
      ],
    };
    const tree = render(body);
    const table = tree.blocks[0];
    if (table?.kind !== 'table') throw new Error('expected a table');
    expect(table.rows.map((row) => row.aligns)).toEqual([
      [null, 'center', 'right'],
      [null, 'center', 'right'],
    ]);
    expect(render(documentFromRender(tree)).blocks).toEqual(tree.blocks);
    const odd = parseRenderDocument({
      format: 'nix-render',
      version: 1,
      blocks: [
        { kind: 'table', rows: [{ header: false, cells: [[{ text: 'x' }]], aligns: ['justify'] }] },
      ],
    });
    if (odd === null) throw new Error('expected the tree to parse');
    expect(JSON.stringify(documentFromRender(odd))).not.toContain('justify');
    const plain = render({
      type: 'doc',
      content: [
        { type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'x', null)] }] },
      ],
    });
    expect(JSON.stringify(plain)).not.toContain('aligns');
  });

  it('keeps a run with code, or with both superscript and subscript, inside what the schema accepts', () => {
    const tree = parseRenderDocument({
      format: 'nix-render',
      version: 1,
      blocks: [
        {
          kind: 'paragraph',
          runs: [
            { text: 'a', styles: ['code', 'highlight', 'bold'], href: 'https://example.com' },
            { text: 'b', styles: ['subscript', 'superscript'] },
          ],
        },
      ],
    });
    if (tree === null) throw new Error('expected the tree to parse');
    const doc = documentFromRender(tree);
    expect(() => {
      nixSchema.nodeFromJSON(doc).check();
    }).not.toThrow();
    const marks = JSON.stringify(doc);
    expect(marks).not.toContain('highlight');
    expect(marks).not.toContain('subscript');
  });

  it('draws every block kind the fixture document holds', () => {
    const kinds = new Set<string>();
    const walk = (blocks: RenderDocument['blocks']) => {
      for (const block of blocks) {
        kinds.add(block.kind);
        if ('blocks' in block) walk(block.blocks);
        if (block.kind === 'list')
          block.items.forEach((item) => {
            walk(item.blocks);
          });
      }
    };
    walk(render(FIXTURE_DOCUMENT).blocks);
    expect([...kinds].sort()).toEqual(
      [
        'callout',
        'code',
        'details',
        'heading',
        'image',
        'list',
        'pageBreak',
        'paragraph',
        'quote',
        'rule',
        'table',
      ].sort(),
    );
  });

  it('round-trips through the import mapper into a document the schema accepts', () => {
    const tree = render(FIXTURE_DOCUMENT);
    const doc = documentFromRender(tree);
    expect(() => {
      nixSchema.nodeFromJSON(doc).check();
    }).not.toThrow();
    const again = render(doc);
    expect(again.blocks).toEqual(tree.blocks);
  });

  it('keeps a nix-file image placeholder and link runs through the import mapper', () => {
    const tree = parseRenderDocument({
      format: 'nix-render',
      version: 1,
      blocks: [
        { kind: 'image', src: 'nix-file:asset-0001', alt: 'Floor plan' },
        {
          kind: 'paragraph',
          runs: [{ text: 'Plan', styles: ['bold'], href: 'https://example.test' }],
        },
        {
          kind: 'list',
          items: [{ checked: true, blocks: [{ kind: 'paragraph', runs: [{ text: 'done' }] }] }],
        },
      ],
    });
    if (tree === null) throw new Error('tree did not parse');
    const doc = documentFromRender(tree) as {
      content: Record<string, unknown>[];
    };
    expect(doc.content[0]).toMatchObject({ type: 'image', attrs: { src: 'nix-file:asset-0001' } });
    expect(doc.content[1]).toMatchObject({
      content: [
        {
          type: 'text',
          text: 'Plan',
          marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.test' } }],
        },
      ],
    });
    expect(doc.content[2]).toMatchObject({
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: true } }],
    });
  });

  it('carries heading levels 1-6 and script styles both ways, clamping and ignoring the rest', () => {
    const tree = parseRenderDocument({
      format: 'nix-render',
      version: 1,
      blocks: [
        { kind: 'heading', level: 5, runs: [{ text: 'Five' }] },
        { kind: 'heading', level: 9, runs: [{ text: 'Nine' }] },
        { kind: 'heading', level: 0, runs: [{ text: 'Zero' }] },
        {
          kind: 'paragraph',
          runs: [
            { text: 'x', styles: ['superscript', 'sparkle'] },
            { text: 'y', styles: ['subscript'] },
          ],
        },
      ],
    });
    if (tree === null) throw new Error('tree did not parse');
    const doc = documentFromRender(tree) as { content: { attrs?: { level: number } }[] };
    expect(doc.content.slice(0, 3).map((node) => node.attrs?.level)).toEqual([5, 6, 1]);
    expect(() => {
      nixSchema.nodeFromJSON(doc).check();
    }).not.toThrow();

    const again = render(doc);
    expect(again.blocks[0]).toMatchObject({ kind: 'heading', level: 5 });
    expect(again.blocks[3]).toMatchObject({
      runs: [
        { text: 'x', styles: ['superscript'] },
        { text: 'y', styles: ['subscript'] },
      ],
    });
  });

  it('refuses another version or format', () => {
    expect(parseRenderDocument({ format: 'nix-render', version: 2, blocks: [] })).toBeNull();
    expect(parseRenderDocument({ format: 'markdown', version: 1, blocks: [] })).toBeNull();
  });
});
