import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { destinationLabels } from '@nix/companion/call-shortcuts';
import { createWorkspaceMcpServer } from './mcp.ts';

/** Plain-language request -> a tool or operation id that must be in the top three of find_nix_action. */
const TABLE: readonly (readonly [string, string])[] = [
  ['invite someone to a workspace', 'invite_workspace_member'],
  ['restore a deleted item', 'restore_item'],
  ['set a reminder', 'set_reminder'],
  ['list a note history', 'list_note_history'],
  ['remove a view', 'remove_view'],
  ['add a view to a board', 'add_view'],
  ['reorder the views of an item', 'update_view'],
  ['read a canvas', 'read_canvas'],
  ['draw shapes on a canvas', 'edit_canvas'],
  ['rename an item', 'rename_item'],
  ['comment on a note', 'add_comment'],
  ['reply to a comment', 'reply_comment'],
  ['resolve a comment thread', 'resolve_comment'],
  ['check in a habit today', 'check_in_habit'],
  ['create an automation rule', 'create_automation'],
  ['run an automation now', 'run_automation'],
  ['see what is in the trash', 'list_trash'],
  ['create a public link to share a note', 'create_public_link'],
  ['revoke a public link', 'revoke_public_link'],
  ['see backlinks to a note', 'list_backlinks'],
  ['link one item to another', 'add_item_reference'],
  ['list the members of a workspace', 'list_workspace_members'],
  ['change a member role', 'change_workspace_member_role'],
  ['remove someone from a workspace', 'remove_workspace_member'],
  ['leave a workspace', 'leave_workspace'],
  ['list my notifications', 'list_notifications'],
  ['mark all notifications as read', 'mark_all_notifications_read'],
  ['import a document into a workspace', 'import_document'],
  ['download a file', 'download_file'],
  ['replace a file with a new version', 'replace_file'],
  ['list versions of a file', 'list_file_versions'],
  ['name a version of a note', 'name_note_version'],
  ['restore an older version of a note', 'restore_note_version'],
  ['protect an item from deletion', 'set_item_protection'],
  ['make an item expire', 'set_item_expiry'],
  ['show the structure and fields of an item', 'structure_read'],
  ['send a chat message', 'send_chat_message'],
  ['link a calendar', 'list_calendar_links'],
  ['show the structure and fields of an item', 'nix_read_structure'],
  ['rename a saved view', 'nix_update_view'],
  ['add a board view to this note', 'nix_add_view'],
  ['change the status of a row in the board view', 'nix_set_properties'],
  ['open a calendar event', 'nix_read_view'],
  ['find a row in this filtered view', 'nix_read_view'],
  ['remove a saved view', 'nix_remove_view'],
  ['move an event to another time', 'nix_set_properties'],
  ['is there any free time this week', 'nix_find_action'],
  ['reschedule my reminder', 'nix_set_properties'],
  ['convert this document to a table', 'nix_add_view'],
  ['create rows from my notes', 'nix_create_entries'],
  ['resume a batch of rows', 'nix_create_entries'],
  ['check my long running jobs', 'nix_workspace_link'],
  ['schedule an automation', 'nix_find_action'],
  ['create an automation', 'nix_find_action'],
  ['change the item in a saved view', 'nix_set_properties'],
  ['navigate to bookmarks', 'nix_workspace_link'],
  ['which views are saved here', 'nix_read_structure'],
  ['list the fields in this collection', 'nix_read_structure'],
  ['inspect current views and fields', 'nix_read_structure'],
  ['view IDs', 'nix_read_structure'],
  ['which properties does this board use', 'nix_read_structure'],
  ['open my custom view by its name', 'nix_read_view'],
  ['create a calendar view', 'nix_add_view'],
  ['drop the calendar view', 'nix_remove_view'],
  ['remove my board view but keep its cards', 'nix_remove_view'],
  ['set the deadline on this task', 'nix_set_properties'],
  ['remind me tomorrow morning', 'nix_set_properties'],
  ['create 200 items in batches', 'nix_create_entries'],
  ['import remaining rows from a document', 'nix_create_entries'],
  ['when am I available', 'nix_find_action'],
  ['create a recurring background task', 'nix_find_action'],
  ['set up a weekly briefing automation', 'nix_find_action'],
  ['make this task recurring', 'nix_set_recurrence'],
  ['get an item by title in a list view', 'nix_read_view'],
  ['push back an appointment', 'nix_set_properties'],
  ['save an automation that sends a notification', 'nix_find_action'],
  ['continue loading a table of rows', 'nix_create_entries'],
];

