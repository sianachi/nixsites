/**
 * The items resource: the only place item URLs appear.
 *
 * Every method returns a descriptor rather than performing a request, so the client decides how it
 * is executed — deduplicated, cached, cancelled — and a caller writes `client.query(items.byId(id))`
 * without ever seeing a path. That is what keeps URL construction out of components.
 *
 * Paths are written against the committed contract at `backend/openapi/nix-api.json`.
 */

import {
  defineCommand,
  definePagedQuery,
  defineQuery,
  type CommandEndpoint,
  type PagedQueryEndpoint,
  type QueryEndpoint,
} from '../endpoints.js';
import { itemSchema, noContentSchema, type Item } from '../schemas/index.js';
import type {
  CreateItemRequestContract,
  CreateStructuredItemRequestContract,
  MoveItemRequestContract,
  StructuredItemContract,
  UpdateItemRequestContract,
} from '../contracts.js';
import type { components } from '../generated/api.js';
import { groupChatDetailsSchema, type GroupChatDetails } from '../schemas/group-chat.js';
import { z } from 'zod';

/** Cache key prefix for everything under one workspace's tree. */
const workspaceTreeKey = (workspaceId: string): readonly string[] => [
  'workspaces',
  workspaceId,
  'items',
];

/** Cache key for one item. */
const itemKey = (itemId: string): readonly string[] => ['items', itemId];

export interface ListItemsOptions {
  /** The folder to list, or omitted for the workspace roots. */
  readonly parentId?: string | undefined;
  /** Whether soft-deleted items are included. Off by default, as the contract defaults it. */
  readonly includeDeleted?: boolean | undefined;
  /** Items per page; the server decides what it actually returns. */
  readonly pageSize?: number | undefined;
}

/** The children of a folder, or the workspace roots, in sibling order. */
export const listItems = (
  workspaceId: string,
  options: ListItemsOptions = {},
): PagedQueryEndpoint<Item> =>
  definePagedQuery<Item>({
    operation: 'items.list',
    path: `/api/v1/workspaces/${workspaceId}/items`,
    itemSchema,
    query: {
      parentId: options.parentId,
      includeDeleted: options.includeDeleted,
    },
    pageSize: options.pageSize,
  });

/** Directly deleted, recoverable items in one workspace, newest first. */
export const listTrash = (workspaceId: string, pageSize?: number): PagedQueryEndpoint<Item> =>
  definePagedQuery<Item>({
    operation: 'items.trash',
    path: `/api/v1/workspaces/${workspaceId}/items/trash`,
    itemSchema,
    pageSize,
  });

/** One item. */
export const itemById = (itemId: string): QueryEndpoint<Item> =>
  defineQuery<Item>({
    operation: 'items.get',
    path: `/api/v1/items/${itemId}`,
    schema: itemSchema,
    cacheKey: itemKey(itemId),
  });

export interface CreateItemInput {
  readonly type: string;
  readonly title: string;
  readonly parentId?: string | null | undefined;
  /** Stable UUID reused with the identical input until an offline creation is confirmed. */
  readonly idempotencyKey?: string | undefined;

  /**
   * Property values to store with the item, checked against the schema in force where it lands.
   *
   * **Sent with the create rather than patched afterwards**, which is what makes a seeded item one
   * write instead of two - and at the scale the stress rows name, two writes per item is twice as
   * far past the write rate limit for the same corpus. Omitted means an item with only its title,
   * which is what every create did before this field existed.
   */
  readonly properties?: Readonly<Record<string, unknown>> | undefined;
  /** Refuse undeclared keys and enforce required fields; left out, Core keeps its lenient default. */
  readonly strict?: boolean | undefined;
}

/** Creates an item under a parent, or at the workspace root when the parent is null. */
export const createItem = (workspaceId: string, input: CreateItemInput): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.create',
    method: 'POST',
    path: `/api/v1/workspaces/${workspaceId}/items`,
    schema: itemSchema,
    body: {
      type: input.type,
      title: input.title,
      parentId: input.parentId ?? null,
      properties: input.properties ?? null,
      ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      ...(input.strict === undefined ? {} : { strict: input.strict }),
    } satisfies CreateItemRequestContract,
    invalidates: [workspaceTreeKey(workspaceId)],
  });

