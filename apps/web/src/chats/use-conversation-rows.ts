import { conversations, pets, type AutomationRuleResponse, type ChatList } from '@nix/api-client';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useState } from 'react';
import { usePetPlanFeed } from '../panel/use-pet-plan-feed';
import { usePetRunFeed } from '../panel/use-pet-run-feed';
import { petRunRow, waiting } from '../pages/pet-activity-page';
import { useLoad, type Load } from './use-load';

export type ChatKind = 'companion' | 'chat_note' | 'group_chat' | 'thread' | 'job';

export interface ChatRow {
  readonly key: string;
  readonly kind: ChatKind;
  readonly title: string;
  /** Null for the live companion conversation, whose last activity is not recorded. */
  readonly at: string | null;
  /** The pet's name, for a companion conversation. */
  readonly who: string | null;
  readonly status: string | null;
  readonly needsYou: boolean;
  /** The routine that started a job, by name. */
  readonly routine: string | null;
  readonly open:
    | { readonly to: string }
    /** A companion conversation: `historyId` is null for the pet's current one. */
    | { readonly petId: string; readonly petName: string; readonly historyId: string | null };
}

export const kindLabels: Record<ChatKind, string> = {
  companion: 'Companion conversation',
  chat_note: 'Chat note',
  group_chat: 'Group chat',
  thread: 'Message thread',
  job: 'Pet job',
};

/** Where the companion keeps its archive: Core's worker returns at most this many. */
const HISTORY_CAP = 32;

export interface ConversationRows {
  readonly rows: readonly ChatRow[];
  /** Sources that did not load, by name; the rest of the list is still shown. */
  readonly failed: readonly string[];
  readonly offline: boolean;
  readonly loading: boolean;
  /** Plain sentences about a source that is cut off at its cap. */
  readonly cutOff: readonly string[];
  readonly canLoadMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => void;
  readonly retry: () => void;
  /** The active pet's id and name, for starting a new companion conversation. */
  readonly pet: { readonly id: string; readonly name: string } | null;
}

function failedOf(state: Load<unknown>): boolean {
  return state.status === 'error';
}

