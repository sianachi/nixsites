import { files as fileResources, NixApiError, type NixClient } from '@nix/api-client';
import type { CompanionPorts } from './ports.js';
import { WorkspaceToolRefusal } from './tool-args.js';
import { xlsxToCsv } from './xlsx-text.js';

/** Thrown by the files port when only the app can read the file (a picture, a scan, another type). */
export class NeedsApp extends Error {}

const MAX_TEXT_CHARS = 14_000;
/** An XLSX larger than this is refused rather than downloaded. */
const MAX_XLSX_BYTES = 5 * 1024 * 1024;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Reads a file's text with the caller's own credential outside a browser: Core extracts text, CSV,
 * Markdown, PDF and DOCX (`GET .../file/text`, the download's permission, lock and withheld
 * checks), and an XLSX is downloaded and flattened here. Anything else goes to the app.
 * `needsApp` builds the error for that case (the server hands the call to the app; the CLI refuses).
 * shortcut: no picture or scanned-PDF decoding here, upgrade when unattended runs need them.
 */
export function createServerFiles(
  client: NixClient,
  needsApp: () => Error = () => new NeedsApp(),
): NonNullable<CompanionPorts['files']> {
  return {
    async read(itemId, signal) {
      try {
        const { fileName, mediaType, text, truncated } = await client.query(
          fileResources.fileText(itemId),
          { signal, forceRefresh: true },
        );
        return { fileName, mediaType, text, truncated };
      } catch (reason) {
        // An answer this reader cannot parse goes to the app.
        if (!(reason instanceof NixApiError) || reason.kind === 'response_validation')
          throw needsApp();
        if (reason.status === 413)
          throw new WorkspaceToolRefusal('This file is too large to read.');
        if (reason.status !== 415) throw reason;
      }
      // Not text Core reads: only an XLSX is still readable here.
      const found = await client
        .query(fileResources.fileByItem(itemId), { signal, forceRefresh: true })
        .catch((reason: unknown) => {
          throw reason instanceof NixApiError ? reason : needsApp();
        });
      const current = found.current as typeof found.current | undefined;
      if (!current) throw needsApp();
      const { fileName, mediaType, byteLength } = current;
      if (mediaType !== XLSX_TYPE && !/\.xlsx$/i.test(fileName)) throw needsApp();
      if (byteLength > MAX_XLSX_BYTES)
        throw new WorkspaceToolRefusal(`${fileName} is too large to read.`);
      const { blob } = await fileResources.fetchFileContent(
        client,
        itemId,
        undefined,
        false,
        signal,
      );
      let out: string;
      try {
        out = await xlsxToCsv(blob);
      } catch {
        throw new WorkspaceToolRefusal(
          `${fileName} could not be read as a spreadsheet (damaged, password-protected or too large).`,
        );
      }
      return {
        fileName,
        mediaType,
        text: out.slice(0, MAX_TEXT_CHARS),
        truncated: out.length > MAX_TEXT_CHARS,
      };
    },
  };
}
