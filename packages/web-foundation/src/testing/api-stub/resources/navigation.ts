import type { StubItem } from './items';

/** Shape a reveal from the same live tree as the individual item and children reads. */
export function itemPath(
  items: readonly StubItem[],
  target: StubItem,
): Record<string, unknown> | null {
  const path: StubItem[] = [];
  let row: StubItem | undefined = target;
  while (path.length < 32) {
    path.unshift(row);
    if (row.parentId === null) break;
    const parentId: string = row.parentId;
    row = items.find((candidate) => candidate.id === parentId);
    if (!row) return null;
  }
  const parents = new Set(path.map((item) => item.parentId));
  const node = (item: StubItem) => ({ ...item, hideChildren: item.settings?.hideChildren ?? null });
  return {
    workspaceId: target.workspaceId,
    path: path.map(node),
    truncated: path[0]?.parentId !== null,
    siblings: items.filter((item) => item.parentId && parents.has(item.parentId)).map(node),
    nextCursor: null,
  };
}

/** A quiet connection lives until the owner unsubscribes. */
export function idleChanges(
  signal: AbortSignal | null | undefined,
  initialInbox?: number,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (initialInbox !== undefined) {
        const frame = { state: 'ok', inbox: initialInbox, comments: [], denied: [] };
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
      }
      if (signal?.aborted) controller.close();
      else
        signal?.addEventListener(
          'abort',
          () => {
            controller.error(new DOMException('Abort', 'AbortError'));
          },
          { once: true },
        );
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}
