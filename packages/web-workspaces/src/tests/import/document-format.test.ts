import { describe, expect, it } from 'vitest';

import {
  documentFormat,
  documentMediaType,
  fencedCodeFile,
  unsupportedTypeMessage,
} from '../../import/document-format';

describe('documentFormat', () => {
  it.each([
    ['a.html', 'html'],
    ['A.HTM', 'html'],
    ['a.xhtml', 'html'],
    ['a.rtf', 'rtf'],
    ['a.odt', 'odt'],
    ['a.epub', 'epub'],
    ['a.csv', 'csv'],
    ['a.tsv', 'tsv'],
    ['a.json', 'json'],
    ['a.ipynb', 'ipynb'],
    ['a.opml', 'opml'],
    ['a.docx', 'docx'],
    ['a.org', 'txt'],
    ['a.tex', 'txt'],
    ['a.yaml', 'txt'],
    ['a.srt', 'txt'],
    ['notes.md', null],
    ['README', null],
  ])('%s is %s', (name, format) => {
    expect(documentFormat(name)).toBe(format);
  });

  it.each(['a.doc', 'a.pages', 'a.WPS'])('refuses %s with a hint', (name) => {
    expect(() => documentFormat(name)).toThrow(/save the file as DOCX, ODT or RTF/);
  });

  it('declares a media type per format', () => {
    expect(documentMediaType('epub', '')).toBe('application/epub+zip');
    expect(documentMediaType('nix', '')).toBe('application/vnd.nix.archive');
  });
});

describe('unsupported types and code files', () => {
  it('names the type and lists the supported ones', () => {
    const message = unsupportedTypeMessage('book.fb2');
    expect(message).toContain('.fb2 is not a supported type');
    expect(message).toContain('EPUB');
    expect(message).toContain('.yaml');
  });

  it('wraps code and data files in one fenced block, longer than any fence inside', async () => {
    const wrapped = await fencedCodeFile(new File(['<a>\n```\n</a>\n'], 'x.xml'));
    expect(wrapped).not.toBeNull();
    expect(await wrapped?.text()).toBe('````xml\n<a>\n```\n</a>\n````\n');
    expect(wrapped?.type).toBe('text/markdown');
  });

  it('leaves prose and binary files alone', async () => {
    expect(await fencedCodeFile(new File(['hello'], 'x.txt'))).toBeNull();
    expect(await fencedCodeFile(new File([new Uint8Array([60, 0, 62])], 'x.xml'))).toBeNull();
  });
});
