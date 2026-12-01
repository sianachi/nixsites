/**
 * Turns an XLSX workbook into CSV text, one block per sheet, for the pet. It reads the zip and the
 * few XML parts it needs itself (the browser's DecompressionStream inflates), so no spreadsheet
 * library ships for this. Formulas are read as their cached values; dates stay as the serial
 * numbers the file stores.
 *
 * shortcut: no Zip64, no encrypted workbooks, no number formats, only the first 5 sheets and 2,000
 * rows each; upgrade to a real reader if owners need dates, huge books or other spreadsheet types.
 */
export const MAX_SHEETS = 5;
export const MAX_ROWS = 2000;
/** The most inflated bytes read from any one part: a zip bomb stops here. */
const MAX_PART_BYTES = 20 * 1024 * 1024;
const MAX_COLUMNS = 200;

interface ZipEntry {
  method: number;
  compressed: number;
  offset: number;
}

/** The entries of a zip from its central directory. */
function readZip(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('bad zip directory');
    const nameLength = view.getUint16(at + 28, true);
    entries.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
      method: view.getUint16(at + 10, true),
      compressed: view.getUint32(at + 20, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

async function readPart(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start =
    entry.offset +
    30 +
    view.getUint16(entry.offset + 26, true) +
    view.getUint16(entry.offset + 28, true);
  const raw = bytes.subarray(start, start + entry.compressed);
  if (entry.method === 0) return new TextDecoder().decode(raw);
  if (entry.method !== 8) throw new Error('unsupported zip method');
  const reader = new Blob([raw as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PART_BYTES) {
      await reader.cancel();
      throw new Error('part too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let pos = 0;
  for (const chunk of chunks) {
    all.set(chunk, pos);
    pos += chunk.length;
  }
  return new TextDecoder().decode(all);
}

function xml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml');
}

function all(parent: Document | Element, name: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS('*', name));
}

/** Column letters ("AB") to a zero-based index. */
function columnIndex(reference: string): number {
  let index = 0;
  for (const letter of reference.replace(/[^A-Z]/gi, '').toUpperCase())
    index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

/** The text of a string item or inline string, leaving out phonetic hints. */
function stringText(item: Element): string {
  return all(item, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent)
    .join('');
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function sheetCsv(sheet: Document, strings: readonly string[]): string {
  const lines: string[] = [];
  const rows = all(sheet, 'row');
  for (const row of rows.slice(0, MAX_ROWS)) {
    const cells: string[] = [];
    for (const cell of all(row, 'c')) {
      const column = columnIndex(cell.getAttribute('r') ?? '');
      if (column < 0 || column >= MAX_COLUMNS) continue;
      const type = cell.getAttribute('t');
      const v = all(cell, 'v')[0]?.textContent ?? '';
      const value =
        type === 's'
          ? (strings[Number(v)] ?? '')
          : type === 'inlineStr'
            ? stringText(cell)
            : type === 'b'
              ? v === '1'
                ? 'TRUE'
                : 'FALSE'
              : v;
      while (cells.length <= column) cells.push('');
      cells[column] = csvCell(value);
    }
    lines.push(cells.join(','));
  }
  if (rows.length > MAX_ROWS)
    lines.push(`(cut at ${String(MAX_ROWS)} rows of ${String(rows.length)})`);
  return lines.join('\n');
}

/** One `## name` block of CSV per sheet; throws when the file is not a readable workbook. */
export async function xlsxToCsv(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const entries = readZip(bytes);
  const part = async (name: string): Promise<string | undefined> => {
    const entry = entries.get(name);
    return entry === undefined ? undefined : readPart(bytes, entry);
  };
  const workbook = xml((await part('xl/workbook.xml')) ?? '');
  const targets = new Map(
    all(xml((await part('xl/_rels/workbook.xml.rels')) ?? ''), 'Relationship').map((rel) => [
      rel.getAttribute('Id') ?? '',
      rel.getAttribute('Target') ?? '',
    ]),
  );
  const sharedText = await part('xl/sharedStrings.xml');
  const strings = sharedText === undefined ? [] : all(xml(sharedText), 'si').map(stringText);
  const sheets = all(workbook, 'sheet');
  if (sheets.length === 0) throw new Error('no sheets');

  const blocks: string[] = [];
  for (const sheet of sheets.slice(0, MAX_SHEETS)) {
    const target = targets.get(
      sheet.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id',
      ) ?? '',
    );
    const path = target?.startsWith('/') ? target.slice(1) : `xl/${target ?? ''}`;
    const text = await part(path);
    if (text === undefined) continue;
    blocks.push(`## ${sheet.getAttribute('name') ?? 'Sheet'}\n${sheetCsv(xml(text), strings)}`);
  }
  if (sheets.length > MAX_SHEETS)
    blocks.push(`(${String(sheets.length - MAX_SHEETS)} more sheets not shown)`);
  return blocks.join('\n\n');
}
