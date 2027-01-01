import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { items, search, structure, workspaces } from '@nix/api-client';
import { requireAccessToken } from './commands/shared.ts';
import { appendNoteDocument, editNoteDocument, rawNote } from '@nix/companion/bodies';
import { viewTargetSchema } from '@nix/companion/tool-args';
import { zonedReminder } from '@nix/companion/reminder-time';
import { editBody, readBodyMarkdown, writeBodyMarkdown } from './body.ts';
import {
  confirmed,
  identifier,
  itemUrl,
  jsonObjectInput,
  mcpNames,
  toolResult,
} from './mcp-support.ts';
import { runSharedTool } from './mcp-shared.ts';
import type { McpToolDeps } from './mcp-support.ts';

export function registerItemTools(server: McpServer, deps: McpToolDeps): void {
  const { session, options } = deps;
  // Notes and items (requirement 9): the general read/write surface a remote client needs, through
  // the same Core and Collab paths the CLI's `item` and `note` commands use. Core authorizes each
  // call; a locked or invisible note is refused with Core's words, never read around.
  server.registerTool(
    'open_daily_note',
    {
      description:
        "Open the daily note for a date, creating it when there is none yet. Use the user's own date. " +
        'Returns its itemId for read_note and edit_note, and whether it was created.',
      inputSchema: { workspaceId: identifier, date: z.iso.date() },
    },
    ({ workspaceId, date }) =>
      toolResult(async () => {
        const current = await session();
        const note = await current.client.execute(workspaces.openDailyNote(workspaceId, date));
        return { ...note, url: itemUrl(current, workspaceId, note.itemId, options) };
      }),
  );

  server.registerTool(
    'list_items',
    {
      description:
        'List the children of an item, or the roots of a workspace when no parent is given, up to `limit` (default 200); `truncated` says when there were more. ' +
        'Each row has the id, title, type, parent, properties and last change; get_item has the rest.',
      inputSchema: {
        workspaceId: identifier,
        parentId: identifier.optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    ({ workspaceId, parentId, limit }) =>
      toolResult(async () => {
        const current = await session();
        const ceiling = limit ?? 200;
        const rows: unknown[] = [];
        let truncated = false;
        for await (const item of current.client.paginate(
          items.listItems(workspaceId, {
            ...(parentId === undefined ? {} : { parentId }),
            pageSize: Math.min(ceiling, 100),
          }),
        )) {
          if (rows.length >= ceiling) {
            truncated = true;
            break;
          }
          const { id, title, type, hasChildren, properties, updatedAt } = item;
          rows.push({
            id,
            title,
            type,
            parentId: item.parentId,
            hasChildren,
            properties,
            updatedAt,
          });
        }
        return { items: rows, count: rows.length, truncated };
      }),
  );
  server.registerTool(
    'get_item',
    {
      description: 'Read one item: title, type, parent, properties, protections and its link.',
      inputSchema: { itemId: identifier },
    },
    ({ itemId }) =>
      toolResult(async () => {
        const current = await session();
        const item = await current.client.query(items.itemById(itemId));
        return { ...item, url: itemUrl(current, item.workspaceId, itemId, options) };
      }),
  );
  server.registerTool(
    'create_item',
    {
      description:
        'Create an item (a note by default) under a parent, or at the workspace root. An empty title is kept as given. ' +
        'Pass `properties` to store field values with the create, and the persisted item comes back. Strict by default: ' +
        'undeclared keys and missing required fields are refused with per-field violations and nothing is written; ' +
        'pass strict:false to opt out. Pass idempotencyKey, a UUID you make up, so a retry returns the same item instead of a second one. ' +
        'To create-or-update by an external id or url, use upsert_record.',
      inputSchema: {
        workspaceId: identifier,
        title: z.string().max(500),
        type: z.string().min(1).max(40).optional(),
        parentId: identifier.optional(),
        properties: jsonObjectInput.optional(),
        idempotencyKey: identifier.optional(),
        strict: z.boolean().default(true),
      },
    },
    ({ workspaceId, title, type, parentId, properties, idempotencyKey, strict }) =>
      toolResult(async () => {
        const current = await session();
        const item = await current.client.execute(
          items.createItem(workspaceId, {
            type: type ?? 'note',
            title,
            parentId: parentId ?? null,
            strict,
            ...(properties === undefined ? {} : { properties }),
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          }),
        );
        return { ...item, url: itemUrl(current, item.workspaceId, item.id, options) };
      }),
  );
  server.registerTool(
    'search_items',
    {
      description:
        'Full-text search over the items you may read. Pass workspaceId to search one workspace and also get the ' +
        'passages that best answer the query, matched by meaning as well as words.',
      inputSchema: {
        workspaceId: identifier.optional(),
        query: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    ({ query, limit, workspaceId }) =>
      toolResult(async () => {
        const { client } = await session();
        if (workspaceId === undefined) return client.query(search.searchItems(query, limit));
        // A passage search that fails costs only its passages, never the item matches.
        const [found, { passages }] = await Promise.all([
          client.query(search.searchItems(query, limit, workspaceId)),
          client
            .query(search.workspacePassages(query, workspaceId, 8))
            .catch(() => ({ passages: [] })),
        ]);
        return { ...found, passages };
      }),
  );
  server.registerTool(
    'read_note',
    {
      description: 'Read a note body as Markdown, with the list of what Markdown could not carry.',
      inputSchema: { itemId: identifier },
    },
    ({ itemId }) =>
      toolResult(async () => {
        const current = await session();
        const token = await requireAccessToken(current);
        return readBodyMarkdown({ collabUrl: current.endpoints.collabUrl, itemId, token });
      }),
  );
  server.registerTool(
    'write_note',
    {
      description:
        'Replace a whole note body with Markdown (up to 200,000 characters). The Markdown must parse into a valid note. To change part of a note, use edit_note.',
      inputSchema: { itemId: identifier, markdown: z.string().max(200_000) },
    },
    ({ itemId, markdown }) =>
      toolResult(async () => {
        const current = await session();
        const token = await requireAccessToken(current);
        const { workspaceId } = await current.client.query(items.itemById(itemId));
        const written = await writeBodyMarkdown({
          collabUrl: current.endpoints.collabUrl,
          itemId,
          token,
          markdown,
        });
        return { ...written, url: itemUrl(current, workspaceId, itemId, options) };
      }),
  );
  server.registerTool(
    'edit_note',
    {
      description:
        'Change part of a note and leave the rest as it is. passage: replace text that occurs exactly once inside one ' +
        'paragraph, heading, list item or code block (copy it from read_note, without list markers). section: replace ' +
        'the blocks under one heading (start the Markdown with a heading to rename it). append: add Markdown at the end.',
      inputSchema: {
        itemId: identifier,
        edit: z.discriminatedUnion('kind', [
          z.object({
            kind: z.literal('passage'),
            find: z.string().min(1).max(240),
            replace: z.string().max(16_000),
          }),
          z.object({
            kind: z.literal('section'),
            heading: z.string().min(1).max(240),
            markdown: z.string().min(1).max(16_000),
          }),
          z.object({ kind: z.literal('append'), markdown: z.string().min(1).max(16_000) }),
        ]),
      },
    },
    ({ itemId, edit }) =>
      toolResult(async () => {
        const current = await session();
        const token = await requireAccessToken(current);
        const { workspaceId } = await current.client.query(items.itemById(itemId));
        try {
          const { seq, result } = await editBody({
            collabUrl: current.endpoints.collabUrl,
            itemId,
            token,
            change: (doc) => {
              if (edit.kind === 'append') return rawNote(appendNoteDocument(doc, edit.markdown));
              const plan = editNoteDocument(doc, edit);
              return {
                scope: plan.scope,
                before: plan.before,
                after: plan.after,
                // What the replaced blocks carried that Markdown cannot, now gone.
                losses: plan.losses,
                ...rawNote(plan.markdownChanges),
              };
            },
          });
          return { seq, ...result, url: itemUrl(current, workspaceId, itemId, options) };
        } catch (error) {
          // The shared edit code words its refusals for the pet; these are the names here.
          if (error instanceof Error) error.message = mcpNames(error.message);
          throw error;
        }
      }),
  );

  server.registerTool(
    'move_item',
    {
      description:
        'Move an item under a new parent (omit parentId for the workspace root), after a sibling if afterId is given. ' +
        'Pass destinationWorkspaceId to move it into another workspace.',
      inputSchema: {
        workspaceId: identifier,
        itemId: identifier,
        parentId: identifier.nullable().optional(),
        afterId: identifier.nullable().optional(),
        destinationWorkspaceId: identifier.optional(),
      },
    },
    ({ workspaceId, itemId, parentId, afterId, destinationWorkspaceId }) =>
      toolResult(async () =>
        (await session()).client.execute(
          items.moveItem(workspaceId, itemId, {
            parentId: parentId ?? null,
            afterId,
            workspaceId: destinationWorkspaceId,
          }),
        ),
      ),
  );
  server.registerTool(
    'rename_item',
    {
      description: "Change an item's title.",
      inputSchema: {
        workspaceId: identifier,
        itemId: identifier,
        title: z.string().min(1).max(500),
      },
    },
    ({ workspaceId, itemId, title }) =>
      toolResult(async () =>
        (await session()).client.execute(items.renameItem(workspaceId, itemId, title)),
      ),
  );
  server.registerTool(
    'trash_item',
    {
      description: 'Move an item to the trash. It can be restored with restore_item until purged.',
      inputSchema: { workspaceId: identifier, itemId: identifier, confirm: confirmed },
    },
    ({ workspaceId, itemId }) =>
      toolResult(async () => {
        await (await session()).client.execute(items.deleteItem(workspaceId, itemId));
        return { id: itemId, deleted: true };
      }),
  );
  server.registerTool(
    'restore_item',
    {
      description: 'Restore an item from the trash.',
      inputSchema: { workspaceId: identifier, itemId: identifier },
    },
    ({ workspaceId, itemId }) =>
      toolResult(async () =>
        (await session()).client.execute(items.restoreItem(workspaceId, itemId)),
      ),
  );
  server.registerTool(
    'list_trash',
    {
      description: "List a workspace's trashed items.",
      inputSchema: { workspaceId: identifier, limit: z.number().int().min(1).max(200).optional() },
    },
    ({ workspaceId, limit }) =>
      toolResult(async () => {
        const ceiling = limit ?? 100;
        const rows: unknown[] = [];
        for await (const item of (await session()).client.paginate(
          items.listTrash(workspaceId, Math.min(ceiling, 100)),
        )) {
          rows.push(item);
          if (rows.length >= ceiling) break;
        }
        return { items: rows, count: rows.length };
      }),
  );
  server.registerTool(
    'set_item_properties',
    {
      description:
        'Merge property values onto an item by key; a null value clears that key. Strict by default: undeclared ' +
        'keys are refused with per-field violations and nothing is written; pass strict:false to opt out. Setting a ' +
        'workflow field such as status="sent" only records it: it sends nothing and changes no file version or pin. ' +
        'Set reminder to a local time with its zone, such as 2027-06-01T09:00[Europe/London]. To edit a row of a saved ' +
        'view, pass view with the item that owns it: nothing is written if the row is no longer in that view.',
      inputSchema: {
        itemId: identifier,
        properties: jsonObjectInput,
        view: viewTargetSchema.shape.view.optional(),
        strict: z.boolean().default(true),
      },
    },
    ({ itemId, properties, view, strict }, { signal }) =>
      toolResult(async () => {
        const { client } = await session();
        if (view !== undefined) {
          if (!strict) throw new Error('strict: false does not work with view.');
          const { workspaceId } = await client.query(items.itemById(itemId));
          const input = { itemId, properties, view };
          return runSharedTool(deps, 'set_properties', workspaceId, input, signal);
        }
        const { reminder } = properties;
        const values =
          typeof reminder === 'string' && reminder.includes('[')
            ? { ...properties, reminder: zonedReminder(reminder) }
            : properties;
        return client.execute(structure.setItemProperties(itemId, values, strict));
      }),
  );
}
