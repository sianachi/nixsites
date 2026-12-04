import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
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
  ['apply a template', 'apply_template'],
  ['export a template archive', 'export_template_archive'],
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

describe('find_nix_action retrieval', () => {
  it('puts the expected tool or operation in the top three for plain requests', async () => {
    const client = await connect();
    const misses: string[] = [];
    for (const [query, expected] of TABLE) {
      const result = (await client.callTool({
        name: 'find_nix_action',
        arguments: { query },
      })) as { content: { text: string }[] };
      const found = JSON.parse(result.content[0]?.text ?? '{}') as {
        tools: { tool: string }[];
        operations: { operationId: string }[];
      };
      const ranked = [
        ...found.tools.map((entry) => entry.tool),
        ...found.operations.map((entry) => entry.operationId),
      ].slice(0, 3);
      if (!ranked.includes(expected)) misses.push(`${query} -> ${ranked.join(', ')}`);
    }
    await client.close();
    expect(misses).toEqual([]);
  });
});