async function connect() {
  const server = await createWorkspaceMcpServer({
    resolve: () => Promise.reject(new Error('find never opens a session')),
  });
  const client = new Client({ name: 'find-test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

const candidates = z.object({
  tools: z.array(z.object({ tool: z.string() })),
  operations: z.array(z.object({ operationId: z.string() })),
});

async function find(client: Client, query: string, limit = 8) {
  const reply = await client.callTool({ name: 'find_nix_action', arguments: { query, limit } });
  const [message] = z.tuple([z.object({ text: z.string() })]).parse(reply.content);
  return candidates.parse(JSON.parse(message.text));
}

describe('find_nix_action retrieval', () => {
  it('finds a workspace link first for every named page, without a session', async () => {
    const client = await connect();
    try {
      const misses: string[] = [];
      for (const label of Object.values(destinationLabels)) {
        const first = (await find(client, 'Open ' + label, 1)).tools[0]?.tool;
        if (first !== 'nix_workspace_link') misses.push(label + ' -> ' + String(first));
      }
      expect(misses).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('distinguishes changing settings from adding and removing views', async () => {
    const client = await connect();
    try {
      const queries = [
        ['add a filter to a view', 'nix_update_view'],
        ['remove this view’s filter', 'nix_update_view'],
        ['remove a calendar view column', 'nix_update_view'],
        ['switch the date field on this calendar view', 'nix_update_view'],
        ['group the existing board by owner', 'nix_update_view'],
        ['remove the filter from my board', 'nix_update_view'],
        ['clear saved filters on Backlog', 'nix_update_view'],
        ['add a column to my sheet', 'nix_update_view'],
        ['drop a column from this view', 'nix_update_view'],
        ['delete a column from the board view', 'nix_update_view'],
        ['remove the grouping from the saved view', 'nix_update_view'],
        ['set the current view as the default', 'nix_update_view'],
        ['change the calendar view to month mode', 'nix_update_view'],
        ['remove the whole board view', 'nix_remove_view'],
        ['add a calendar view filtered by owner', 'nix_add_view'],
        ['show me the entries on the calendar view', 'nix_read_view'],
        ['reschedule an event in this view', 'nix_set_properties'],
      ] as const;
      const misses = [];
      for (const [query, expected] of queries) {
        const first = (await find(client, query, 1)).tools[0]?.tool;
        if (first !== expected) misses.push({ query, expected, first });
      }
      expect(misses).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('distinguishes internal links, connected calendars and folder contents from public sharing and navigation', async () => {
    const client = await connect();
    try {
      const requests = [
        ['link one item to another', 'add_item_reference'],
        ['link two notes together', 'add_item_reference'],
        ['add a link from this record to another item', 'add_item_reference'],
        ['create a public link to share a note', 'create_public_link'],
        ['revoke a public link', 'revoke_public_link'],
        ['link a calendar', 'list_calendar_links'],
        ['list my linked calendars', 'list_calendar_links'],
        ['link to my calendar', 'nix_workspace_link'],
        ['give me a link to my chats', 'nix_workspace_link'],
        ['give me a link to my automations', 'nix_find_action'],
        ['see what is in the trash', 'list_trash'],
        ['show me the contents of the trash', 'list_trash'],
        ['open the trash', 'nix_workspace_link'],
        ['add_view', 'add_view'],
        ['remove_view', 'remove_view'],
        ['nix_remove_view', 'nix_remove_view'],
      ] as const;
      const misses = [];
      for (const [query, expected] of requests) {
        const actual = (await find(client, query, 1)).tools[0]?.tool;
        if (actual !== expected) misses.push({ query, expected, actual });
      }
      expect(misses).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('puts the expected tool or operation in the top three for plain requests', async () => {
    const client = await connect();
    try {
      const misses: string[] = [];
      for (const [query, expected] of TABLE) {
        const found = await find(client, query);
        const ranked = [
          ...found.tools.map((entry) => entry.tool),
          ...found.operations.map((entry) => entry.operationId),
        ].slice(0, 3);
        if (!ranked.includes(expected)) misses.push(`${query} -> ${ranked.join(', ')}`);
      }
      expect(misses).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
