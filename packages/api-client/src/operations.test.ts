import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HUMAN_ONLY,
  assertAgentAutomation,
  OPERATIONS,
  findOperations,
  isHumanOnlyForTokens,
  isHumanOnlyOperation,
  operationById,
  operationRequest,
  operationRisk,
  type OperationEntry,
} from './operations.js';

const entry = (id: string): OperationEntry => {
  const found = operationById(id);
  if (found === undefined) throw new Error(`missing ${id}`);
  return found;
};

describe('operation catalog', () => {
  it('holds every /api/v1 operation in the published contract', () => {
    const contract = JSON.parse(
      readFileSync(new URL('../../../backend/openapi/nix-api.json', import.meta.url), 'utf8'),
    ) as { paths: Record<string, Record<string, { operationId?: string }>> };
    const ids = Object.entries(contract.paths)
      .filter(([path]) => path.startsWith('/api/v1/'))
      .flatMap(([, methods]) => Object.values(methods).map((op) => op.operationId))
      .filter((id): id is string => id !== undefined)
      .sort();
    expect(OPERATIONS.map((op) => op.id).sort()).toEqual(ids);
  });

  it('finds the operation a plain request names', () => {
    const top = (query: string) => findOperations(query, 4).map((op) => op.id);
    expect(top('bookmark this note')[0]).toBe('KeepItem');
    expect(top('bookmark this message')[0]).toBe('ChangeChatFollowUp');
    expect(top('move to another workspace')[0]).toBe('MoveItem');
    expect(top('purge from trash')).toContain('PurgeItem');
    expect(findOperations('')).toEqual([]);
  });

  it('keeps credentials and the pet itself away from assistants', () => {
    const denied = OPERATIONS.filter(isHumanOnlyOperation).map((op) => op.id);
    expect(denied).toEqual(
      expect.arrayContaining(['CreateAccessToken', 'SavePetProviderKey', 'SavePetSettings']),
    );
    for (const id of [
      'GrantTenantAdmin',
      'GrantSiteOperator',
      'ApproveSitePublish',
      'SendConversation',
      'ListChatFollowUps',
      'ChangeChatFollowUp',
      'SavePreferences',
      'SetWorkspaceAgentPolicy',
      'SetWorkspacePassword',
      'RemoveWorkspacePassword',
      'UnlockWorkspace',
      'RelockWorkspace',
      'JoinWorkspace',
      'ListPetConnections',
      'DisconnectPetConnection',
      'CreatePetRun',
      'DecidePetRunProposal',
    ])
      expect(isHumanOnlyOperation(entry(id)), id).toBe(true);
    expect(isHumanOnlyOperation(entry('GetPreferences'))).toBe(false);
    expect(isHumanOnlyOperation(entry('MoveItem'))).toBe(false);
    expect(isHumanOnlyOperation(entry('KeepItem'))).toBe(false);
    // Approving a version is gated by Core and the workspace setting, not by the catalog.
    expect(isHumanOnlyOperation(entry('SetFileVersionState'))).toBe(false);
  });

  it.each(['PetCall', 'SavePetProviderKey', 'RemovePetProviderKey'])(
    'classifies %s as human-only for companions and token clients',
    (id) => {
      const operation = entry(id);
      expect(isHumanOnlyOperation(operation)).toBe(true);
      expect(isHumanOnlyForTokens(operation)).toBe(true);
    },
  );

  it('lets an assistant read lock state but never set or open a lock', () => {
    const item = '/api/v1/items/22222222-2222-4222-8222-222222222222';
    const op = (method: string, path: string): OperationEntry =>
      ({ method, path }) as OperationEntry;
    expect(isHumanOnlyOperation(op('GET', `${item}/lock`))).toBe(false);
    expect(isHumanOnlyOperation(op('PUT', `${item}/lock`))).toBe(true);
    expect(isHumanOnlyOperation(op('POST', `${item}/lock/remove`))).toBe(true);
    expect(isHumanOnlyOperation(op('POST', `${item}/unlock`))).toBe(true);
    expect(isHumanOnlyOperation(op('GET', `${item}/protection`))).toBe(true);
  });

  it('keeps deleting a workspace with people while renaming stays open', () => {
    const workspace = '/api/v1/workspaces/{workspaceId}';
    expect(isHumanOnlyOperation({ method: 'DELETE', path: workspace } as OperationEntry)).toBe(
      true,
    );
    expect(isHumanOnlyOperation({ method: 'PATCH', path: workspace } as OperationEntry)).toBe(
      false,
    );
  });

  it('keeps the shared human-only examples in step with the list', () => {
    // Core mirrors HUMAN_ONLY (PetTurnPolicy.cs) and replays this same fixture, so an entry
    // without an example, or an example the list misses, fails here or in the Core tests.
    const examples = JSON.parse(
      readFileSync(new URL('./fixtures/human-only.json', import.meta.url), 'utf8'),
    ) as { method: string; path: string }[];
    for (const { method, path } of examples)
      expect(isHumanOnlyOperation({ method, path } as OperationEntry), `${method} ${path}`).toBe(
        true,
      );
    for (const [pattern, applies] of HUMAN_ONLY)
      expect(
        examples.some(
          (example) =>
            pattern.test(example.path) && (applies === 'any' || example.method !== 'GET'),
        ),
        String(pattern),
      ).toBe(true);
  });

  it('warns about final, access and public changes, not about trashing', () => {
    expect(operationRisk(entry('PurgeItem'))).toBe('irreversible');
    expect(operationRisk(entry('DeleteItem'))).toBeUndefined();
    expect(operationRisk(entry('RemoveWorkspaceMember'))).toBe('access');
    expect(operationRisk(entry('PublishSite'))).toBe('public');
    expect(operationRisk(entry('GetBookmarks'))).toBeUndefined();
    expect(operationRisk(entry('RestoreItem'))).toBeUndefined();
    for (const id of ['CreateAutomation', 'ArchiveWorkspace', 'MoveItem'])
      expect(operationRisk(entry(id)), id).toBe('access');
    expect(operationRisk(entry('UpdateSite'))).toBe('public');
    expect(operationRisk(entry('CreatePublicLink'))).toBe('public');
    // Both undo cleanly: a link can be created again, a reference added again.
    expect(operationRisk(entry('RevokePublicLink'))).toBe('public');
    expect(operationRisk(entry('RemoveItemReference'))).toBeUndefined();
    expect(operationRisk(entry('SetFileVersionState'))).toBeUndefined();
  });

  it('leaves every plain automation operation to assistants', () => {
    for (const id of [
      'ListAutomations',
      'CreateAutomation',
      'UpdateAutomation',
      'TestAutomation',
      'DeleteAutomation',
      'ListAutomationRuns',
    ])
      expect(isHumanOnlyOperation(entry(id)), id).toBe(false);
  });

  it('builds the request from the template and refuses anything outside it', () => {
    const id = '01a18c5b-3b64-70bf-8468-b159e5454a52';
    expect(
      operationRequest(entry('MoveItem'), {
        path: { itemId: id },
        body: { parentId: null, afterId: null },
      }),
    ).toEqual({ method: 'POST', path: `/api/v1/items/${id}/move`, query: {} });
    expect(() => operationRequest(entry('MoveItem'), { path: { itemId: 'a/../b' } })).toThrow(
      /not a valid/,
    );
    // ".." would fold DELETE /sites/S/hostnames/.. into DeleteSite.
    expect(() =>
      operationRequest(entry('RemoveSiteHostname'), { path: { siteId: id, hostname: '..' } }),
    ).toThrow(/not a valid/);
    expect(
      operationRequest(entry('ListItems'), { path: { workspaceId: id }, query: { limit: 5 } }),
    ).toEqual({ method: 'GET', path: `/api/v1/workspaces/${id}/items`, query: { limit: 5 } });
    expect(() => operationRequest(entry('MoveItem'), {})).toThrow(/itemId/);
    expect(() =>
      operationRequest(entry('ListItems'), { path: { workspaceId: id }, query: { evil: 1 } }),
    ).toThrow(/no query parameter/);
    expect(() => operationRequest(entry('GetBookmarks'), { body: { anything: true } })).toThrow(
      /no request body/,
    );
  });
});

describe('assistant-managed automations', () => {
  const actions = [{ type: 'notify' }, { type: 'start_pet_run' }];
  it('only allows reviewed disabled drafts including after earlier actions', () => {
    expect(() => {
      assertAgentAutomation('CreateAutomation', { actions });
    }).toThrow(/disabled draft/);
    expect(() => {
      assertAgentAutomation('UpdateAutomation', { rule: { enabled: true, actions } });
    }).toThrow(/disabled draft/);
    expect(() => {
      assertAgentAutomation('UpdateAutomation', { rule: { enabled: false, actions } });
    }).not.toThrow();
    expect(() => {
      assertAgentAutomation('CreateAutomation', { enabled: true, actions: [{ type: 'notify' }] });
    }).not.toThrow();
  });
  it('does not forward ambiguous field names or invalid action shapes', () => {
    const draft = { actions, enabled: false };
    for (const body of [
      { rule: { ...draft, Enabled: true } },
      { rule: { enabled: true, Actions: actions } },
      { rule: draft, Rule: { actions, enabled: true } },
      { rule: { ...draft, actions: {} } },
      {},
    ]) {
      expect(() => {
        assertAgentAutomation('UpdateAutomation', body);
      }).toThrow();
    }
  });
});
