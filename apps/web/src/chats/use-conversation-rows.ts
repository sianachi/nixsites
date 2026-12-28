import {
  conversations,
  isNixApiError,
  pets,
  type AutomationRuleResponse,
  type PetProfile,
} from '@nix/api-client';
import {
  cacheKeysOverlap,
  useCacheInvalidation,
} from '@nix/web-platform/api/use-cache-invalidation';
import { usePetSettings } from '@nix/web-platform/api/use-pet-settings';
import { useState } from 'react';
import { usePetPlanFeed } from '../panel/use-pet-plan-feed';
import { usePetRunFeed } from '../panel/use-pet-run-feed';
import { petRunRow, waiting } from '../pages/pet-activity-page';
import { useLoad, type Load } from './use-load';
import { groupFaces, type GroupFace } from './chat-details';

export type ChatKind = 'direct' | 'companion' | 'chat_note' | 'group_chat' | 'thread' | 'job';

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
  readonly appearance?: PetProfile['appearance'] | undefined;
  readonly personId?: string;
  readonly faces?: readonly GroupFace[];
  readonly unreadCount?: number;
  readonly draft?: string;
  readonly selected?: boolean;
  /** The routine that started a job, by name. */
  readonly routine: string | null;
  readonly open:
    | { readonly to: string }
    /** A companion conversation: `historyId` is null for the pet's current one. */
    | { readonly petId: string; readonly petName: string; readonly historyId: string | null };
}

export const kindLabels: Record<ChatKind, string> = {
  direct: 'Direct message',
  companion: 'AI conversation',
  chat_note: 'Chat note',
  group_chat: 'Group chat',
  thread: 'Message thread',
  job: 'Pet job',
};

/** Where the companion keeps its archive: Core's worker returns at most this many. */
const HISTORY_CAP = 32;

export interface ConversationRows {
  readonly rows: readonly ChatRow[];
  readonly connectedPetIds: readonly string[];
  /** Sources that did not load, by name; the rest of the list is still shown. */
  readonly failed: readonly string[];
  readonly loading: boolean;
  /** Plain sentences about a source that is cut off at its cap. */
  readonly cutOff: readonly string[];
  readonly canLoadMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => void;
  readonly refresh: () => void;
  readonly retry: () => void;
  /** The active pet, only when its provider is connected and ready for a new conversation. */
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
  const [visiblePages, setVisiblePages] = useState(1);

