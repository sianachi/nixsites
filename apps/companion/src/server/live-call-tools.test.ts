import { TOOL_EXAMPLES } from '@nix/structure-spec/testing';
import { describe, expect, it } from 'vitest';

import { workspaceTools } from '../tools/catalog.ts';
import { liveCallToolArguments, liveCallTools } from './live-call-tools.ts';

const workspace = { workspaceAccess: true, rootItemId: '', readOnly: false };
const note = { ...workspace, rootItemId: '691d62a8-65e2-44f2-87cf-af6d1df5828c' };

describe('Live workspace tools', () => {
  it('keeps named view requests on the source note and separates editing consent', () => {
    const root = note.rootItemId;
    const child = '77777777-7777-4777-8777-777777777777';
    const query = (itemId: string) =>
      JSON.stringify({ itemId, query: { viewId: 'backlog', rowTitle: 'Review' } });
    const change = (containerId: string) =>
      JSON.stringify({
        itemId: child,
        properties: { points: 7 },
        view: { containerId, viewId: 'backlog' },
      });
    for (const scope of [note, { ...note, readOnly: true }]) {
      expect(liveCallTools(scope).map((t) => t.name)).toContain('nix_read_view');
      expect(liveCallToolArguments('nix_read_view', query(root), scope)).toBeDefined();
      const disambiguated = {
        viewId: 'backlog',
        rowTitle: 'Review',
        rowMatch: { key: 'owner', value: 'Jo' },
      };
      const read = liveCallToolArguments(
        'nix_read_view',
        JSON.stringify({ itemId: root, query: disambiguated }),
        scope,
      );
      expect(read).toBeDefined();
      expect(JSON.parse((JSON.parse(read?.arguments ?? '{}') as { query: string }).query)).toEqual(
        disambiguated,
      );
      expect(liveCallToolArguments('nix_read_view', query(child), scope)).toBeUndefined();
      expect(liveCallToolArguments('nix_set_properties', change(child), scope)).toBeUndefined();
    }
    expect(liveCallToolArguments('nix_set_properties', change(root), note)).toBeDefined();
    expect(
      liveCallToolArguments('nix_set_properties', change(root), { ...note, readOnly: true }),
    ).toBeUndefined();
  });
  it('lets the browser resolve the current item without a model-supplied target', () => {
    const current = { action: 'current_item', destination: 'none', title: '', text: '' };
    for (const scope of [workspace, note, { ...note, readOnly: true }]) {
      expect(liveCallToolArguments('nix_assist', JSON.stringify(current), scope)).toBeDefined();
      expect(
        liveCallToolArguments('nix_assist', JSON.stringify({ ...current, title: 'other' }), scope),
      ).toBeUndefined();
    }
    expect(
      liveCallToolArguments('nix_assist', JSON.stringify(current), {
        ...workspace,
        workspaceAccess: false,
      }),
    ).toBeUndefined();
  });
  it('accepts every typed chat example, with remember routed as staged memory', () => {
    for (const [operation, args] of Object.entries(TOOL_EXAMPLES)) {
      const call = liveCallToolArguments(`nix_${operation}`, JSON.stringify(args), workspace);
      expect(call, operation).toBeDefined();
      if (call === undefined) continue;
      expect(call.stagedMemory, operation).toBe(operation === 'remember');
      expect(JSON.parse(call.arguments), operation).toMatchObject(
        operation === 'remember' ? { action: 'remember' } : { operation },
      );
    }
  });

  it('accepts labels and options only in a workspace call and never accepts selectors', () => {
    const click = { action: 'click', destination: 'none', title: 'Sort by', text: 'Title' };
    const args = JSON.stringify(click);
    expect(liveCallToolArguments('nix_assist', args, workspace)).toEqual({
      arguments: args,
      stagedMemory: false,
    });
    for (const scope of [note, { ...workspace, workspaceAccess: false }]) {
      expect(liveCallToolArguments('nix_assist', args, scope)).toBeUndefined();
    }
    for (const change of [{ selector: 'button' }, { title: ' ' }, { destination: 'home' }]) {
      expect(
        liveCallToolArguments('nix_assist', JSON.stringify({ ...click, ...change }), workspace),
      ).toBeUndefined();
    }
  });

  it('limits opening a calendar event to its local workspace and an exact title', () => {
    const request = { action: 'open_event', title: 'Review', text: 'Dates', destination: 'none' };
    const raw = JSON.stringify(request);
    expect(liveCallToolArguments('nix_assist', raw, workspace)?.arguments).toBe(
      JSON.stringify({ action: 'open_event', destination: 'none', title: 'Review', text: 'Dates' }),
    );
    for (const scope of [
      { ...workspace, workspaceAccess: false },
      { ...workspace, rootItemId: 'scoped' },
    ]) {
      expect(liveCallToolArguments('nix_assist', raw, scope)).toBeUndefined();
      expect(JSON.stringify(liveCallTools(scope)[0]?.parameters)).not.toContain('"open_event"');
    }
    for (const change of [
      { title: '' },
      { text: 'x'.repeat(241) },
      { destination: 'home' },
      { eventId: 'untrusted' },
    ])
      expect(
        liveCallToolArguments('nix_assist', JSON.stringify({ ...request, ...change }), workspace),
      ).toBeUndefined();
  });

  it('accepts local item and view navigation only in workspace calls', () => {
    const open = { action: 'open_item', destination: 'none', title: 'Projects', text: 'Board' };
    const args = JSON.stringify(open);
    expect(liveCallToolArguments('nix_assist', args, workspace)).toEqual({
      arguments: args,
      stagedMemory: false,
    });
    for (const scope of [note, { ...workspace, workspaceAccess: false }]) {
      expect(liveCallToolArguments('nix_assist', args, scope)).toBeUndefined();
      expect(JSON.stringify(liveCallTools(scope)[0]?.parameters)).not.toContain('"open_item"');
    }
    for (const change of [
      { destination: 'calendar' },
      { title: '', text: '' },
      { text: 'a'.repeat(241) },
    ]) {
      expect(
        liveCallToolArguments('nix_assist', JSON.stringify({ ...open, ...change }), workspace),
      ).toBeUndefined();
    }
  });

  it('can request draft review but cannot choose text or a different destination', () => {
    const draft = { action: 'review_in_chat', destination: 'none', title: '', text: '' };
    const args = JSON.stringify(draft);
    expect(liveCallToolArguments('nix_assist', args, workspace)).toEqual({
      arguments: args,
      stagedMemory: false,
    });
    for (const change of [{ title: 'bad' }, { text: 'bad' }, { destination: 'calendar' }]) {
      expect(
        liveCallToolArguments('nix_assist', JSON.stringify({ ...draft, ...change }), workspace),
      ).toBeUndefined();
    }
    expect(
      liveCallToolArguments('nix_assist', args, { ...workspace, workspaceAccess: false }),
    ).toBeUndefined();
    expect(liveCallToolArguments('nix_assist', args, { ...note, readOnly: true })).toBeUndefined();
  });

  it('uses strict shortcuts and the existing non-strict typed declarations', () => {
    const tools = liveCallTools(workspace);
    expect(tools).toHaveLength(workspaceTools().length + 1);
    expect(tools.find(({ name }) => name === 'nix_assist')?.strict).toBe(true);
    for (const { name, inputSchema } of workspaceTools()) {
      expect(tools.find((tool) => tool.name === name)).toMatchObject({
        strict: false,
        parameters: inputSchema,
      });
    }
  });

  it('keeps sensitive shortcut destinations out of the schema and rejects forged navigation', () => {
    const off = { ...workspace, workspaceAccess: false };
    const available = (scope: typeof workspace) => {
      const tool = liveCallTools(scope).find((t) => t.name === 'nix_assist');
      const params = tool?.parameters as { properties: { destination: { enum: string[] } } };
      return params.properties.destination.enum;
    };
    const wire = (destination: string, scope: typeof workspace) =>
      liveCallToolArguments(
        'nix_assist',
        JSON.stringify({ action: 'navigate', destination, title: '', text: '' }),
        scope,
      );
    expect(available(workspace)).not.toContain('automations');
    expect(wire('automations', workspace)).toBeUndefined();
    for (const destination of ['activity', 'companion', 'workspaces', 'daily']) {
      expect(available(off)).not.toContain(destination);
      expect(wire(destination, off)).toBeUndefined();
      expect(wire(destination, workspace)).toBeDefined();
    }
    const readOnly = { ...workspace, readOnly: true };
    expect(available(readOnly)).not.toContain('daily');
    expect(wire('daily', readOnly)).toBeUndefined();
    expect(available(workspace)).not.toContain('trash');
    expect(wire('trash', workspace)).toBeUndefined();
    expect(wire('calendar', off)).toBeDefined();
  });

  it('limits workspace-off and note-scoped sessions at declaration and argument time', () => {
    const off = { ...workspace, workspaceAccess: false };
    expect(liveCallTools(off).map(({ name }) => name)).toEqual(['nix_assist', 'nix_remember']);
    expect(liveCallToolArguments('nix_create_note', '{"title":"Draft"}', off)).toBeUndefined();
    expect(
      liveCallToolArguments('nix_remember', '{"fact":"I like brief notes."}', off),
    ).toMatchObject({
      stagedMemory: true,
    });

    const readOnly = { ...note, readOnly: true };
    expect(liveCallTools(readOnly).map(({ name }) => name)).toContain('nix_read_note');
    expect(liveCallTools(readOnly).map(({ name }) => name)).not.toContain('nix_create_note');
    expect(liveCallToolArguments('nix_create_note', '{"title":"Draft"}', readOnly)).toBeUndefined();
    expect(
      liveCallToolArguments('nix_read_calendar', '{"from":"2027-01-01","to":"2027-01-02"}', note),
    ).toBeUndefined();
  });

  it('rejects unknown fields, raw or escaped NUL bytes, deep data and oversize arguments', () => {
    const basic = '{"query":"project"}';
    expect(liveCallToolArguments('nix_search', basic.padEnd(65_536), workspace)).toBeDefined();
    expect(liveCallToolArguments('nix_search', basic.padEnd(65_537), workspace)).toBeUndefined();
    expect(
      liveCallToolArguments('nix_search', '{"query":"project","workspaceId":"other"}', workspace),
    ).toBeUndefined();
    expect(
      liveCallToolArguments('nix_search', JSON.stringify({ query: 'a\0b' }), workspace),
    ).toBeUndefined();
    expect(liveCallToolArguments('nix_search', basic + '\0', workspace)).toBeUndefined();

    const properties = JSON.stringify({ title: 'a\0b' });
    expect(
      liveCallToolArguments(
        'nix_set_properties',
        JSON.stringify({ itemId: note.rootItemId, properties }),
        workspace,
      ),
    ).toBeUndefined();
    const depth = 64;
    const deep = `{"x":${'['.repeat(depth)}0${']'.repeat(depth)}}`;
    expect(
      liveCallToolArguments(
        'nix_set_properties',
        JSON.stringify({ itemId: note.rootItemId, properties: deep }),
        workspace,
      ),
    ).toBeUndefined();
  });
});
