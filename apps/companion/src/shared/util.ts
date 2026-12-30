export {
  UUID,
  byteLen,
  isRecord,
  goJson,
  parseObject,
  isJsonObject,
  jsonDepth,
} from '@nix/companion/tool-json';

export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** truncateUTF8 caps s at limit bytes, cutting back to a rune boundary. */
export function truncateUtf8(s: string, limit: number): string {
  const bytes = Buffer.from(s, 'utf8');
  if (bytes.length <= limit) return s;
  let cut = limit;
  while (cut > 0 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut--;
  return bytes.subarray(0, cut).toString('utf8');
}

/** signal.aborted read through a call, so a check after an await is not narrowed away. */
export const aborted = (signal: AbortSignal): boolean => signal.aborted;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
