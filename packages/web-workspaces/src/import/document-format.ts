/** Which import format a file name selects, and the media type the upload declares. */

export type DocumentFormat =
  | 'nix'
  | 'docx'
  | 'pdf'
  | 'txt'
  | 'html'
  | 'rtf'
  | 'odt'
  | 'epub'
  | 'csv'
  | 'tsv'
  | 'json'
  | 'ipynb'
  | 'opml';

const DOCUMENT_FORMATS: Readonly<Record<string, DocumentFormat>> = {
  nix: 'nix',
  docx: 'docx',
  pdf: 'pdf',
  txt: 'txt',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  rtf: 'rtf',
  odt: 'odt',
  epub: 'epub',
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  ipynb: 'ipynb',
  opml: 'opml',
};

// Text markup and logs that read fine as plain text.
const PLAIN_TEXT_EXTENSIONS = new Set([
  'org',
  'rst',
  'tex',
  'adoc',
  'asciidoc',
  'wiki',
  'textile',
  'log',
  'yaml',
  'yml',
  'toml',
  'ini',
  'xml',
  'srt',
  'vtt',
]);

const LEGACY_DOCUMENT_MESSAGE =
  'Legacy binary documents (.doc, .pages, .wps) cannot be imported; save the file as DOCX, ODT or RTF first.';

export function documentFormat(name: string): DocumentFormat | null {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (!name.includes('.')) return null;
  if (['doc', 'pages', 'wps'].includes(extension)) throw new Error(LEGACY_DOCUMENT_MESSAGE);
  return DOCUMENT_FORMATS[extension] ?? (PLAIN_TEXT_EXTENSIONS.has(extension) ? 'txt' : null);
}

const DOCUMENT_MEDIA_TYPES: Readonly<Record<DocumentFormat, string>> = {
  nix: 'application/vnd.nix.archive',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  txt: 'text/plain',
  html: 'text/html',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  epub: 'application/epub+zip',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  ipynb: 'application/x-ipynb+json',
  opml: 'text/x-opml',
};

export function documentMediaType(format: DocumentFormat, browserType: string): string {
  return format === 'nix' ? browserType || DOCUMENT_MEDIA_TYPES.nix : DOCUMENT_MEDIA_TYPES[format];
}

// Code and data files: imported as a fenced code block, since plain text would run them together
// and read `<` as markup.
const FENCED_LANGUAGES: Readonly<Record<string, string>> = {
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  log: 'text',
  srt: 'text',
  vtt: 'text',
  tex: 'latex',
};
const FENCED_LIMIT = 8 * 1024 * 1024;

/** The file as Markdown holding one fenced code block, or null for any other file (or one that is not UTF-8 text). */
export async function fencedCodeFile(file: File): Promise<File | null> {
  const language = FENCED_LANGUAGES[file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()];
  if (!file.name.includes('.') || language === undefined || file.size > FENCED_LIMIT) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.includes(0)) return null;
  const text = new TextDecoder()
    .decode(bytes)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return new File([`${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}\n`], file.name, {
    type: 'text/markdown',
  });
}

const SUPPORTED_TYPES =
  'Markdown (.md), PDF, DOCX, ODT, RTF, HTML, EPUB, CSV, TSV, JSON, Jupyter notebooks (.ipynb), OPML, Nix archives (.nix), and plain text (.txt, .org, .rst, .tex, .adoc, .yaml, .toml, .ini, .xml, .log, .srt, .vtt and similar)';

/** Why a single chosen file that is neither Markdown, an image nor a known document type cannot be imported. */
export function unsupportedTypeMessage(name: string): string {
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot).toLowerCase();
  return `${extension === '' ? 'This file type' : extension} is not a supported type. Supported: ${SUPPORTED_TYPES}.`;
}
