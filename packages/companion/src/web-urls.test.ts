import { describe, expect, it } from 'vitest';
import { knownWebUrls, webGateContext, webUrlKey } from './web-urls.js';

describe('knownWebUrls', () => {
  it('takes a scheme-less address from the person and matches spellings', () => {
    const known = knownWebUrls(['see fixture.nix.test/ebikes, then email a@b.com'], []);
    expect(known.has(webUrlKey('https://FIXTURE.nix.test/ebikes/#top'))).toBe(true);
    expect(known.has('https://b.com')).toBe(false);
  });

  it('takes whole-string addresses in workspace property values only', () => {
    const read = JSON.stringify({
      items: [{ title: 'https://title.test/x', properties: { source: 'https://jobs.test/1' } }],
    });
    const known = knownWebUrls([], [], [read]);
    expect(known.has('https://jobs.test/1')).toBe(true);
    expect(known.has('https://title.test/x')).toBe(false);
  });
});

describe('webGateContext', () => {
  const tool = (operation: string, result: string) => ({
    arguments: JSON.stringify({ operation }),
    status: 'completed',
    result,
  });
  const readOnly = (raw: string) =>
    (JSON.parse(raw) as { operation: string }).operation !== 'write';

  it('keeps thread links limited to the person and completed web results', () => {
    const ctx = webGateContext(
      [
        tool('list_items', '{"properties":{"url":"https://thread.test/a"}}'),
        tool('web_search', '{"url":"https://result.test/b"}'),
        { ...tool('web_read', '{"url":"https://failed.test/c"}'), status: 'failed' },
      ],
      ['read https://asked.test/d'],
      readOnly,
      { trustWorkspaceLinks: false },
    );
    expect(ctx.webKnownUrls).toEqual(new Set(['https://asked.test/d', 'https://result.test/b']));
  });

  it('counts an address held in a property value read before the first write, not after', () => {
    const list = JSON.stringify({
      items: [{ properties: { source_url: 'https://fixture.nix.test/a' } }],
    });
    const late = JSON.stringify({ items: [{ properties: { source_url: 'https://late.test/b' } }] });
    const ctx = webGateContext(
      [tool('list_items', list), tool('write', ''), tool('list_items', late)],
      [],
      readOnly,
    );
    expect(ctx.webKnownUrls.has('https://fixture.nix.test/a')).toBe(true);
    expect(ctx.webKnownUrls.has('https://late.test/b')).toBe(false);
    expect(ctx.webReadsWithoutCard).toBe(0);
  });
});