/** What a link leads to; set only while the viewer may read the target. */
const linkTargetSchema = z.object({
  itemId: z.uuid(),
  workspaceId: z.uuid(),
  type: z.string(),
  title: z.string().nullable(),
});

/** A link's own title and whether it works for this viewer. An unavailable link names nothing else. */
export const linkResolutionSchema = z.object({
  itemId: z.uuid(),
  title: z.string(),
  state: z.enum(['available', 'unavailable']),
  target: linkTargetSchema.nullable(),
});

export type LinkResolution = z.infer<typeof linkResolutionSchema>;

/** Where a link item leads, decided per viewer by Core. */
export const linkOf = (itemId: string): QueryEndpoint<LinkResolution> =>
  defineQuery<LinkResolution>({
    operation: 'items.link',
    path: `/api/v1/items/${itemId}/link`,
    schema: linkResolutionSchema,
    cacheKey: [...itemKey(itemId), 'link'],
  });

/** Creates a link item to one item the caller can read, in this workspace or another. */
export const createLink = (
  workspaceId: string,
  input: {
    readonly targetItemId: string;
    readonly parentId?: string | null | undefined;
    readonly title?: string | undefined;
  },
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.createLink',
    method: 'POST',
    path: `/api/v1/workspaces/${workspaceId}/links`,
    schema: itemSchema,
    body: {
      targetItemId: input.targetItemId,
      parentId: input.parentId ?? null,
      title: input.title ?? null,
    } satisfies components['schemas']['CreateLinkRequest'],
    invalidates: [workspaceTreeKey(workspaceId)],
  });

/** Creates a group with workspace members, the caller's own pets or both. */
export const createGroupChat = (
  workspaceId: string,
  input: {
    readonly petIds: readonly string[];
    readonly personIds?: readonly string[] | undefined;
    readonly parentId?: string | null | undefined;
    readonly title?: string | undefined;
  },
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.createGroupChat',
    method: 'POST',
    path: `/api/v1/workspaces/${workspaceId}/group-chats`,
    schema: itemSchema,
    body: {
      parentId: input.parentId ?? null,
      title: input.title ?? null,
      petIds: [...input.petIds],
      ...(input.personIds === undefined ? {} : { personIds: [...input.personIds] }),
    } satisfies components['schemas']['CreateGroupChatRequest'],
    invalidates: [workspaceTreeKey(workspaceId)],
  });

export const groupChatDetails = (itemId: string): QueryEndpoint<GroupChatDetails> =>
  defineQuery({
    operation: 'items.groupChatDetails',
    path: `/api/v1/items/${itemId}/group-chat`,
    schema: groupChatDetailsSchema,
    cacheKey: [...itemKey(itemId), 'group-chat'],
  });

export type MembershipChange =
  | { readonly action: 'leave' | 'close' }
  | { readonly action: 'transfer' | 'transfer-and-leave'; readonly successorId: string };

export const changeGroupMembership = (
  workspaceId: string,
  itemId: string,
  expectedRevision: number,
  change: MembershipChange,
): CommandEndpoint<undefined> =>
  defineCommand<undefined>({
    operation: 'items.changeGroupMembership',
    method: 'PATCH',
    path: `/api/v1/items/${itemId}/group-chat`,
    schema: noContentSchema,
    body: {
      expectedRevision,
      ...change,
    } satisfies components['schemas']['ChangeGroupMembershipRequest'],
    invalidates: [
      itemKey(itemId),
      workspaceTreeKey(workspaceId),
      ['conversations', 'chats', workspaceId],
      ['me', 'notifications'],
      ['me', 'message-inbox'],
    ],
  });

