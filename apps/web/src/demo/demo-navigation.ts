import { z } from 'zod';

type Json = Record<string, unknown>;

export interface DemoItem {
  readonly id: string;
  parentId: string | null;
  readonly type: string;
  title: string;
  seq: number;
  properties: Json;
  updatedAt: string;
  createdAt?: string;
}

function ancestors(items: readonly DemoItem[], id: string): DemoItem[] {
  const path: DemoItem[] = [];
  const seen = new Set<string>();
  let row = items.find((item) => item.id === id);
  while (row && !seen.has(row.id)) {
    path.push(row);
    seen.add(row.id);
    const parent: string | null = row.parentId;
    row = items.find((item) => item.id === parent);
  }
  return path;
}

export function demoPath(
  workspaceId: string,
  items: readonly DemoItem[],
  id: string,
  toNode: (item: DemoItem) => Json,
  cursor: string | null,
): Json | null {
  const chain = ancestors(items, id);
  const start = Number(cursor);
  if (!chain.length || !Number.isSafeInteger(start) || start < 0) return null;
  const path = chain.slice(0, 32).reverse();
  const parents = new Set(path.map((row) => row.parentId));
  const siblings = items.filter((row) => row.parentId && parents.has(row.parentId));
  const end = start + 400;
  return {
    workspaceId,
    path: path.map(toNode),
    truncated: chain.length > path.length,
    siblings: siblings.slice(start, end).map(toNode),
    nextCursor: end < siblings.length ? String(end) : null,
  };
}

export function demoThread(
  items: readonly DemoItem[],
  id: string,
  toItem: (item: DemoItem) => Json,
  turns: (messageId: string) => readonly Json[],
): Json | null {
  const chain = ancestors(items, id);
  if (chain[0]?.type !== 'message') return null;
  let root = chain[0];
  for (const parent of chain.slice(1)) {
    if (parent.type !== 'message') break;
    root = parent;
  }
  const members = new Set([root.id]);
  for (const parentId of members) {
    for (const row of items) {
      if (row.parentId === parentId && row.type === 'message') members.add(row.id);
    }
  }
  const replies = items
    .filter((row) => row.id !== root.id && members.has(row.id))
    .sort((a, b) => (a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt));
  return {
    selectedId: id,
    turns: [root, ...replies.slice(-300)].flatMap(({ id: messageId }) => {
      const pets = turns(messageId);
      return pets.length === 0 ? [] : [{ messageId, pets }];
    }),
    root: toItem(root),
    older: replies.length > 300,
    replies: replies.slice(-300).map((entry) => ({
      id: entry.id,
      createdAt: entry.createdAt ?? entry.updatedAt,
      message: entry.properties.$message,
    })),
  };
}

export function demoDay(
  workspaceId: string,
  items: readonly DemoItem[],
  habitIds: readonly string[],
  query: URLSearchParams,
  calendar: (from: string, to: string) => Json,
): Json {
  const date = query.get('date') ?? '';
  const widgets = query.get('widgets')?.split(',') ?? [];
  const last = new Date(Date.parse(date) + 7 * 86_400_000).toISOString().slice(0, 10);
  const list = (kind: 'tasks' | 'habits' | 'upcoming') => {
    if (!widgets.includes(kind)) return null;
    const matches = items.filter((row) => {
      if (kind === 'habits') return habitIds.includes(row.id);
      const due = row.properties.due_date;
      if (
        typeof due !== 'string' ||
        row.properties.completion === true ||
        row.properties.done === true
      )
        return false;
      const day = due.slice(0, 10);
      return kind === 'tasks' ? day <= date : day > date && day <= last;
    });
    if (kind !== 'habits')
      matches.sort((a, b) =>
        String(a.properties.due_date).localeCompare(String(b.properties.due_date)),
      );
    return {
      workspaceId,
      today: date,
      limit: 500,
      truncated: matches.length > 500,
      groupBy: null,
      groups: [],
      results: matches.slice(0, 500).map((row) => ({
        id: row.id,
        workspaceId,
        containerId: row.parentId,
        containerTitle: items.find((parent) => parent.id === row.parentId)?.title ?? null,
        title: row.title,
        type: row.type,
        properties: row.properties,
        group: null,
      })),
    };
  };
  return {
    workspaceId,
    date,
    timeZone: query.get('timeZone'),
    unavailable: [],
    tasks: list('tasks'),
    upcoming: list('upcoming'),
    habits: list('habits'),
    schedule: widgets.includes('schedule') ? calendar(date, date) : null,
  };
}

const subscriptions = z.object({
  comments: z.array(z.object({ itemId: z.string(), revision: z.number() })),
});

/** The demo is local to one tab. Keep its subscription alive until the reader leaves. */
export function demoChanges(
  body: unknown,
  signal: AbortSignal | null | undefined,
  revision: () => number,
): Response {
  const { comments } = subscriptions.parse(body);
  let timer: ReturnType<typeof setInterval> | undefined;
  let abort: (() => void) | undefined;
  function dispose(): void {
    clearInterval(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal?.aborted) {
        controller.close();
        return;
      }
      const send = () => {
        const current = revision();
        const changed = comments.filter((row) => row.revision < current);
        for (const row of changed) row.revision = current;
        const frame = { state: 'ok', inbox: null, comments: changed, denied: [] };
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
      };
      send();
      timer = setInterval(send, 10_000);
      abort = () => {
        dispose();
        controller.error(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
    },
    cancel: dispose,
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}
