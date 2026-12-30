import { WORKSPACE_OPERATIONS } from '@nix/structure-spec';
import { describe, expect, it } from 'vitest';

import {
  chatCatalog,
  openUiCatalog,
  structureOperations,
  toolNamesChat,
  workspaceTools,
} from './catalog.ts';
import {
  capabilityRules,
  conversationScopeRules,
  instructions,
  noteScopeRules,
} from './instructions.ts';
import { builtInSkills } from './skills.ts';
import { request } from '../testing/testing.ts';

const BUDGET = 14_650;
const skill = (name: string): string =>
  builtInSkills().find((entry) => entry.name === name)?.body ?? '';

describe('catalog built at run time', () => {
  it('offers one typed function tool per operation', () => {
    const tools = workspaceTools();
    expect(tools).toHaveLength(WORKSPACE_OPERATIONS.length);
    expect(toolNamesChat().size).toBe(WORKSPACE_OPERATIONS.length);
    for (const operation of WORKSPACE_OPERATIONS)
      expect(toolNamesChat().has(`nix_${operation}`)).toBe(true);
    expect(tools.every((tool) => tool.inputSchema.type === 'object')).toBe(true);
    expect(toolNamesChat().has('nix_workspace')).toBe(false);
  });

  it('hands out fresh schemas each call', () => {
    const first = workspaceTools();
    (first[0] as { name: string }).name = 'changed';
    expect(workspaceTools()[0]?.name).not.toBe('changed');
  });
});

describe('instructions', () => {
  it('keeps the always-on rules within their byte budget', () => {
    // Subject rules belong in a built-in skill with its own triggers; raise this only on purpose.
    const rules =
      Buffer.byteLength(instructions()) -
      Buffer.byteLength(chatCatalog()) -
      Buffer.byteLength(openUiCatalog());
    expect(rules).toBeLessThanOrEqual(BUDGET);
  });

  it('keeps "track" out of the saved-structure words and builds a stated design without questions', () => {
    const text = instructions();
    expect(text).not.toMatch(/"(set up|add)", "track"/);
    expect(skill('design')).toContain('do not ask questions');
  });

  it('proposes routines with event triggers and keeps keep-vs-look and note-means-note rules', () => {
    const text = instructions();
    expect(text).not.toContain('needs a schedule trigger');
    expect(text).toContain('means nix_create_note with that content');
    // Rules and views guidance ships as built-in skills, loaded by the conversation's subject.
    expect(text).not.toContain('CreateAutomation enabled:false');
    expect(skill('jobs')).toContain('with run_action CreateAutomation enabled:false');
    expect(skill('jobs')).toContain('{type:"message_received"}');
    expect(skill('views')).toContain('never make a new container for rows that already exist');
  });

  it('tells the companion how to extract rows in bulk and convert documents and views', () => {
    const text = instructions();
    expect(text).toContain('nextSkip');
    expect(skill('views')).toContain('ONE run_action BatchRecords, up to 100 rows');
    expect(skill('views')).toContain('A table or board into a document');
  });

  it('name every structure operation in the capability sentence', () => {
    const operations = structureOperations();
    expect(operations.length).toBeGreaterThan(5);
    for (const operation of operations) expect(capabilityRules()).toContain(`nix_${operation}`);
    expect(capabilityRules()).toMatch(/nix_\w+ and nix_\w+;/);
  });

  it('keep the approval, evidence and read-hold boundaries', () => {
    const text = instructions();
    expect(text).toContain('the Nix approval card is the only permission request');
    expect(skill('views')).toContain('Review with reads only');
    expect(skill('views')).toContain('A read of lock-protected content keeps later writes held');
    expect(text).toContain('nix_replace_section');
    expect(text).toContain('You cannot administer workspaces, replace a whole note body');
    expect(text).toContain('Each user turn has a limit of 20 distinct tool calls');
    expect(text).toContain('Honor a smaller allowance in the request.');
    expect(text).toContain('call nix_search_note on it');
    expect(text).toContain('confirm the fact with nix_read_note on that note');
    expect(text).toContain('verify currentViewId with nix_read_structure');
    expect(text.endsWith(openUiCatalog())).toBe(true);
    expect(text).toContain(`Nix capabilities: ${chatCatalog()}`);
  });

  it('guides keyed upserts, reminders and view replacement', () => {
    const text = instructions();
    expect(skill('records')).toContain('make that field unique');
    expect(skill('jobs')).toContain('set its reminder property to a zoned timestamp');
    expect(skill('views')).toContain('nix_remove_view {itemId, viewId}');
    expect(skill('views')).not.toContain('SetContainerViews');
    expect(text).not.toContain('SetContainerViews');
    expect(text).not.toContain('or delete views');
  });

  it('keeps general questions out of workspace reads and respects item types', () => {
    const text = instructions();
    expect(text).toContain('Answer general questions directly without workspace tools.');
    expect(text).toContain('Use nix_read_item if the item type is unknown.');
    expect(text).toContain(
      'Use nix_read_note for notes, artifacts and supported files, never for canvases or sheets.',
    );
    const scope = noteScopeRules(request({ rootItemId: 'x', readOnly: true }));
    expect(scope).toContain('Workspace tools in this conversation are limited to rootItemId');
    expect(scope).toContain('use the tool that supports its item type');
  });

  it('guides workspace-backed drafts and comparisons without extra tool calls', () => {
    const text = instructions();
    expect(text).toContain(
      'When a successful tool result provides the item href, copy it exactly.',
    );
    expect(text).toContain(
      'Otherwise, for the current workspace use /w/{workspaceId}?item={itemId}',
    );
    expect(text).toContain('requested writing belong in the chat unless the owner asks');
    expect(text).toContain(
      'use the structured values already returned by nix_list_items or nix_read_view',
    );
    expect(text).toContain('Select relevant records by title and fields before opening bodies');
    expect(text).toContain('only for specific evidence still missing');
    expect(skill('design')).toContain('nix_build_blueprint');
    expect(skill('design')).not.toMatch(/template/i);
  });

  it('explains enabled companion jobs while preserving direct chat scope and approvals', () => {
    const text = instructions();
    const jobs = skill('capabilities');
    expect(jobs).toContain('When companion jobs are enabled in the workspace');
    expect(jobs).toContain("sending an action request in an item's companion dialog");
    expect(jobs).toContain('A job uses its selected sources and enabled abilities.');
    expect(jobs).toContain('Each approval covers the reviewed effect.');
    expect(jobs).toContain(
      'The direct chat restrictions in these instructions apply to chat tool calls.',
    );
    expect(jobs).toContain('A capability question requests an explanation.');
    expect(text).toContain('work succeeded without confirmation from Nix');
    expect(text).toContain('Never access host files, shell, network, browser or host tools.');
    expect(noteScopeRules(request({ rootItemId: 'x', readOnly: true }))).toContain(
      'readOnly is on: answer and retrieve only. Do not propose or call a mutation.',
    );
  });

  it('add the note and saved-conversation scopes only when they apply', () => {
    expect(noteScopeRules(request())).toBe('');
    expect(noteScopeRules(request({ rootItemId: 'x', readOnly: true }))).toContain(
      'readOnly is on',
    );
    expect(noteScopeRules(request({ rootItemId: 'x', readOnly: false }))).toContain(
      'readOnly is off',
    );
    expect(conversationScopeRules(request())).toBe('');
    expect(conversationScopeRules(request({ conversationItemId: 'y' }))).toContain(
      'read-only cross-workspace analysis conversation',
    );
  });
});
