import { isMarkedAsUntransferable } from 'node:worker_threads';

/** Move whole file buffers once. Copies are still needed for slices and shared Node pools. */
export function fileBuffers(...groups: Iterable<{ readonly bytes: Uint8Array }>[]): ArrayBuffer[] {
  const owned = new Set<ArrayBuffer>();
  for (const files of groups) {
    for (const { bytes } of files) {
      const { buffer } = bytes;
      if (
        buffer instanceof ArrayBuffer &&
        buffer.byteLength === bytes.byteLength &&
        !isMarkedAsUntransferable(buffer)
      )
        owned.add(buffer);
    }
  }
  return [...owned];
}
