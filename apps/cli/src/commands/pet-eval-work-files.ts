import { files as fileResources } from '@nix/api-client';
import type { Session } from '../session.ts';

/** Fixture files for the work suite, built from plain text so no binary lives in the repo:
 * a one-page PDF, a DOCX, an XLSX (each a stored ZIP), CSV and text. Small and exact: the file
 * indexer and the readers only need the text to be where a real file keeps it. */

const encoder = new TextEncoder();

// ---- PDF -------------------------------------------------------------------------------------

const pdfText = (line: string) =>
  line.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');

/** A one-page PDF with the lines in Helvetica 12. Non-Latin-1 characters are replaced. */
export function makePdf(lines: readonly string[]): Uint8Array {
  const body = lines
    .map(
      (line, index) =>
        `BT /F1 12 Tf 50 ${String(780 - index * 18)} Td (${pdfText(line.replaceAll(/[^\x20-\x7e]/g, '?'))}) Tj ET`,
    )
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${String(body.length)} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(out.length);
    out += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return encoder.encode(out);
}

// ---- ZIP (stored) ----------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** shortcut: entries are stored, not deflated, and names are ASCII; fixture files are a few KB.
 * Upgrade to deflate only if a fixture file grows large. */
export function makeZip(entries: Readonly<Record<string, string>>): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const size = central.reduce((total, part) => total + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Object.keys(entries).length, true);
  end.setUint16(10, Object.keys(entries).length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const xml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export function makeDocx(paragraphs: readonly string[]): Uint8Array {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`)
    .join('');
  return makeZip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  });
}

const column = (index: number) => String.fromCharCode(65 + index);

export function makeXlsx(rows: readonly (readonly (string | number)[])[]): Uint8Array {
  const sheet = rows
    .map(
      (row, r) =>
        `<row r="${String(r + 1)}">${row
          .map((cell, c) =>
            typeof cell === 'number'
              ? `<c r="${column(c)}${String(r + 1)}"><v>${String(cell)}</v></c>`
              : `<c r="${column(c)}${String(r + 1)}" t="inlineStr"><is><t>${xml(cell)}</t></is></c>`,
          )
          .join('')}</row>`,
    )
    .join('');
  return makeZip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`,
  });
}

// ---- upload ----------------------------------------------------------------------------------

/** One fixture file as the fixture JSON lists it: exactly one content key. */
export interface FixtureFile {
  readonly id: string;
  readonly parent: string;
  readonly name: string;
  readonly pdf?: readonly string[];
  readonly docx?: readonly string[];
  readonly xlsx?: readonly (readonly (string | number)[])[];
  readonly csv?: string;
  readonly text?: string;
  /** Not buildable without an image library: the work suite reports the scenarios that need it
   * as blocked (capability H-image) instead of seeding a blank picture. */
  readonly png?: readonly string[];
}

const MEDIA: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  text: 'text/plain',
};

/** The bytes and media type of a fixture file, or undefined for one this harness cannot build. */
export function fileContent(
  file: FixtureFile,
): { bytes: Uint8Array; mediaType: string } | undefined {
  if (file.pdf) return { bytes: makePdf(file.pdf), mediaType: MEDIA.pdf ?? '' };
  if (file.docx) return { bytes: makeDocx(file.docx), mediaType: MEDIA.docx ?? '' };
  if (file.xlsx) return { bytes: makeXlsx(file.xlsx), mediaType: MEDIA.xlsx ?? '' };
  if (file.csv !== undefined)
    return { bytes: encoder.encode(file.csv), mediaType: MEDIA.csv ?? '' };
  if (file.text !== undefined)
    return { bytes: encoder.encode(file.text), mediaType: MEDIA.text ?? '' };
  return undefined;
}

/** Uploads one file under `parentId` and returns its item id. */
export async function uploadFixtureFile(
  session: Session,
  workspaceId: string,
  parentId: string,
  file: FixtureFile,
): Promise<string | undefined> {
  const content = fileContent(file);
  if (!content) return undefined;
  const upload = await session.client.execute(
    fileResources.beginUpload({
      workspaceId,
      parentId,
      fileName: file.name,
      mediaType: content.mediaType,
      byteLength: content.bytes.length,
      idempotencyKey: `eval-work:${crypto.randomUUID()}`,
    }),
  );
  const published = await fileResources.uploadAndCompleteFile(
    session.client,
    upload,
    new Blob([content.bytes], { type: content.mediaType }),
  );
  return published.itemId;
}
