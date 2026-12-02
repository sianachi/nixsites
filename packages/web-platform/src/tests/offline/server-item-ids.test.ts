import { describe, expect, it } from 'vitest';

import { withServerItemIds } from '../../offline/server-item-ids';
import { selectedItemParam } from '../../panes/pane-params';

const TEMP = 'bb70dc51-0dfc-4238-b885-43231604b0a8';
const REAL = '01a23877-adbe-7528-93af-0d11f39f1d7c';
const OTHER = '01a23877-0000-7000-8000-000000000002';
const resolve = (itemId: string): Promise<string> =>
  Promise.resolve(itemId === TEMP ? REAL : itemId);

describe('withServerItemIds', () => {
  it('moves a pane from its temporary id to the server id and keeps the rest of the address', async () => {
    const params = new URLSearchParams({
      [selectedItemParam(0)]: OTHER,
      [selectedItemParam(1)]: TEMP,
      view: 'board',
    });
    const next = await withServerItemIds(params, resolve);
    expect(next?.get(selectedItemParam(0))).toBe(OTHER);
    expect(next?.get(selectedItemParam(1))).toBe(REAL);
    expect(next?.get('view')).toBe('board');
    expect(params.get(selectedItemParam(1))).toBe(TEMP);
  });

  it('answers null when every pane already names a server id, or none is open', async () => {
    expect(
      await withServerItemIds(new URLSearchParams({ [selectedItemParam(0)]: OTHER }), resolve),
    ).toBeNull();
    expect(await withServerItemIds(new URLSearchParams(), resolve)).toBeNull();
  });
});
