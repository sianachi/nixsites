import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { callOperation } from '@nix/api-client';
import {
  executeLinkLog,
  executeListLinks,
  executeSyncLink,
  executeUnlink,
} from './commands/calendar-sync.ts';
import { confirmed, identifier, toolResult } from './mcp-support.ts';
import type { McpToolDeps } from './mcp-support.ts';

export function registerCalendarTools(server: McpServer, { session }: McpToolDeps): void {
  const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm.');
  server.registerTool(
    'find_free_time',
    {
      description:
        'Find up to 20 free, available slots in a workspace calendar, earliest first, on weekdays between two dates ' +
        '(at most 60 days). Defaults to one hour between 09:00 and 17:00 in the time zone the user saved, which the ' +
        'answer names. Only timed entries block a slot: all-day entries do not, and a repeating event blocks only ' +
        'its saved date. entriesTruncated means some busy time may be missing.',
      inputSchema: {
        workspaceId: identifier,
        from: z.iso.date(),
        to: z.iso.date(),
        durationMinutes: z.number().int().min(5).max(480).optional(),
        dayStart: clock.optional(),
        dayEnd: clock.optional(),
        breaks: z
          .string()
          .optional()
          .describe('Up to five windows, such as 12:30-13:15,15:00-15:15'),
      },
    },
    ({ workspaceId, ...query }) =>
      toolResult(async () =>
        callOperation((await session()).client, 'GetWorkspaceFreeSlots', {
          path: { workspaceId },
          query: Object.fromEntries(
            Object.entries(query).flatMap(([key, value]) =>
              value === undefined ? [] : [[key, value]],
            ),
          ),
        }),
      ),
  );

  server.registerTool(
    'list_calendar_links',
    {
      description: 'List the Google and Outlook calendars linked into your workspaces.',
      inputSchema: {},
    },
    () => toolResult(async () => executeListLinks(await session())),
  );

  server.registerTool(
    'sync_calendar_link',
    {
      description: 'Ask for a sync round of a calendar link now.',
      inputSchema: { linkId: identifier },
    },
    ({ linkId }) => toolResult(async () => executeSyncLink(await session(), linkId)),
  );

  server.registerTool(
    'calendar_link_log',
    {
      description: "Read the newest entries of a calendar link's sync log.",
      inputSchema: { linkId: identifier },
    },
    ({ linkId }) => toolResult(async () => executeLinkLog(await session(), linkId)),
  );

  server.registerTool(
    'unlink_calendar',
    {
      description:
        "Unlink a calendar. Nothing is removed from the external calendar. 'keep' leaves the notes " +
        "it created as ordinary items; 'trash' moves them to the trash.",
      inputSchema: { linkId: identifier, items: z.enum(['keep', 'trash']), confirm: confirmed },
    },
    ({ linkId, items }) => toolResult(async () => executeUnlink(await session(), linkId, items)),
  );
}
