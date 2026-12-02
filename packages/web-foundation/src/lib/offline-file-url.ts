/** Mirror file capabilities can be shared by concurrent requesters. They expire together,
 * except that a media element holding one may keep seeking until it releases the source. */
interface IssuedUrl {
  users: number;
  expired: boolean;
  timer: ReturnType<typeof setTimeout>;
}

const issued = new Map<string, IssuedUrl>();

function revoke(url: string, entry: IssuedUrl): void {
  clearTimeout(entry.timer);
  issued.delete(url);
  URL.revokeObjectURL(url);
}

export function createOfflineFileUrl(blob: Blob, expiresAt: number): string {
  const url = URL.createObjectURL(blob);
  const entry: IssuedUrl = {
    users: 0,
    expired: false,
    timer: setTimeout(
      () => {
        entry.expired = true;
        if (entry.users === 0) revoke(url, entry);
      },
      Math.max(0, expiresAt - Date.now()),
    ),
  };
  issued.set(url, entry);
  return url;
}

export function retainOfflineFileUrl(url: string): (() => void) | undefined {
  const entry = issued.get(url);
  if (entry === undefined) return undefined;
  entry.users++;
  return () => {
    entry.users--;
    if (entry.users === 0 && entry.expired && issued.has(url)) revoke(url, entry);
  };
}

/** Closing the account invalidates even an unexpired or currently playing capability. */
export function clearOfflineFileUrls(): void {
  for (const [url, entry] of issued) revoke(url, entry);
}
