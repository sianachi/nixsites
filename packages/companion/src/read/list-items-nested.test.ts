import { describe, expect, it } from 'vitest';
import { fitNestedItems, type ListedRow } from './list-items.js';

const row = (id: string, children?: ListedRow[]): ListedRow => ({
  id,
  title: id,
  type: 'note',
  hasChildren: children !== undefined,
  properties: { note: 'x'.repeat(150) },
  ...(children ? { children } : {}),
});

describe('fitNestedItems', () => {
  it('keeps a small nested listing whole', () => {
    const out = fitNestedItems([row('a', [row('b')])], false);
    expect(out.propertiesOmitted).toBeUndefined();
    expect(out.items[0]?.children?.[0]?.properties).toBeDefined();
  });
  it('drops values, then the deepest level, to fit', () => {
    const leaves = Array.from({ length: 20 }, (_, i) => row(`leaf-${String(i)}`));
    const mids = Array.from({ length: 20 }, (_, i) => row(`mid-${String(i)}`, leaves));
    const out = fitNestedItems([row('top', mids)], false);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(15_000);
    expect(out.truncated).toBe(true);
    expect(out.propertiesOmitted).toBe(true);
    expect(out.items[0]?.children?.[0]?.children).toBeUndefined();
  });
});
