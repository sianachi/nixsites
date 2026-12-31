import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { views, type ViewConfiguration } from '@nix/api-client';
import { updateViewSpecSchema } from '@nix/structure-spec';
import { patchViewNow, removeViewNow } from '@nix/companion/update-view';
import { confirmed, identifier, jsonObjectInput, toolResult } from './mcp-support.ts';
import type { McpToolDeps } from './mcp-support.ts';

const viewInput = jsonObjectInput.describe(
  'View fields as structure_read shows them: name, kind, columns, groupBy, filters, sorts and so on.',
);

export function registerViewTools(server: McpServer, { session }: McpToolDeps): void {
  // Read the whole set, change it, write it back with the version it was read at (Core refuses a stale write).
  const change = async (
    itemId: string,
    edit: (list: ViewConfiguration[]) => ViewConfiguration[],
  ): Promise<unknown> => {
    const { client } = await session();
    const current = await client.query(views.containerViewConfigurations(itemId), {
      forceRefresh: true,
    });
    const next = edit([...current.views]);
    return client.execute(
      views.setContainerViews(itemId, {
        // The stored configuration and the request carry the same fields.
        views: next,
        default: current.default,
        hideDocument: current.hideDocument,
        ...(current.version === null ? {} : { expectedVersion: current.version }),
      }),
      { forceRefresh: true },
    );
  };
  const find = (list: readonly ViewConfiguration[], viewId: string): number => {
    const at = list.findIndex((view) => view.id === viewId);
    if (at < 0) throw new Error(`The item has no view '${viewId}'.`);
    return at;
  };

  server.registerTool(
    'update_view',
    {
      description:
        'Change one view by id. patch is checked before anything is written and changes only what it names: name, ' +
        'groupBy, sortBy, sortDescending, dateProperty and so on; addColumns/removeColumns and addFilters/removeFilters ' +
        '(a filter is {property, operator, value}, removed by an exact match) change one entry of a list; makeDefault: true ' +
        'makes the view open first; hideDocument hides or shows the note body; position moves it in the view order. ' +
        'changes replaces whole stored fields unchecked; use it only for a field patch does not have.',
      inputSchema: {
        itemId: identifier,
        viewId: z.string().min(1),
        patch: updateViewSpecSchema.shape.patch.optional(),
        changes: viewInput.optional(),
        position: z.number().int().min(0).optional(),
      },
    },
    ({ itemId, viewId, patch, changes, position }) =>
      toolResult(async () => {
        if (patch !== undefined) {
          if (changes !== undefined) throw new Error('Pass patch or changes, not both.');
          const { client } = await session();
          return patchViewNow(
            client,
            itemId,
            { viewId, patch: position === undefined ? patch : { ...patch, position } },
            AbortSignal.timeout(30_000),
          );
        }
        return change(itemId, (list) => {
          const at = find(list, viewId);
          const [view] = list.splice(at, 1);
          list.splice(Math.min(position ?? at, list.length), 0, {
            ...view,
            ...changes,
            id: viewId,
          } as ViewConfiguration);
          return list;
        });
      }),
  );
  server.registerTool(
    'remove_view',
    {
      description: 'Remove one view by id. The last view of an item cannot be removed.',
      inputSchema: { itemId: identifier, viewId: z.string().min(1), confirm: confirmed },
    },
    ({ itemId, viewId }) =>
      toolResult(async () =>
        removeViewNow((await session()).client, itemId, viewId, AbortSignal.timeout(30000)),
      ),
  );
}
