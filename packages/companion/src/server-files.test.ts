import { NixApiError } from '@nix/api-client';
import { describe, expect, it } from 'vitest';
import { createServerFiles, NeedsApp } from './server-files.js';
import { WorkspaceToolRefusal } from './tool-args.js';

const signal = new AbortController().signal;
const refuse = (status: number) =>
  new NixApiError({ kind: 'http', code: 'x', status, message: 'x' } as never);
/** `text` answers the first query (the text read); `file` the second (the file lookup). */
const clientFor = (text: unknown, file: Record<string, unknown> = {}) => {
  let calls = 0;
  return {
    query: () => {
      const answer = calls++ === 0 ? text : { current: file };
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  } as unknown as Parameters<typeof createServerFiles>[0];
};

describe('server file reader', () => {
  it('returns the text Core read for a PDF, CSV or DOCX', async () => {
    const read = await createServerFiles(
      clientFor({
        fileName: 'q.pdf',
        mediaType: 'application/pdf',
        text: 'Total 40',
        truncated: false,
      }),
    ).read('x', signal);
    expect(read).toEqual({
      fileName: 'q.pdf',
      mediaType: 'application/pdf',
      text: 'Total 40',
      truncated: false,
    });
  });

  it('hands a picture to the app, or refuses it where it is told to', async () => {
    const png = { fileName: 'a.png', mediaType: 'image/png', byteLength: 10 };
    await expect(
      createServerFiles(clientFor(refuse(415), png)).read('x', signal),
    ).rejects.toBeInstanceOf(NeedsApp);
    await expect(
      createServerFiles(clientFor(refuse(415), png), () => new WorkspaceToolRefusal('no')).read(
        'x',
        signal,
      ),
    ).rejects.toBeInstanceOf(WorkspaceToolRefusal);
  });

  it('refuses a file Core calls too large and passes other Core errors on', async () => {
    await expect(createServerFiles(clientFor(refuse(413))).read('x', signal)).rejects.toThrow(
      'too large',
    );
    const gone = refuse(404);
    await expect(createServerFiles(clientFor(gone)).read('x', signal)).rejects.toBe(gone);
  });

  it('refuses an over-size XLSX without downloading it', async () => {
    const big = {
      fileName: 'a.xlsx',
      mediaType: 'application/octet-stream',
      byteLength: 6 * 1024 * 1024,
    };
    await expect(createServerFiles(clientFor(refuse(415), big)).read('x', signal)).rejects.toThrow(
      'too large',
    );
  });
});
