import { myDaySchema, type MyDay } from '../schemas/my-day.js';
import { hiddenItemTitlesSchema, type HiddenItemTitles } from '../schemas/hidden-item-titles.js';
import { habitTrackersSchema, type HabitTrackers } from '../schemas/habit-trackers.js';
import { itemPathSchema, type ItemPath } from '../schemas/item-path.js';
import { messageThreadSchema, type MessageThread } from '../schemas/message-thread.js';
import { appBootstrapSchema, type AppBootstrap } from '../schemas/app-bootstrap.js';
import { workspaceOpenSchema, type WorkspaceOpen } from '../schemas/workspace-open.js';
import { defineQuery, type QueryEndpoint } from '../endpoints.js';
import { itemOpenSchema, type ItemOpen } from '../schemas/item-open.js';
import { cursorPageSchema, type CursorPage } from '../schemas/pagination.js';
import { itemSchema, type Item } from '../schemas/item.js';

/** A permission-bearing snapshot is shared only while its network request is pending. */
export function openItem(itemId: string): QueryEndpoint<ItemOpen> {
  return defineQuery<ItemOpen>({
    operation: 'navigation.openItem',
    path: `/api/v1/items/${itemId}/open`,
    schema: itemOpenSchema.refine(
      (value) => value.item.id === itemId,
      'Unexpected item in response.',
    ),
    cacheKey: ['items', itemId, 'open'],
    retain: false,
  });
}

/** Continue a server-supplied first page through the existing ListItems operation. */
export function itemPage(
  workspaceId: string,
  parentId: string | null,
  cursor: string,
): QueryEndpoint<CursorPage<Item>> {
  return defineQuery<CursorPage<Item>>({
    operation: 'navigation.itemPage',
    path: `/api/v1/workspaces/${workspaceId}/items`,
    query: { parentId: parentId ?? undefined, cursor, limit: 200 },
    schema: cursorPageSchema(itemSchema),
    retain: false,
  });
}

export function openWorkspace(workspaceId: string): QueryEndpoint<WorkspaceOpen> {
  return defineQuery<WorkspaceOpen>({
    operation: 'navigation.openWorkspace',
    path: `/api/v1/workspaces/${workspaceId}/open`,
    cacheKey: ['workspaces', workspaceId, 'open'],
    retain: false,
    schema: workspaceOpenSchema.refine(
      (answer) => answer.workspace.id === workspaceId,
      'Unexpected workspace.',
    ),
  });
}

export function bootstrap(workspaceId?: string): QueryEndpoint<AppBootstrap> {
  return defineQuery<AppBootstrap>({
    operation: 'navigation.bootstrap',
    path: '/api/v1/me/bootstrap',
    query: { workspaceId },
    schema: appBootstrapSchema.refine(
      (answer) => !answer.initialWorkspace || answer.initialWorkspace.workspace.id === workspaceId,
      'Incorrect workspace.',
    ),
    cacheKey: ['me', 'bootstrap', workspaceId ?? ''],
    retain: false,
  });
}

export function messageThread(itemId: string): QueryEndpoint<MessageThread> {
  return defineQuery<MessageThread>({
    operation: 'navigation.messageThread',
    path: `/api/v1/items/${itemId}/thread`,
    schema: messageThreadSchema.refine(
      (value) => value.selectedId === itemId,
      'Unexpected message thread.',
    ),
    cacheKey: ['items', itemId, 'thread'],
    retain: false,
  });
}

export function itemPath(
  workspaceId: string,
  itemId: string,
  cursor?: string,
): QueryEndpoint<ItemPath> {
  return defineQuery<ItemPath>({
    operation: 'navigation.itemPath',
    path: `/api/v1/items/${itemId}/path`,
    query: { cursor },
    schema: itemPathSchema.refine(
      (value) => value.path.at(-1)?.id === itemId && value.workspaceId === workspaceId,
      'Unexpected tree target.',
    ),
    cacheKey: ['workspaces', workspaceId, 'items', itemId, 'path', cursor ?? ''],
    retain: false,
  });
}

export function habitTrackers(
  workspaceId: string,
  ids: readonly string[],
  from: string,
  to: string,
): QueryEndpoint<HabitTrackers> {
  const selected = ids.join(',');
  return defineQuery<HabitTrackers>({
    operation: 'navigation.habitTrackers',
    path: `/api/v1/workspaces/${workspaceId}/habits`,
    query: { ids: selected, from, to },
    cacheKey: ['workspaces', workspaceId, 'habits', selected, from, to],
    retain: false,
    schema: habitTrackersSchema.refine(
      ({ entries }) =>
        entries.length === ids.length &&
        entries.every(({ habitId, tracker }, i) => {
          if (habitId !== ids[i]) return false;
          if (!tracker) return true;
          return (
            tracker.occurrences?.[0]?.date === from &&
            tracker.occurrences.at(-1)?.date === to &&
            tracker.checkIns.every((row) => row.occurredOn >= from && row.occurredOn <= to)
          );
        }),
      'Unexpected tracker order or range.',
    ),
  });
}

export function hiddenItemTitles(
  workspaceId: string,
  ids: readonly string[],
): QueryEndpoint<HiddenItemTitles> {
  const selected = ids.join(',');
  return defineQuery<HiddenItemTitles>({
    operation: 'navigation.hiddenItemTitles',
    path: `/api/v1/workspaces/${workspaceId}/hidden-item-titles`,
    query: { ids: selected },
    cacheKey: ['workspaces', workspaceId, 'hidden-item-titles', selected],
    retain: false,
    schema: hiddenItemTitlesSchema.refine(
      ({ entries }) =>
        entries.length === ids.length &&
        entries.every((entry, i) => entry.id === ids[i]?.toLowerCase()),
      'Unexpected hidden items.',
    ),
  });
}

export { changeFrames } from './change-frames.js';

type DaySection = MyDay['unavailable'][number]['widget'];

export function myDay(
  workspaceId: string,
  date: string,
  timeZone: string,
  widgets: readonly DaySection[],
): QueryEndpoint<MyDay> {
  const sections = [...new Set(widgets)].sort().join(',');
  return defineQuery<MyDay>({
    operation: 'navigation.myDay',
    path: `/api/v1/workspaces/${workspaceId}/my-day`,
    query: { date, timeZone, widgets: sections },
    cacheKey: ['workspaces', workspaceId, 'my-day', date, timeZone, sections],
    retain: false,
    schema: myDaySchema.refine((answer) => {
      if (
        answer.workspaceId !== workspaceId ||
        answer.date !== date ||
        answer.timeZone !== timeZone
      )
        return false;
      const unavailable = answer.unavailable.map((failure) => failure.widget);
      if (new Set(unavailable).size !== unavailable.length) return false;
      return (['tasks', 'habits', 'upcoming', 'schedule'] as const).every(
        (kind) =>
          Number(answer[kind] !== null) + Number(unavailable.includes(kind)) ===
          Number(widgets.includes(kind)),
      );
    }, 'Wrong day or missing widget.'),
  });
}