export function useConversationRows(
  workspaceId: string,
  rules: Load<readonly AutomationRuleResponse[]>,
): ConversationRows {
  const { saved } = usePetSettings();
  const profiles = saved?.settings.enabled === true ? saved.settings.profiles : [];
  const pet = profiles.find((entry) => entry.id === saved?.settings.activePetId) ?? null;
  const client = useApiClient();
  const [extra, setExtra] = useState<{ cursor: string | null; items: ChatList['items'] }>({
    cursor: null,
    items: [],
  });
  const [moreFailed, setMoreFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Every pet of the person keeps its own conversations; the companion reads an archive by pet id,
  // whichever pet is active. One pet failing leaves the others listed.
  const history = useLoad(
    `history:${workspaceId}:${profiles.map((entry) => entry.id).join(',')}`,
    (api, signal) =>
      Promise.all(
        profiles.map(async (entry) => {
          try {
            const connection = await api.execute(
              pets.runtime({ operation: 'history', workspaceId, petId: entry.id }),
              { signal },
            );
            return { pet: entry, entries: connection.history ?? [] };
          } catch {
            return { pet: entry, entries: null };
          }
        }),
      ),
  );
  const chats = useLoad(`chats:${workspaceId}`, (api, signal) =>
    api.query(conversations.chats(workspaceId), { signal, forceRefresh: true }),
  );
  const runs = usePetRunFeed('workspace', workspaceId);
  const plans = usePetPlanFeed(workspaceId);

  const routineName = (ruleId: string | null | undefined): string | null => {
    if (ruleId === null || ruleId === undefined) return null;
    const rule =
      rules.status === 'ready' ? rules.data.find((entry) => entry.id === ruleId) : undefined;
    return rule?.name ?? 'a routine';
  };

  const rows: ChatRow[] = [];
  const histories = history.state.status === 'ready' ? history.state.data : [];
  for (const { pet: owner, entries } of histories) {
    if (entries === null) continue;
    const companion = { kind: 'companion', who: owner.name, status: null, routine: null } as const;
    rows.push({
      ...companion,
      key: `companion:${owner.id}:live`,
      title: 'Current conversation',
      at: null,
      needsYou: false,
      open:
        owner.id === pet?.id
          ? { to: `/w/${workspaceId}/pet` }
          : { petId: owner.id, petName: owner.name, historyId: null },
    });
    for (const entry of entries) {
      rows.push({
        ...companion,
        key: `companion:${owner.id}:${entry.id}`,
        title: entry.title === '' ? 'Untitled conversation' : entry.title,
        at: entry.createdAt,
        needsYou: false,
        open: { petId: owner.id, petName: owner.name, historyId: entry.id },
      });
    }
  }
  const chatItems = [
    ...(chats.state.status === 'ready' ? chats.state.data.items : []),
    ...extra.items,
  ];
  for (const entry of chatItems) {
    rows.push({
      key: `${entry.kind}:${entry.itemId}`,
      kind: entry.kind,
      title: entry.title ?? 'Untitled',
      at: entry.updatedAt,
      who: null,
      status: null,
      // Core says whether a thread holds a message notification this person has not read.
      needsYou: entry.unread,
      routine: null,
      open: { to: `/w/${workspaceId}?item=${entry.itemId}` },
    });
  }
  if (runs.feed.status === 'ready' && runs.feed.data.enabled) {
    for (const run of runs.feed.data.runs) {
      const { title, status, href } = petRunRow(run);
      rows.push({
        key: `job:${run.id}`,
        kind: 'job',
        title,
        at: run.updatedAt,
        who: null,
        status,
        needsYou: waiting.has(run.status),
        routine: routineName(run.routineRuleId),
        open: { to: href },
      });
    }
  }
  if (plans.feed.status === 'ready' && plans.feed.data.enabled) {
    for (const plan of plans.feed.data.runs) {
      rows.push({
        key: `plan:${plan.id}`,
        kind: 'job',
        title: plan.brief,
        at: plan.updatedAt,
        who: null,
        status: plan.status.replaceAll('_', ' '),
        needsYou: waiting.has(plan.status),
        routine: null,
        open: { to: `/w/${workspaceId}/pet/plans/${plan.id}/review` },
      });
    }
  }
  // Needs you first; inside each group newest first, the live companion conversation (no time) on top.
  rows.sort(
    (a, b) =>
      Number(b.needsYou) - Number(a.needsYou) ||
      (a.at === null ? (b.at === null ? 0 : -1) : b.at === null ? 1 : b.at.localeCompare(a.at)),
  );

  const failed = [
    ...(failedOf(history.state) ? ['companion conversations'] : []),
    ...histories.flatMap(({ pet: owner, entries }) =>
      entries === null ? [`conversations with ${owner.name}`] : [],
    ),
    ...(failedOf(chats.state) ? ['chat notes, group chats and threads'] : []),
    ...(runs.feed.status === 'error' ? ['pet jobs'] : []),
    ...(plans.feed.status === 'error' ? ['pet plans'] : []),
    ...(moreFailed ? ['more chats'] : []),
  ];
  const nextCursor =
    extra.items.length > 0
      ? extra.cursor
      : chats.state.status === 'ready'
        ? chats.state.data.nextCursor
        : null;
  return {
    rows,
    failed,
    offline: [history.state, chats.state].some(
      (state) => state.status === 'error' && state.offline,
    ),
    loading: chats.state.status === 'loading' || runs.feed.status === 'loading',
    cutOff: [
      ...histories.flatMap(({ pet: owner, entries }) =>
        entries !== null && entries.length >= HISTORY_CAP
          ? [
              `${owner.name} keeps its ${String(HISTORY_CAP)} newest saved conversations, so older ones are not listed.`,
            ]
          : [],
      ),
    ],
    canLoadMore: nextCursor !== null,
    loadingMore,
    loadMore: () => {
      // One page at a time: a second press while one is on its way would add the page twice.
      if (nextCursor === null || loadingMore) return;
      setMoreFailed(false);
      setLoadingMore(true);
      client
        .query(conversations.chats(workspaceId, nextCursor), { forceRefresh: true })
        .then((page) => {
          setExtra((current) => ({
            cursor: page.nextCursor,
            items: [...current.items, ...page.items],
          }));
        })
        .catch(() => {
          setMoreFailed(true);
        })
        .finally(() => {
          setLoadingMore(false);
        });
    },
    retry: () => {
      // The first page is read again, so the pages after it are dropped rather than doubled.
      setExtra({ cursor: null, items: [] });
      setMoreFailed(false);
      history.reload();
      chats.reload();
      runs.retry();
      plans.retry();
    },
    pet: pet === null ? null : { id: pet.id, name: pet.name },
  };
}