/** Renames a group chat or changes its participants; a field left out stays as it is. */
export const updateGroupChat = (
  workspaceId: string,
  itemId: string,
  input: {
    readonly title?: string | undefined;
    readonly expectedRevision?: number | undefined;
    readonly petIds?: readonly string[] | undefined;
    readonly personIds?: readonly string[] | undefined;
  },
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.updateGroupChat',
    method: 'PUT',
    path: `/api/v1/items/${itemId}/group-chat`,
    schema: itemSchema,
    body: {
      title: input.title ?? null,
      petIds: input.petIds === undefined ? null : [...input.petIds],
      ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
      ...(input.personIds === undefined ? {} : { personIds: [...input.personIds] }),
    } satisfies components['schemas']['UpdateGroupChatRequest'],
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

/**
 * The write callers only consume the created item and the public form URL. Core's accompanying
 * schema and view summary remain authoritative on their dedicated reads, so deliberately omit
 * them here instead of maintaining a second full configuration parser.
 */
type StructuredItemWriteResultContract = Pick<StructuredItemContract, 'item'> & {
  publicForm: null | Pick<Exclude<StructuredItemContract['publicForm'], null>, 'url'>;
};

export const structuredItemSchema = z.object({
  item: itemSchema,
  publicForm: z.object({ url: z.string().nullable() }).nullable(),
}) satisfies z.ZodType<StructuredItemWriteResultContract>;

export type StructuredItem = z.infer<typeof structuredItemSchema>;

/** Atomically creates an item with its schema, views and optional published form. */
export const createStructuredItem = (
  workspaceId: string,
  body: CreateStructuredItemRequestContract,
): CommandEndpoint<StructuredItem> =>
  defineCommand<StructuredItem>({
    operation: 'items.createStructured',
    method: 'POST',
    path: `/api/v1/workspaces/${workspaceId}/structured-items`,
    schema: structuredItemSchema,
    body,
    invalidates: [workspaceTreeKey(workspaceId)],
  });

/** Renames an item. Moving and deleting are separate operations, as the contract has them. */
export const renameItem = (
  workspaceId: string,
  itemId: string,
  title: string,
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.rename',
    method: 'PATCH',
    path: `/api/v1/items/${itemId}`,
    schema: itemSchema,
    body: { title } satisfies UpdateItemRequestContract,
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

export interface MoveItemInput {
  /** The new parent, or null for the workspace root. */
  readonly parentId: string | null;
  /** The sibling to place it after, or null to place it first. */
  readonly afterId?: string | null | undefined;
  /** Destination workspace; omitted keeps the item in its current workspace. */
  readonly workspaceId?: string | undefined;
}

/**
 * Moves an item to a new parent.
 *
 * Fails with `items.move_would_create_cycle` when the destination is the item itself or one of its
 * descendants — which is what dragging a folder onto its own child does, so it is an ordinary
 * outcome a view should render rather than an error to report.
 */
export const moveItem = (
  workspaceId: string,
  itemId: string,
  input: MoveItemInput,
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.move',
    method: 'POST',
    path: `/api/v1/items/${itemId}/move`,
    schema: itemSchema,
    body: {
      parentId: input.parentId,
      afterId: input.afterId ?? null,
      ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
    } satisfies MoveItemRequestContract,
    invalidates:
      input.workspaceId === undefined
        ? [itemKey(itemId), workspaceTreeKey(workspaceId)]
        : [
            ['items'],
            ['search'],
            ['bookmarks'],
            workspaceTreeKey(workspaceId),
            workspaceTreeKey(input.workspaceId),
          ],
  });

const itemMoveWorkspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
}) satisfies z.ZodType<components['schemas']['ItemMoveWorkspace']>;

export type ItemMoveWorkspace = z.infer<typeof itemMoveWorkspaceSchema>;

/** Only active destinations Core confirms the caller can write are offered. */
export const listItemMoveWorkspaces = (itemId: string): PagedQueryEndpoint<ItemMoveWorkspace> =>
  definePagedQuery({
    operation: 'items.move.workspaces',
    path: `/api/v1/items/${itemId}/move-workspaces`,
    itemSchema: itemMoveWorkspaceSchema,
    pageSize: 100,
  });

