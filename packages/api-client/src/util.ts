const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the text has the shape of a UUID, in either letter case. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** Waits, and rejects with the signal's reason (or `cancelled`) when the signal aborts first. */
export function delay(
  milliseconds: number,
  signal: AbortSignal | undefined,
  cancelled: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(finish, milliseconds);
    signal?.addEventListener('abort', cancelWait, { once: true });

    function finish(): void {
      signal?.removeEventListener('abort', cancelWait);
      resolve();
    }

    function cancelWait(): void {
      globalThis.clearTimeout(timer);
      const reason = signal?.reason as unknown;
      reject(reason instanceof Error ? reason : new Error(cancelled));
    }
  });
}
