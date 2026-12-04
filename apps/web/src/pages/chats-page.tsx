import { automations } from '@nix/api-client';
import { Segmented, Text } from '@nix/ui';
import type { ReactElement } from 'react';
import { useSearchParams } from 'react-router';
import { paneScroller } from '@nix/web-foundation/layout/regions';
import { useWorkspace } from '@nix/web-workspaces/workspaces/workspace-context';
import { AutomationsTab } from '../chats/automations-tab';
import { ConversationsTab, type KindFilter } from '../chats/conversations-tab';
import { useConversationRows } from '../chats/use-conversation-rows';
import { useLoad } from '../chats/use-load';

type Tab = 'conversations' | 'automations';

const kinds = new Set<string>(['companion', 'chat_note', 'group_chat', 'thread', 'job']);

export function ChatsPage(): ReactElement {
  const { workspaceId } = useWorkspace();
  return <Chats key={workspaceId} workspaceId={workspaceId} />;
}

function Chats({ workspaceId }: { readonly workspaceId: string }): ReactElement {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'automations' ? 'automations' : 'conversations';
  const kindParam = params.get('kind') ?? '';
  const kind: KindFilter = kinds.has(kindParam) ? (kindParam as KindFilter) : 'all';
  const query = params.get('q') ?? '';
  const rules = useLoad(`rules:${workspaceId}`, async (client, signal) => {
    const { items } = await client.query(automations.list(workspaceId), {
      signal,
      forceRefresh: true,
    });
    return items;
  });
  const data = useConversationRows(workspaceId, rules.state);

  // Each filter lives in the address so a reload or a shared link shows the same list.
  function change(key: string, value: string, fallback: string): void {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value === fallback) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  }

  return (
    <div className={`${paneScroller} flex flex-col gap-4 p-3 sm:p-4`}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Text variant="h3" as="h1">
          Chats
        </Text>
        <Segmented
          label="Show"
          options={[
            { value: 'conversations', label: 'Conversations' },
            { value: 'automations', label: 'Automations' },
          ]}
          value={tab}
          onChange={(next) => {
            change('tab', next, 'conversations');
          }}
        />
      </div>
      {tab === 'conversations' ? (
        <ConversationsTab
          workspaceId={workspaceId}
          data={data}
          kind={kind}
          query={query}
          onKind={(next) => {
            change('kind', next, 'all');
          }}
          onQuery={(next) => {
            change('q', next, '');
          }}
        />
      ) : (
        <AutomationsTab workspaceId={workspaceId} rules={rules} />
      )}
    </div>
  );
}