export interface ItemProtectionInput {
  /** Whether the item is protected from deletion; omitted leaves it as it is. */
  readonly noDelete?: boolean;
  /** Whether the item refuses new children; omitted leaves it as it is. */
  readonly noChildren?: boolean;
  /** Whether several people may edit the item at once; omitted leaves it as it is. */
  readonly collaboration?: boolean;
}

/**
 * Sets an item's protections. Fails with `items.protection_managed` when the deletion protection
 * belongs to a linked calendar.
 */
export const setItemProtection = (
  workspaceId: string,
  itemId: string,
  input: ItemProtectionInput,
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.setProtection',
    method: 'PUT',
    path: `/api/v1/items/${itemId}/protection`,
    schema: itemSchema,
    body: {
      noDelete: input.noDelete ?? null,
      noChildren: input.noChildren ?? null,
      collaboration: input.collaboration ?? null,
    } satisfies components['schemas']['SetItemProtectionRequest'],
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

export interface ItemSettingsInput {
  /** Whether people may comment on the item; omitted leaves it as it is. */
  readonly comments?: boolean;
  /** Whether the editor offers suggesting; omitted leaves it as it is. */
  readonly suggesting?: boolean;
  /** Whether a file's versions carry review states; omitted leaves it as it is. */
  readonly reviewStates?: boolean;
  /** Whether a note's body uses the full pane width; omitted leaves it as it is. */
  readonly fullWidth?: boolean;
  /** Whether the explorer tree leaves the item's children out, for everyone; omitted leaves it as it is. */
  readonly hideChildren?: boolean;
}

/** Switches an item's optional features on or off. Anyone who may edit the item may call it. */
export const setItemSettings = (
  workspaceId: string,
  itemId: string,
  input: ItemSettingsInput,
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.setSettings',
    method: 'PUT',
    path: `/api/v1/items/${itemId}/settings`,
    schema: itemSchema,
    body: {
      comments: input.comments ?? null,
      suggesting: input.suggesting ?? null,
      reviewStates: input.reviewStates ?? null,
      fullWidth: input.fullWidth ?? null,
      hideChildren: input.hideChildren ?? null,
    } satisfies components['schemas']['SetItemSettingsRequest'],
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

/** Changes whether pets may use this item. Only a workspace owner in the browser may call it. */
export const setItemPetProtection = (
  itemId: string,
  workspaceId: string,
  withholdFromPets: boolean,
): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.setPetProtection',
    method: 'PUT',
    path: `/api/v1/items/${itemId}/pet-protection`,
    schema: itemSchema,
    body: { withholdFromPets },
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

/** Returns the current aggregate mark for an owner without exposing any item details. */
export const getWorkspacePetProtection = (
  workspaceId: string,
): QueryEndpoint<{ hasProtectedItems: boolean }> =>
  defineQuery({
    operation: 'items.getWorkspacePetProtection',
    path: `/api/v1/workspaces/${workspaceId}/pet-protection`,
    schema: z.object({ hasProtectedItems: z.boolean() }),
    retain: false,
  });

/** Soft-deletes an item. The subtree stays intact and restoring is the same flag flipped back. */
export const deleteItem = (workspaceId: string, itemId: string): CommandEndpoint<undefined> =>
  defineCommand<undefined>({
    operation: 'items.delete',
    method: 'DELETE',
    path: `/api/v1/items/${itemId}`,
    schema: noContentSchema,
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

/** Restores a soft-deleted item. */
export const restoreItem = (workspaceId: string, itemId: string): CommandEndpoint<Item> =>
  defineCommand<Item>({
    operation: 'items.restore',
    method: 'POST',
    path: `/api/v1/items/${itemId}/restore`,
    schema: itemSchema,
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });

export const purgeItem = (workspaceId: string, itemId: string): CommandEndpoint<undefined> =>
  defineCommand<undefined>({
    operation: 'items.purge',
    method: 'DELETE',
    path: `/api/v1/items/${itemId}/purge`,
    schema: noContentSchema,
    invalidates: [itemKey(itemId), workspaceTreeKey(workspaceId)],
  });