  // Every pet of the person keeps its own conversations; the companion reads an archive by pet id,
  // whichever pet is active. One pet failing leaves the others listed.
  const history = useLoad(
    `history:${workspaceId}:${profiles.map((entry) => `${entry.id}:${entry.provider}`).join(',')}`,
    (api, signal) =>
      Promise.all(
        profiles.map(async (entry) => {
          try {
            const connection = await api.execute(
              pets.runtime({ operation: 'history', workspaceId, petId: entry.id }),
              { signal },
            );
            return {
              pet: entry,
              entries: connection.history ?? [],
              connected: connection.status === 'connected',
            };
          } catch (error) {
            // A missing provider key is shown in the live pet pane, not as a broken conversation list.
            const needsKey = isNixApiError(error) && error.code === 'pets.no_provider_key';
            return { pet: entry, entries: needsKey ? [] : null, connected: false };
          }
        }),
      ),
  );
  useCacheInvalidation(
    (prefix) => cacheKeysOverlap(prefix, ['me', 'pets', 'providers']),
    history.reload,
  );
  const chats = useLoad(
    `chats:${workspaceId}`,
    async (api, signal) => {
      // Refresh every page on screen. A previously opened group can disappear from any page.
      const options = { signal, forceRefresh: true };
      const first = await api.query(conversations.chats(workspaceId), options);
      const items = [...first.items];
      let nextCursor = first.nextCursor;
      let loaded = 1;
      while (loaded < visiblePages && nextCursor) {
        try {
          const page = await api.query(conversations.chats(workspaceId, nextCursor), options);
          items.push(...page.items);
          nextCursor = page.nextCursor;
          loaded++;
        } catch (error) {
          if (signal.aborted) throw error;
          return { items, nextCursor, loaded, moreFailed: true };
        }
      }
      return { items, nextCursor, loaded, moreFailed: false };
    },
    { keepOnDisconnect: true },
  );
  useCacheInvalidation(
    (prefix) => cacheKeysOverlap(prefix, ['conversations', 'chats', workspaceId]),
    chats.reload,
  );
  // A new group is saved while the list stays mounted under its dialog.
  useCacheInvalidation(
    (prefix) => cacheKeysOverlap(prefix, ['workspaces', workspaceId, 'items']),
    () => {
      setVisiblePages(1);
      chats.reload();
    },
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
  // An archive outage must not take away the way to open the live pet.
  for (const owner of profiles) {
    const entries = histories.find((result) => result.pet.id === owner.id)?.entries ?? [];
    const companion = { kind: 'companion', who: owner.name, status: null, routine: null } as const;
    rows.push({
      ...companion,
      key: `companion:${owner.id}:live`,
      title: owner.name,
      appearance: owner.appearance,
      status: 'Current conversation',
      at: null,
      needsYou: false,
      open:
        owner.id === pet?.id
          ? { to: `/w/${workspaceId}/chats?pet=1` }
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
  const list = chats.state.status === 'ready' ? chats.state.data : null;
  const chatItems = list?.items ?? [];
  const seen = new Set<string>();
  for (const entry of chatItems) {
    if (seen.has(entry.itemId)) continue;
    seen.add(entry.itemId);
    const people = entry.participants?.people ?? [];
    const names = [...people, ...(entry.participants?.pets ?? [])].map((member) => member.name);
    rows.push({
      key: `${entry.kind}:${entry.itemId}`,
      kind: entry.kind,
      title: entry.title ?? 'Untitled',
      at: entry.updatedAt,
      who: null,
      faces: groupFaces(entry.participants, profiles),
      status: names.length ? names.join(', ') : null,
      // Core says whether a group or thread holds a message notification this person has not read.
      needsYou: entry.unread,
      routine: null,
      open: {
        to:
          entry.kind === 'group_chat'
            ? `/w/${workspaceId}/chats?group=${entry.itemId}`
            : `/w/${workspaceId}?item=${entry.itemId}`,
      },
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
  const failed = [
    ...(failedOf(history.state) ? ['AI conversations'] : []),
    ...histories.flatMap(({ pet: owner, entries }) =>
      entries === null ? [`conversations with ${owner.name}`] : [],
    ),
    ...(failedOf(chats.state) ? ['chat notes, group chats and threads'] : []),
    ...(runs.feed.status === 'error' ? ['pet jobs'] : []),
    ...(plans.feed.status === 'error' ? ['pet plans'] : []),
    ...(list?.moreFailed ? ['more chats'] : []),
  ];
  const nextCursor = list?.nextCursor ?? null;
  const loadingMore = !!list && !list.moreFailed && !!nextCursor && list.loaded < visiblePages;
  return {
    rows,
    connectedPetIds: histories.filter((row) => row.connected).map((row) => row.pet.id),
    failed,
    loading:
      chats.state.status === 'loading' ||
      runs.feed.status === 'loading' ||
      history.state.status === 'loading',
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
      if (!list || nextCursor === null || loadingMore) return;
      setVisiblePages(list.loaded + 1);
      chats.reload();
    },
    refresh: chats.reload,
    retry: () => {
      // The first page is read again, so the pages after it are dropped rather than doubled.
      setVisiblePages(1);
      history.reload();
      chats.reload();
      runs.retry();
      plans.retry();
    },
    pet:
      pet && histories.some((row) => row.pet.id === pet.id && row.connected)
        ? { id: pet.id, name: pet.name }
        : null,
  };
}
