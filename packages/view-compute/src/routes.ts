import { computeQuery } from './query';
import type { ViewRoute } from './types';

const ID = '([0-9a-fA-F-]{36})';

/** The computed reads the engine answers, matched on the path (query string excluded). */
export const routes: readonly ViewRoute[] = [
  { method: 'GET', pattern: new RegExp(`^/api/v1/items/${ID}/query$`), compute: computeQuery },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/v1/workspaces/${ID}/query(/aggregate)?$`),
    compute: computeQuery,
  },
];
