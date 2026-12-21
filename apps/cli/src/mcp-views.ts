import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { views, type ViewConfiguration } from '@nix/api-client';
import { patchViewNow } from '@nix/companion/update-view';
import { identifier, jsonObjectInput, toolResult } from './mcp-support.ts';
import type { McpToolDeps } from './mcp-support.ts';

const viewInput = jsonObjectInput.describe(
  'View fields as structure_read shows them: name, kind, columns, groupBy, filters, sorts and so on.',
);

/** Core's closed view shape wants every nullable field present; fill the ones a caller leaves out. */
const emptyView = {
  columns: null,
  groupBy: null,
  groupOrder: null,
  dateProperty: null,
  sortBy: null,
  sortDescending: false,
  mode: null,
  coverProperty: null,
  endDateProperty: null,
  cardSize: null,
  filters: null,
  companionViewId: null,
  companionPlacement: null,
  interactiveForm: null,
};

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
    if (next.length === 0) throw new Error('A container keeps at least one view.');
    const stays = next.some((view) => view.id === current.default);
    return client.execute(
      views.setContainerViews(itemId, {
        // The stored configuration and the request carry the same fields.
        views: next,
        default: stays ? current.default : (next[0]?.id ?? null),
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
    'add_view',
    {
      description:
        'Add a view (board, table, calendar, chart and so on) to an item. Read its fields with structure_read first.',
      inputSchema: { itemId: identifier, view: viewInput },
    },
    ({ itemId, view }) =>
      toolResult(() =>
        change(itemId, (list) => [
          ...list,
          { id: randomUUID(), ...emptyView, ...view } as unknown as ViewConfiguration,
        ]),
      ),
  );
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
        patch: jsonObjectInput.optional(),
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
      inputSchema: { itemId: identifier, viewId: z.string().min(1) },
    },
    ({ itemId, viewId }) =>
      toolResult(() =>
        change(itemId, (list) => {
          list.splice(find(list, viewId), 1);
          return list;
        }),
      ),
  );
}
