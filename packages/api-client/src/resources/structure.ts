/**
 * The structure resource: the only place the schema and properties URLs appear.
 *
 * Two axes an item declares over its subtree — the property *schema* (`GET/PUT /items/{id}/schema`)
 * and the property *values* on the item itself (`PATCH /items/{id}/properties`). A property write
 * changes what a board groups by or a calendar places, so it invalidates the item and its cached
 * views; a schema write additionally invalidates the item's schema key.
 */

import { z } from 'zod';
import type { components } from '../generated/api.js';
import {
  defineCommand,
  defineQuery,
  type CommandEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import {
  effectiveSchemaSchema,
  itemSchema,
  type EffectiveSchema,
  type Item,
  type PropertyDefinition,
} from '../schemas/index.js';

const itemKey = (itemId: string): readonly string[] => ['items', itemId];
const schemaKey = (itemId: string): readonly string[] => ['items', itemId, 'schema'];

/** The property schema resolved at an item: what it declares, whether it inherits, and the merge. */
export const effectiveSchema = (itemId: string): QueryEndpoint<EffectiveSchema> =>
  defineQuery<EffectiveSchema>({
    operation: 'schema.get',
    path: `/api/v1/items/${itemId}/schema`,
    schema: effectiveSchemaSchema,
    cacheKey: schemaKey(itemId),
  });

export interface SetSchemaInput {
  /** The properties this item declares for its subtree, replacing the whole declared set. */
  readonly properties: readonly PropertyDefinition[];
  /** Whether the declared set merges the ancestors' schema in, or stands alone. */
  readonly inherit: boolean;
}

/** Replaces the item's declared schema and returns the effective schema after the change. */
export const setItemSchema = (
  itemId: string,
  input: SetSchemaInput,
): CommandEndpoint<EffectiveSchema> =>
  defineCommand<EffectiveSchema>({
    operation: 'schema.set',
    method: 'PUT',
    path: `/api/v1/items/${itemId}/schema`,
    schema: effectiveSchemaSchema,
    body: { properties: input.properties, inherit: input.inherit },
    invalidates: [schemaKey(itemId), itemKey(itemId)],
  });

export type PropertyWriteReview = components['schemas']['PropertyWriteReview'];

/**
 * Merges property values onto an item, returning the item as it now stands.
 *
 * The bag is a *merge*, matching the endpoint: a key set to `null` clears that property, a key left
 * out is untouched. This is what a board or calendar drag performs when it changes an item's group
 * or date, so it invalidates the item and any cached view of its container.
 */
export const setItemProperties = (
  itemId: string,
  properties: Readonly<Record<string, unknown>>,
  strict?: boolean,
  companionReview?: PropertyWriteReview,
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'properties.set',
    method: 'PATCH',
    path: `/api/v1/items/${itemId}/properties`,
    schema: itemSchema,
    body: {
      properties,
      ...(strict === undefined ? {} : { strict }),
      ...(companionReview ? { companionReview } : {}),
    },
    invalidates: [itemKey(itemId)],
  });

export interface FieldMigration {
  readonly key: string;
  readonly from: string;
  readonly to: string | null;
}

export interface StructurePlan {
  readonly fills?: Readonly<Record<string, unknown>>;
  readonly baseSchema: components['schemas']['SetSchemaRequest'];
  readonly schema: components['schemas']['SetSchemaRequest'];
  readonly views: components['schemas']['SetViewsRequest'];
  readonly choices: readonly FieldMigration[];
}

const structureImpact = z.object({
  version: z.string(),
  items: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      parentId: z.string().nullable(),
      depth: z.number().int().nonnegative(),
      before: z.record(z.string(), z.unknown()),
      after: z.record(z.string(), z.unknown()),
      issues: z.array(z.string()),
    }),
  ),
  truncated: z.boolean(),
  issues: z.array(z.string()),
  undoToken: z.string().nullable(),
});

export type StructureImpact = z.infer<typeof structureImpact>;

/** Previews carry a draft, so they bypass the query cache without invalidating live items. */
export function changeStructure(
  itemId: string,
  input:
    | (StructurePlan & { apply: false })
    | (StructurePlan & { apply: true; expectedPreview: string })
    | { undoToken: string },
): CommandEndpoint<StructureImpact> {
  return defineCommand({
    operation: 'structure.change',
    method: 'POST',
    path: `/api/v1/items/${itemId}/structure-changes`,
    schema: structureImpact,
    body: input,
    invalidates: 'apply' in input && !input.apply ? [] : [['items']],
  });
}
