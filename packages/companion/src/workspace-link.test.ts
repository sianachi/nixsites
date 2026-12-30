import { WORKSPACE_DESTINATIONS } from '@nix/structure-spec';
import { describe, expect, it } from 'vitest';
import { destinationLabel, destinationLabels, destinationPath } from './call-shortcuts.js';
import { canShareRead, parseWorkspaceCall } from './call-results.js';
import { liveCallToolArguments } from './live-call-tools.js';
import { runWorkspaceTool } from './run.js';
import { createFakePorts } from './testing/fake-ports.js';
import { flattenToolCall, validateToolArguments } from './tool-wire.js';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const scope = { workspaceAccess: true, rootItemId: '', readOnly: true };
const active = { id, lifecycleState: 'active', canUseDailyNotes: true };
const tool = 'nix_workspace_link';
const wire = (destination: string) => flattenToolCall(tool, { destination }).flat ?? '';

describe('workspace destinations', () => {
  it.each(WORKSPACE_DESTINATIONS)(
    'resolves %s with the same read-only result in chat and calls',
    async (destination) => {
      const { query, execute, ports, signal } = createFakePorts();
      query.mockResolvedValue(active);
      const flat = wire(destination);
      const call = liveCallToolArguments(tool, JSON.stringify({ destination }), scope);
      expect(call?.arguments).toBe(flat);
      const args = parseWorkspaceCall(flat);
      if (!args) throw new Error('Expected valid workspace arguments');
      const result = await runWorkspaceTool(ports, id, flat, signal);
      const href = destinationPath(destination, id);
      expect(JSON.parse(result.text)).toMatchObject({
        destination,
        label: destinationLabels[destination],
        href,
      });
      expect(result.text.includes('creates today')).toBe(destination === 'daily');
      expect(result.readOnly).toBe(true);
      expect(execute).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledWith(expect.anything(), { forceRefresh: true, signal });
      expect(await canShareRead(ports.core, id, args, result, signal)).toBe(true);
      expect(destinationLabel(href, [id])).toBe(destinationLabels[destination]);
      expect(destinationLabel(href, [other])).toBeUndefined();
      expect(destinationLabel(href + '?next=here', [id])).toBeUndefined();
    },
  );
  it.each([
    'none',
    'automations',
    'chats?tab=automations',
    'https://example.test',
    '../chats',
    '/calendar',
    'settings?tab=tokens',
    'daily#x',
  ])('refuses %s before any lookup', async (destination) => {
    const { query, ports, signal } = createFakePorts();
    const flat = wire(destination);
    expect(validateToolArguments(flat)).not.toBe('');
    expect(liveCallToolArguments(tool, JSON.stringify({ destination }), scope)).toBeUndefined();
    await expect(runWorkspaceTool(ports, id, flat, signal)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
  it.each([
    { ...active, id: other },
    { ...active, lifecycleState: 'archived' },
    { ...active, canUseDailyNotes: false },
  ])('refuses unavailable Daily notes', async (workspace) => {
    const { query, execute, ports, signal } = createFakePorts();
    query.mockResolvedValue(workspace);
    await expect(runWorkspaceTool(ports, id, wire('daily'), signal)).rejects.toThrow(/unavailable/);
    expect(execute).not.toHaveBeenCalled();
  });
  it('keeps workspace links out of conversations with limited access', () => {
    for (const limited of [
      { ...scope, workspaceAccess: false },
      { ...scope, rootItemId: other },
    ])
      expect(
        liveCallToolArguments(tool, JSON.stringify({ destination: 'home' }), limited),
      ).toBeUndefined();
  });
});
