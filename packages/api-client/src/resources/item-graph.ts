/**
 * The item graph resource: the only place the subtree-graph URL appears.
 *
 * Like the workspace graph there is no limit option: the ceilings belong to the server and come
 * back in the payload. A caller chooses how deep to draw and whether to include neighbours.
 */

import { defineQuery, type QueryEndpoint } from '../endpoints.js';
import { itemGraphSchema, type ItemGraph } from '../schemas/index.js';

/** What to draw around the item. */
export interface ItemGraphOptions {
  /** Levels below the item, 1 to 10. Omitted draws the whole subtree. */
  readonly depth?: number | undefined;
  /** Also draw items one reference outside the subtree, in the same workspace. */
  readonly neighbours?: boolean | undefined;
}

/**
 * One item's subtree and the reference edges between its items, with the same filters as the
 * workspace graph: what the caller may not read, or what sits under a lock they have not opened,
 * is absent from the nodes and from every link.
 *
 * An item the caller may not read answers `items.not_found`; one inside a closed lock answers
 * `items.locked`, as reading it does.
 */
export const itemGraph = (
  itemId: string,
  options: ItemGraphOptions = {},
): QueryEndpoint<ItemGraph> =>
  defineQuery<ItemGraph>({
    operation: 'itemGraph.get',
    path: `/api/v1/items/${itemId}/graph`,
    query: { depth: options.depth, neighbours: options.neighbours },
    schema: itemGraphSchema,
    cacheKey: [
      'items',
      itemId,
      'graph',
      String(options.depth ?? 'all'),
      String(options.neighbours === true),
    ],
  });
