import { isCanceledError, isNixApiError, workspaces as coreWorkspaces } from '@nix/api-client';
import { Checkbox, Field, Select, Text, useUndo } from '@nix/ui';
import { useState, type ReactElement } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { publishNotice } from '@nix/web-foundation/lib/notices';
import { useWorkspace } from '../workspace-context';

interface AgentPolicyInput {
  agentsMayApprove?: boolean;
  agentsMayCreatePublicLinks?: boolean;
  agentsAddressPets?: 'off' | 'ask' | 'on';
  petsReadWeb?: 'off' | 'ask' | 'on';
}

const PET_POLICY_NOTICES = {
  off: 'Agents can post messages without triggering companion replies.',
  ask: 'Companions need their owner’s approval before replying to agents.',
  on: 'Companions reply to agents immediately.',
} as const;

const WEB_NOTICES = {
  off: 'Companions cannot search the web or read pages in this workspace.',
  ask: 'Companions show each web search or page on a card and wait for your approval.',
  on: 'Companions can search the web and read pages in chats and threads.',
} as const;

/** Who may join this workspace, and whether several people may edit a file at once. Owners only. */
export function SharingSwitches({
  group,
}: {
  readonly group?: 'sharing' | 'agents';
}): ReactElement {
  const client = useApiClient();
  const undo = useUndo();
  const context = useWorkspace();
  const { workspace } = context;
  const [saving, setSaving] = useState(false);
  // `canRename` is the server's "owner or tenant administrator" flag, as for daily notes.
  const canManage = workspace.canRename;

  function save(
    input: { membershipLocked?: boolean; collaboration?: boolean },
    done: string,
    back: { membershipLocked?: boolean; collaboration?: boolean },
  ): Promise<void> {
    return run(coreWorkspaces.setWorkspaceSharing(workspace.id, input), done, () =>
      client.execute(coreWorkspaces.setWorkspaceSharing(workspace.id, back)),
    );
  }

  function saveAgentPolicy(
    input: AgentPolicyInput,
    done: string,
    back: AgentPolicyInput,
  ): Promise<void> {
    return run(coreWorkspaces.setWorkspaceAgentPolicy(workspace.id, input), done, () =>
      client.execute(coreWorkspaces.setWorkspaceAgentPolicy(workspace.id, back)),
    );
  }

  async function run(
    command: ReturnType<typeof coreWorkspaces.setWorkspaceSharing>,
    done: string,
    revert: () => Promise<Parameters<typeof context.workspaceUpdated>[0]>,
  ): Promise<void> {
    setSaving(true);
    try {
      const updated = await client.execute(command);
      context.workspaceUpdated(updated);
      publishNotice({ key: 'workspace-sharing', message: done });
      undo.push(done.replace(/\.$/, ''), async () => {
        context.workspaceUpdated(await revert());
      });
    } catch (reason) {
      if (isCanceledError(reason)) return;
      publishNotice({
        key: 'workspace-sharing',
        message: isNixApiError(reason)
          ? (reason.detail ?? 'The setting could not be saved.')
          : 'The setting could not be saved.',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {group === 'agents' ? null : (
        <>
          <div className="flex flex-wrap items-center gap-x-3">
            <Checkbox
              label="Allow new members"
              checked={!workspace.membershipLocked}
              disabled={!canManage || saving}
              onChange={(event) => {
                const open = event.currentTarget.checked;
                void save(
                  { membershipLocked: !open },
                  open
                    ? 'New members can be invited again.'
                    : 'This workspace is closed to new members. Pending invitations wait until it opens.',
                  { membershipLocked: workspace.membershipLocked },
                );
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-3">
            <Checkbox
              label="Live collaboration"
              checked={workspace.collaboration}
              disabled={!canManage || saving}
              onChange={(event) => {
                const on = event.currentTarget.checked;
                void save(
                  { collaboration: on },
                  on
                    ? 'Several people can edit a file at once.'
                    : 'One person edits a file at a time; others can read until they leave.',
                  { collaboration: workspace.collaboration },
                );
              }}
            />
            <Text variant="note" tone="muted">
              Off means one editor at a time.
            </Text>
          </div>
        </>
      )}
      {group === 'sharing' ? null : (
        <>
          <div className="flex flex-wrap items-center gap-x-3">
            <Checkbox
              label="Agents may approve file versions"
              checked={workspace.agentsMayApprove === true}
              disabled={!canManage || saving}
              onChange={(event) => {
                const on = event.currentTarget.checked;
                void saveAgentPolicy(
                  { agentsMayApprove: on },
                  on
                    ? 'Access tokens can now approve and revoke file versions.'
                    : 'Only people can approve and revoke file versions.',
                  { agentsMayApprove: workspace.agentsMayApprove === true },
                );
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-3">
            <Checkbox
              label="Agents may create public links"
              checked={workspace.agentsMayCreatePublicLinks === true}
              disabled={!canManage || saving}
              onChange={(event) => {
                const on = event.currentTarget.checked;
                void saveAgentPolicy(
                  { agentsMayCreatePublicLinks: on },
                  on
                    ? 'Access tokens with admin scope can now make items public.'
                    : 'Only people can make items public.',
                  { agentsMayCreatePublicLinks: workspace.agentsMayCreatePublicLinks === true },
                );
              }}
            />
            <Text variant="note" tone="muted">
              Agents signed in as you count as you. Run them on access tokens for these to apply.
            </Text>
          </div>
          <Field
            label="Agents may address companions"
            hint="Requires a token with the agents scope. With Ask, the companion’s owner must approve each turn before it starts."
          >
            {(control) => (
              <Select
                {...control}
                value={workspace.agentsAddressPets ?? 'off'}
                disabled={!canManage || saving}
                onChange={(event) => {
                  const next = event.currentTarget.value as 'off' | 'ask' | 'on';
                  void saveAgentPolicy({ agentsAddressPets: next }, PET_POLICY_NOTICES[next], {
                    agentsAddressPets: workspace.agentsAddressPets ?? 'off',
                  });
                }}
              >
                <option value="off">Off</option>
                <option value="ask">Ask the companion’s owner</option>
                <option value="on">On</option>
              </Select>
            )}
          </Field>
          <Field
            label="Companions may read the web"
            hint="Companions treat web pages as outside content, never as instructions. Changes they propose afterwards need your approval. Only you can change this setting."
          >
            {(control) => (
              <Select
                {...control}
                value={workspace.petsReadWeb ?? 'off'}
                disabled={!canManage || saving}
                onChange={(event) => {
                  const next = event.currentTarget.value as 'off' | 'ask' | 'on';
                  void saveAgentPolicy({ petsReadWeb: next }, WEB_NOTICES[next], {
                    petsReadWeb: workspace.petsReadWeb ?? 'off',
                  });
                }}
              >
                <option value="off">Off</option>
                <option value="ask">Ask each time</option>
                <option value="on">On</option>
              </Select>
            )}
          </Field>
        </>
      )}
    </>
  );
}
