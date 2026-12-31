import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { items } from '@nix/api-client';
import {
  canvasChangeSchema,
  canvasPlanSchema,
  compileCanvasPlan,
  invertCanvasChanges,
  type CanvasChange,
} from '@nix/companion/canvas-plan';
import { readCanvasBody, writeCanvasBody, type CanvasElement } from './canvas-body.ts';
import { requireAccessToken } from './commands/shared.ts';
import { identifier, toolResult } from './mcp-support.ts';
import type { McpToolDeps } from './mcp-support.ts';

export function registerCanvasTools(server: McpServer, { session }: McpToolDeps): void {
  const target = async (itemId: string) => {
    const current = await session();
    const item = await current.client.query(items.itemById(itemId));
    if (item.type !== 'canvas') throw new Error(`Item ${itemId} is a ${item.type}, not a canvas.`);
    return {
      collabUrl: current.endpoints.collabUrl,
      itemId,
      token: await requireAccessToken(current),
    };
  };

  server.registerTool(
    'read_canvas',
    {
      description: "Read a canvas item's scene: its elements in drawing order.",
      inputSchema: { itemId: identifier },
    },
    ({ itemId }) => toolResult(async () => readCanvasBody(await target(itemId))),
  );
  server.registerTool(
    'edit_canvas',
    {
      description:
        'Change a canvas at once with a plan (elements to add or change, ids to remove), or undo an earlier edit ' +
        'with the undo it returned. Read the scene first with read_canvas.',
      inputSchema: {
        itemId: identifier,
        plan: canvasPlanSchema.optional(),
        undo: z.array(canvasChangeSchema).min(1).optional(),
      },
    },
    ({ itemId, plan, undo }) =>
      toolResult(async () => {
        if ((plan === undefined) === (undo === undefined))
          throw new Error('Pass either plan or undo.');
        const request = await target(itemId);
        const now = Date.now();
        let changes: CanvasChange[] | undefined = undo;
        if (plan !== undefined) {
          const { elements } = await readCanvasBody(request);
          changes = compileCanvasPlan(elements, plan, now);
        }
        const applied = changes ?? [];
        const written = await writeCanvasBody({
          ...request,
          elements: applied.map(({ after }) => after as CanvasElement),
          expected: new Map(applied.map(({ before, after }) => [after.id, before])),
        });
        if (undo !== undefined) return { changed: written.changed };
        const { elements } = await readCanvasBody(request);
        return { changed: written.changed, undo: invertCanvasChanges(elements, applied, now) };
      }),
  );
}
