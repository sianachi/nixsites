import type { NixClient, QueryEndpoint } from '@nix/api-client';

// Preferences use the authenticated client's cache. After expiry or a broadcast
// invalidation wait for the new revision before allowing another compare-and-set.
export function readAccountSetting<T>(
  client: NixClient,
  resource: QueryEndpoint<T>,
  signal: AbortSignal,
  reuse: boolean,
): Promise<T> {
  const cached = reuse && resource.cacheKey ? client.cache.peek<T>(resource.cacheKey) : undefined;
  const forceRefresh =
    cached === undefined ||
    cached.stale ||
    Date.now() - cached.storedAt >= (resource.staleAfterMs ?? 30_000);
  return client.query(resource, { signal, forceRefresh });
}
