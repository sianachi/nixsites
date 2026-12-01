import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_OPERATIONS } from '@nix/structure-spec';
import { TOOL_EXAMPLES } from '@nix/structure-spec/testing';
import { describe, expect, it, vi } from 'vitest';
import type { CompanionConfig } from '../core/config.ts';
import { flattenToolCall, validateToolArguments } from './flatten.ts';
import { createWorkspacePlanRpc, workspacePlanCapabilities } from './plan-workspace.ts';

describe('workspace plan catalog', () => {
  it('offers every current native operation through the existing typed schema', () => {
    const capabilities = workspacePlanCapabilities();
    expect(capabilities.map((entry) => entry.name).sort()).toEqual(
      WORKSPACE_OPERATIONS.map((operation) => `workspace.${operation}`).sort(),
    );
    for (const operation of WORKSPACE_OPERATIONS) {
      const offered = capabilities.find((entry) => entry.name === `workspace.${operation}`);
      expect(offered?.inputSchema).toBeDefined();
      const flat = flattenToolCall(`nix_${operation}`, TOOL_EXAMPLES[operation]);
      expect(flat.reason, operation).toBe('');
      expect(validateToolArguments(flat.flat ?? ''), operation).toBe('');
    }
  });

  it('keeps the fixed Core registry equal to the native operation catalog', () => {
    const source = readFileSync(
      new URL(
        '../../../../backend/src/Nix.Api/Features/PetRuns/PetWorkspaceToolCapability.cs',
        import.meta.url,
      ),
      'utf8',
    );
    const names = [...source.matchAll(/"(workspace\.[a-z_]+)"/g)].map((match) => match[1]);
    expect([...new Set(names)].sort()).toEqual(
      WORKSPACE_OPERATIONS.map((operation) => `workspace.${operation}`).sort(),
    );
  });
});

describe('a server-run plan step', () => {
  it('asks Core to bind only the headers its dispatch accepts', async () => {
    const issued: Record<string, string>[] = [];
    const fetchStub: typeof fetch = (_url, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        headers?: Record<string, string>;
      };
      if (body.headers !== undefined) issued.push(body.headers);
      return Promise.resolve(new Response('{}', { status: 422 }));
    };
    const rpc = createWorkspacePlanRpc(
      {
        apiUrl: 'http://core.test',
        collabUrl: 'http://collab.test',
        internalSecret: 'secret',
        dataDir: mkdtempSync(join(tmpdir(), 'nix-plan-')),
      } as CompanionConfig,
      fetchStub,
    );
    const actor = {
      tenantId: randomUUID(),
      principalId: randomUUID(),
      workspaceId: randomUUID(),
    };
    const session = { ...actor, token: 'token', timeZone: 'Etc/UTC', lockedRead: false };
    const prepared = (await rpc({
      kind: 'prepare_flat',
      ...session,
      arguments: JSON.stringify({
        itemId: '',
        markdown: 'Body',
        operation: 'create_note',
        parentId: '',
        propertiesJson: '',
        query: '',
        specJson: '',
        title: 'A note',
      }),
    })) as { prepared: { arguments: string } };
    await rpc({
      kind: 'execute',
      ...session,
      prepared: prepared.prepared,
      binding: {
        runId: randomUUID(),
        planId: randomUUID(),
        planVersion: 1,
        reviewDigest: 'digest',
        stepId: randomUUID(),
        claimId: randomUUID(),
        executionId: randomUUID(),
        frozenArgumentsHash: createHash('sha256').update(prepared.prepared.arguments).digest('hex'),
      },
    });
    await vi.waitFor(() => {
      expect(issued).toHaveLength(1);
    });
    // The HTTP client's own accept and user-agent made Core refuse every server-run write.
    expect(Object.keys(issued[0] ?? {}).sort()).toEqual([
      'content-type',
      'x-nix-pet-item-revisions',
    ]);
  });
});
