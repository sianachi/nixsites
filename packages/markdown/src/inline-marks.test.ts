import { describe, expect, it } from 'vitest';

import { markdownToDocument } from './from-markdown.js';
import { documentToMarkdown } from './to-markdown.js';

interface Node {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  marks?: { type: string }[];
  content?: Node[];
}

function parse(markdown: string): Node {
  const result = markdownToDocument(markdown);
  if (!result.ok) throw new Error(result.reason);
  return result.doc as Node;
}

function runs(node: Node): { text: string; marks: string[] }[] {
  const out: { text: string; marks: string[] }[] = [];
  const walk = (current: Node): void => {
    if (current.type === 'text') {
      out.push({ text: current.text ?? '', marks: (current.marks ?? []).map((m) => m.type) });
    }
    current.content?.forEach(walk);
  };
  walk(node);
  return out;
}

const markedWith = (markdown: string, mark: string): string[] =>
  runs(parse(markdown))
    .filter((run) => run.marks.includes(mark))
    .map((run) => run.text);

describe('inline marks from Markdown', () => {
  it('reads <u>, <sup>, <sub> pairs', () => {
    expect(markedWith('a <u>under</u> b', 'underline')).toEqual(['under']);
    expect(markedWith('x<sup>2</sup>', 'superscript')).toEqual(['2']);
    expect(markedWith('H<sub>2</sub>O', 'subscript')).toEqual(['2']);
  });

  it('reads ==highlight== and the caret and tilde spellings', () => {
    expect(markedWith('a ==marked== b', 'highlight')).toEqual(['marked']);
    expect(markedWith('E=mc^2^', 'superscript')).toEqual(['2']);
    expect(markedWith('H~2~O', 'subscript')).toEqual(['2']);
  });

  it('leaves ordinary prose alone', () => {
    for (const source of ['2^3 and 4^5', 'about ~5 or ~6 apples', 'a==b and c==d', 'x == y == z']) {
      expect(
        runs(parse(source)).every((run) => run.marks.length === 0),
        source,
      ).toBe(true);
    }
  });

  it('keeps ~~strike~~ a strike, with and without a script beside it', () => {
    expect(markedWith('~~gone~~', 'strike')).toEqual(['gone']);
    expect(markedWith('~~gone~~ H~2~O', 'strike')).toEqual(['gone']);
    expect(markedWith('~~gone~~ H~2~O', 'subscript')).toEqual(['2']);
  });

  it('keeps other marks nested inside', () => {
    const found = runs(parse('<sup>**bold**</sup>'));
    expect(found[0]?.marks.sort()).toEqual(['bold', 'superscript']);
  });

  it('reads headings one to six', () => {
    const levels = parse('# a\n\n## b\n\n### c\n\n#### d\n\n##### e\n\n###### f').content?.map(
      (node) => node.attrs?.level,
    );
    expect(levels).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('never turns other HTML into anything but plain text', () => {
    const hostile = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<u onclick="alert(1)">x</u>',
      '<sup style="x">y</sup>',
      '<a href="javascript:alert(1)">z</a>',
      '<u>unclosed',
      '</u>stray',
      '<iframe src="x"></iframe>',
    ];
    for (const source of hostile) {
      const doc = parse(source);
      expect(
        doc.content?.every((node) => node.type === 'paragraph'),
        source,
      ).toBe(true);
      expect(
        runs(doc).every((run) => run.marks.length === 0),
        source,
      ).toBe(true);
      expect(
        runs(doc)
          .map((run) => run.text)
          .join(''),
      ).toContain(source.slice(0, 4));
    }
  });
});

describe('inline marks to Markdown', () => {
  const write = (marks: string[], text = 'x'): string =>
    documentToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text, marks: marks.map((type) => ({ type })) }],
        },
      ],
    }).markdown;

  it('spells each mark and loses nothing', () => {
    expect(write(['underline'])).toBe('<u>x</u>');
    expect(write(['superscript'])).toBe('<sup>x</sup>');
    expect(write(['subscript'])).toBe('<sub>x</sub>');
    expect(write(['highlight'])).toBe('==x==');
    expect(write(['highlight'], ' x ')).toBe(' ==x== ');
  });

  it('round-trips every mark, and literal ^ ~ == stay text', () => {
    for (const mark of ['underline', 'superscript', 'subscript', 'highlight', 'strike']) {
      const back = runs(parse(write([mark], 'word')));
      expect(back).toEqual([{ text: 'word', marks: [mark] }]);
    }
    for (const literal of ['a^b^c', 'a~b~c', 'a==b==c']) {
      expect(runs(parse(write([], literal)))).toEqual([{ text: literal, marks: [] }]);
    }
  });

  it('writes headings up to six', () => {
    const md = documentToMarkdown({
      type: 'doc',
      content: [{ type: 'heading', attrs: { level: 6 }, content: [{ type: 'text', text: 'Six' }] }],
    }).markdown;
    expect(md).toBe('###### Six');
  });
});

describe('footnotes', () => {
  it('turns references into raised numbers and ends with a Notes list', () => {
    const doc = parse(
      'First[^a] and second[^b] and first again[^a].\n\n[^b]: Second note.\n[^a]: First note,\n    continued.',
    );
    expect(runs(doc).filter((run) => run.marks.includes('superscript'))).toEqual([
      { text: '1', marks: ['superscript'] },
      { text: '2', marks: ['superscript'] },
      { text: '1', marks: ['superscript'] },
    ]);
    const tail = doc.content?.slice(-2);
    expect(tail?.[0]).toMatchObject({ type: 'heading', attrs: { level: 2 } });
    expect(tail?.[1]?.type).toBe('orderedList');
    const items = tail?.[1]?.content?.map((item) =>
      runs(item)
        .map((run) => run.text)
        .join(''),
    );
    expect(items).toEqual(['First note, continued.', 'Second note.']);
  });

  it('leaves a reference without a definition as text', () => {
    expect(runs(parse('Lonely[^9].'))).toEqual([{ text: 'Lonely[^9].', marks: [] }]);
  });

  it('ignores definitions inside code fences', () => {
    const doc = parse('```\n[^1]: not a note\n```\n\nSee[^1].');
    expect(doc.content?.at(-1)?.type).toBe('paragraph');
  });
});
