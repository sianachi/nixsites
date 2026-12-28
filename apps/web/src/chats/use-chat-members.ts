import { principal, workspaces } from '@nix/api-client';
import { useLoad, type Load } from './use-load';

export interface ChatMember {
  readonly id: string;
  readonly name: string;
}

/** Direct messages and groups use the same signed-in workspace directory. */
export function useChatMembers(
  workspace: string,
  query: string,
): {
  readonly state: Load<readonly ChatMember[]>;
  readonly reload: () => void;
} {
  const search = query.trim();
  return useLoad<readonly ChatMember[]>(`members:${workspace}:${search}`, async (api, signal) => {
    const [me, people] = await Promise.all([
      api.query(principal.currentPrincipal(), { signal }),
      api.query(workspaces.listAssignablePrincipalsPage(workspace, { query: search, limit: 100 }), {
        signal,
      }),
    ]);
    return people.items
      .filter((person) => person.kind === 'user' && person.principalId !== me.id)
      .map((person) => ({ id: person.principalId, name: person.displayName }));
  });
}
