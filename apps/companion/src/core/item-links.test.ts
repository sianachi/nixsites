import { describe, expect, it } from 'vitest';
import { fixItemLinks, seenIds } from './item-links.ts';

const WS = '01a22fab-da3b-7907-a6a9-cfb7f66f4beb';
const ITEM = '01a22fb2-92a9-7000-8000-aaaaaaaaaaaa';
const seen = seenIds(`{"id":"${ITEM}"}`);

describe('fixItemLinks', () => {
  it('sets the turn workspace on a link with a wrong prefix', () => {
    const t = `[Plan](/w/01a22fb3-da3b-7907-a6a9-cfb7f66f4beb?item=${ITEM})`;
    expect(fixItemLinks(t, WS, seen)).toBe(`[Plan](/w/${WS}?item=${ITEM})`);
  });
  it('maps a miscopied item id to the seen id with the same tail', () => {
    const t = `[Plan](/w/${WS}?item=01a22fb9-92a9-7000-8000-aaaaaaaaaaaa)`;
    expect(fixItemLinks(t, WS, seen)).toBe(`[Plan](/w/${WS}?item=${ITEM})`);
  });
  it('drops an unknown link and keeps its text', () => {
    const t = `See [Plan](/w/${WS}?item=01a22fb2-92a9-7000-8000-bbbbbbbbbbbb).`;
    expect(fixItemLinks(t, WS, seen)).toBe('See Plan.');
  });
});
