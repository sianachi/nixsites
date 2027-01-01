import { describe, expect, it } from 'vitest';
import { boundedResultText } from './bounded-result.js';

describe('boundedResultText', () => {
  it('leaves a result that fits alone', () => {
    expect(boundedResultText({ items: [1, 2] })).toBe('{"items":[1,2]}');
  });

  it('drops whole records from the end and says how many', () => {
    const items = Array.from({ length: 100 }, (_, index) => ({ id: index, note: 'x'.repeat(400) }));
    const text = boundedResultText({ items, nextSkip: 100 });
    expect(text.length).toBeLessThanOrEqual(16000);
    const cut = JSON.parse(text) as {
      items: typeof items;
      truncated: boolean;
      omitted: { records: number };
      hint: string;
    };
    expect(cut.truncated).toBe(true);
    expect(cut.items.length).toBeGreaterThan(20);
    expect(cut.items).toEqual(items.slice(0, cut.items.length));
    expect(cut.omitted.records).toBe(100 - cut.items.length);
    expect(cut.hint).toContain('nextSkip');
  });

  it('cuts records nested under another field', () => {
    const rows = Array.from({ length: 50 }, (_, index) => ({ id: index, note: '"'.repeat(400) }));
    const text = boundedResultText({ page: { rows }, total: 50 });
    expect(text.length).toBeLessThanOrEqual(16000);
    const cut = JSON.parse(text) as { page: { rows: unknown[] }; total: number; omitted: unknown };
    expect(cut.total).toBe(50);
    expect(cut.omitted).toEqual({ records: 50 - cut.page.rows.length });
  });

  it('shortens one long text inside its string, keeping the other fields', () => {
    const text = boundedResultText({ href: '/w/1', markdown: '"\n'.repeat(12000) });
    expect(text.length).toBeLessThanOrEqual(16000);
    const cut = JSON.parse(text) as {
      href: string;
      markdown: string;
      omitted: { characters: number };
    };
    expect(cut.href).toBe('/w/1');
    expect(cut.markdown.length + cut.omitted.characters).toBe(24000);
  });

  it('uses the space left after dropping records to keep part of the next largest field', () => {
    const description = 'y'.repeat(9000);
    const summary = 'z'.repeat(8000);
    const text = boundedResultText({ items: ['x'.repeat(10000)], description, summary });
    const cut = JSON.parse(text) as {
      description: string;
      omitted: { records: number; characters: number };
    };
    expect(text.length).toBeLessThanOrEqual(16000);
    expect(cut).toMatchObject({ items: [], summary, truncated: true, omitted: { records: 1 } });
    expect(cut.description.length).toBeGreaterThan(0);
    expect(cut.omitted.characters).toBeGreaterThan(0);
    expect(cut.description).toBe(description.slice(0, -cut.omitted.characters));
  });

  it('wraps a bare list', () => {
    const cut = JSON.parse(boundedResultText(Array.from({ length: 9000 }, () => 'ab'))) as {
      records: string[];
      omitted: { records: number };
    };
    expect(cut.records.length + cut.omitted.records).toBe(9000);
  });

  it('says so when nothing can be cut', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 4000 }, (_, index) => [`k${String(index)}`, 1]),
    );
    const text = boundedResultText(wide);
    expect(text.length).toBeLessThanOrEqual(16000);
    expect(JSON.parse(text)).toMatchObject({ truncated: true });
  });
});
