import { constants, realpathSync, statSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import type { ObjectReader } from './store.ts';

function byteRange(size: number, range: string) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

/** The only mounted directory is the publication volume's objects subdirectory. */
export function createLocalReader(directory: string): ObjectReader {
  if (!isAbsolute(directory) || !statSync(directory).isDirectory()) {
    throw new Error('A read-only publication directory is required.');
  }
  const root = realpathSync(directory);
  return {
    async open(key, method, range) {
      if (
        !key.startsWith('sites/') ||
        !key.split('/').every((part) => /^[a-zA-Z0-9_][a-zA-Z0-9_.~-]{0,254}$/u.test(part))
      ) {
        return null;
      }
      const path = join(root, key);
      try {
        if ((await realpath(path)) !== path) return null;
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        let streaming = false;
        try {
          const stat = await file.stat();
          if (!stat.isFile()) return null;
          const slice = range === undefined ? undefined : byteRange(stat.size, range);
          if (slice === null) {
            return {
              status: 416,
              length: 0,
              contentRange: 'bytes */' + String(stat.size),
              body: null,
            };
          }
          const body =
            method === 'HEAD'
              ? null
              : (Readable.toWeb(file.createReadStream(slice), {
                  strategy: { highWaterMark: 1 },
                }) as ReadableStream<Uint8Array>);
          streaming = body !== null;
          return {
            status: slice ? 206 : 200,
            contentRange: slice
              ? `bytes ${String(slice.start)}-${String(slice.end)}/${String(stat.size)}`
              : null,
            length: slice ? slice.end - slice.start + 1 : stat.size,
            etag: `"${String(stat.ino)}-${String(stat.size)}-${String(stat.mtimeMs)}"`,
            body,
          };
        } finally {
          if (!streaming) await file.close();
        }
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(String(error.code))
        )
          return null;
        throw error;
      }
    },
  };
}
