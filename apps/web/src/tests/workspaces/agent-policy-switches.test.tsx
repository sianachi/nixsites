import { createNixClient } from '@nix/api-client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { STUB_WORKSPACE } from '@nix/web-foundation/testing/api-stub';
import { SharingSwitches } from '@nix/web-workspaces/workspaces/settings/sharing-switches';

const updated = vi.fn();
vi.mock('@nix/web-workspaces/workspaces/workspace-context', () => ({
  useWorkspace: () => ({
    workspace: { ...STUB_WORKSPACE, canRename: true, agentsMayApprove: true },
    workspaceUpdated: updated,
  }),
}));

describe('agent policy switches', () => {
  it('sends one switch at a time to the agent policy route, leaving the other alone', async () => {
    const requests: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : input.toString();
        requests.push({
          url,
          body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown,
        });
        return Promise.resolve(
          Response.json({ ...STUB_WORKSPACE, agentsMayCreatePublicLinks: true }),
        );
      }),
    );
    const client = createNixClient({
      baseUrl: 'http://localhost',
      tokens: {
        getAccessToken: () => Promise.resolve('token'),
        refreshAccessToken: () => Promise.resolve(null),
      },
    });
    render(
      <ApiClientOverrideProvider client={client}>
        <SharingSwitches />
      </ApiClientOverrideProvider>,
    );

    expect(
      screen.getByRole('checkbox', { name: 'Agents may approve file versions' }),
    ).toBeChecked();
    const links = screen.getByRole('checkbox', { name: 'Agents may create public links' });
    expect(links).not.toBeChecked();

    await userEvent.click(links);
    await waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]?.url).toContain(`/workspaces/${STUB_WORKSPACE.id}/agent-policy`);
    expect(requests[0]?.body).toEqual({
      agentsMayApprove: null,
      agentsMayCreatePublicLinks: true,
      agentsAddressPets: null,
      petsReadWeb: null,
    });
    await waitFor(() => {
      expect(updated).toHaveBeenCalled();
    });
  });

  it('sets "agents may address companions" alone, off by default', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null'));
        return Promise.resolve(Response.json({ ...STUB_WORKSPACE, agentsAddressPets: 'ask' }));
      }),
    );
    const client = createNixClient({
      baseUrl: 'http://localhost',
      tokens: {
        getAccessToken: () => Promise.resolve('token'),
        refreshAccessToken: () => Promise.resolve(null),
      },
    });
    render(
      <ApiClientOverrideProvider client={client}>
        <SharingSwitches />
      </ApiClientOverrideProvider>,
    );
    const select = screen.getByRole('combobox', { name: 'Agents may address companions' });
    expect(select).toHaveValue('off');
    await userEvent.selectOptions(select, 'ask');
    await waitFor(() => {
      expect(bodies).toEqual([
        {
          agentsMayApprove: null,
          agentsMayCreatePublicLinks: null,
          agentsAddressPets: 'ask',
          petsReadWeb: null,
        },
      ]);
    });
  });

  it('sets "companions may read the web" alone, off by default', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null'));
        return Promise.resolve(Response.json({ ...STUB_WORKSPACE, petsReadWeb: 'on' }));
      }),
    );
    const client = createNixClient({
      baseUrl: 'http://localhost',
      tokens: {
        getAccessToken: () => Promise.resolve('token'),
        refreshAccessToken: () => Promise.resolve(null),
      },
    });
    render(
      <ApiClientOverrideProvider client={client}>
        <SharingSwitches />
      </ApiClientOverrideProvider>,
    );
    const select = screen.getByRole('combobox', { name: 'Companions may read the web' });
    expect(select).toHaveValue('off');
    await userEvent.selectOptions(select, 'on');
    await waitFor(() => {
      expect(bodies).toEqual([
        {
          agentsMayApprove: null,
          agentsMayCreatePublicLinks: null,
          agentsAddressPets: null,
          petsReadWeb: 'on',
        },
      ]);
    });
  });
});
