import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { publishSiteValue } from './commands/agent-records.ts';
import { confirmed, identifier, toolResult } from './mcp-support.ts';
import type { McpToolDeps } from './mcp-support.ts';

export function registerSiteTools(server: McpServer, { session }: McpToolDeps): void {
  server.registerTool(
    'publish_site',
    {
      description:
        'Publish the site rooted at an item, or publish its latest changes, and report whether it went live. This ' +
        'puts the content on the public internet, where search engines and archives may keep copies after it is ' +
        'taken down. The site must exist already. refreshPaths also changes page addresses to match moved or ' +
        'renamed pages.',
      inputSchema: {
        itemId: identifier.describe("The site's root item."),
        refreshPaths: z.boolean().default(false),
        confirm: confirmed,
      },
    },
    ({ itemId, refreshPaths }, { signal }) =>
      toolResult(async () => publishSiteValue(await session(), { itemId, refreshPaths }, signal)),
  );
}
