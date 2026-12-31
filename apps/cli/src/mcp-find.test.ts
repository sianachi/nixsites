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
  ['send a chat message', 'send_chat_message'],
  ['link a calendar', 'list_calendar_links'],
  ['show the structure and fields of an item', 'structure_read'],
  ['rename a saved view', 'update_view'],
  ['add a board view to this note', 'add_view'],
  ['change the status of a row in the board view', 'set_item_properties'],
  ['open a calendar event', 'read_view'],
  ['find a row in this filtered view', 'read_view'],
  ['remove a saved view', 'remove_view'],
  ['move an event to another time', 'set_item_properties'],
  ['is there any free time this week', 'find_free_time'],
  ["add this to today's note", 'open_daily_note'],
  ['how many tasks are done', 'summarize_items'],
  ['download this page as a PDF', 'export_items'],
  ['publish my site', 'publish_site'],
  ['reschedule my reminder', 'set_item_properties'],
  ['convert this document to a table', 'add_view'],
  ['create rows from my notes', 'create_entries'],
  ['resume a batch of rows', 'create_entries'],
  ['check my long running jobs', 'workspace_link'],
  ['schedule an automation', 'create_automation'],
  ['create an automation', 'create_automation'],
  ['change the item in a saved view', 'set_item_properties'],
  ['navigate to bookmarks', 'workspace_link'],
  ['which views are saved here', 'structure_read'],
  ['list the fields in this collection', 'structure_read'],
  ['inspect current views and fields', 'structure_read'],
  ['view IDs', 'structure_read'],
  ['which properties does this board use', 'structure_read'],
  ['open my custom view by its name', 'read_view'],
  ['create a calendar view', 'add_view'],
  ['drop the calendar view', 'remove_view'],
  ['remove my board view but keep its cards', 'remove_view'],
  ['set the deadline on this task', 'set_item_properties'],
  ['remind me tomorrow morning', 'set_item_properties'],
  ['create 200 items in batches', 'create_entries'],
  ['import remaining rows from a document', 'create_entries'],
  ['when am I available', 'find_free_time'],
  ['create a recurring background task', 'create_automation'],
  ['set up a weekly briefing automation', 'create_automation'],
  ['make this task recurring', 'set_recurrence'],
  ['get an item by title in a list view', 'read_view'],
  ['push back an appointment', 'set_item_properties'],
  ['save an automation that sends a notification', 'create_automation'],
  ['continue loading a table of rows', 'create_entries'],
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
  tools: z.array(z.object({ tool: z.string(), readOnlyHint: z.boolean() })),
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
        if (first !== 'workspace_link') misses.push(label + ' -> ' + String(first));
      }
      expect(misses).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('matches both the object and the requested action on notes and habits', async () => {
    const client = await connect();
    try {
      const queries = [
        ['edit a note', 'edit_note'],
        ['read a note', 'read_note'],
        ['read habit status', 'read_habit'],
        ['show my habit status', 'read_habit'],
        ['get the status of my habit', 'read_habit'],
        ['change habit status', 'set_habit_status'],
        ['pause a habit', 'set_habit_status'],
        ['check in a habit', 'check_in_habit'],
      ] as const;
      const misses = [];
      for (const [query, expected] of queries) {
        const first = (await find(client, query, 1)).tools[0];
        if (first?.tool !== expected || first.readOnlyHint !== expected.startsWith('read_')) {
          misses.push({ query, expected, first });
        }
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
        ['add a filter to a view', 'update_view'],
        ['remove this view’s filter', 'update_view'],
        ['remove a calendar view column', 'update_view'],
        ['switch the date field on this calendar view', 'update_view'],
        ['group the existing board by owner', 'update_view'],
        ['remove the filter from my board', 'update_view'],
        ['clear saved filters on Backlog', 'update_view'],
        ['add a column to my sheet', 'update_view'],
        ['drop a column from this view', 'update_view'],
        ['delete a column from the board view', 'update_view'],
        ['remove the grouping from the saved view', 'update_view'],
        ['set the current view as the default', 'update_view'],
        ['change the calendar view to month mode', 'update_view'],
        ['remove the whole board view', 'remove_view'],
        ['add a calendar view filtered by owner', 'add_view'],
        ['show me the entries on the calendar view', 'read_view'],
        ['reschedule an event in this view', 'set_item_properties'],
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
        ['link to my calendar', 'workspace_link'],
        ['give me a link to my chats', 'workspace_link'],
        ['give me a link to my automations', 'list_automations'],
        ['see what is in the trash', 'list_trash'],
        ['show me the contents of the trash', 'list_trash'],
        ['open the trash', 'workspace_link'],
        ['add_view', 'add_view'],
        ['remove_view', 'remove_view'],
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
