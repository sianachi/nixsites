import type {
  FormBlock,
  InteractiveFormDefinition,
} from '@nix/web-collections/core/container-model';

type Page = InteractiveFormDefinition['pages'][number];

export function move<T>(values: readonly T[], index: number, by: -1 | 1): T[] {
  const next = [...values];
  const target = index + by;
  const current = next[index];
  const replacement = next[target];
  if (current === undefined || replacement === undefined) return next;
  next[index] = replacement;
  next[target] = current;
  return next;
}

export function locateBlock(
  pages: readonly Page[],
  blockId: string,
): { readonly pageId: string; readonly index: number } | null {
  for (const page of pages) {
    const index = page.blocks.findIndex((block) => block.id === blockId);
    if (index >= 0) return { pageId: page.id, index };
  }
  return null;
}

/** The one move every block control calls: the arrows, the drag and the undo. */
export function moveBlock(
  pages: readonly Page[],
  blockId: string,
  toPageId: string,
  toIndex: number,
): Page[] {
  const from = locateBlock(pages, blockId);
  const block = pages.flatMap((page) => page.blocks).find((entry) => entry.id === blockId);
  if (from === null || block === undefined) return [...pages];
  const without = pages.map((page) =>
    page.id === from.pageId
      ? { ...page, blocks: page.blocks.filter((entry) => entry.id !== blockId) }
      : page,
  );
  return without.map((page) => {
    if (page.id !== toPageId) return page;
    const blocks = [...page.blocks];
    blocks.splice(Math.max(0, Math.min(toIndex, blocks.length)), 0, block);
    return { ...page, blocks };
  });
}

export function movePage(pages: readonly Page[], pageId: string, toIndex: number): Page[] {
  const from = pages.findIndex((page) => page.id === pageId);
  const page = pages[from];
  if (page === undefined) return [...pages];
  const rest = pages.filter((entry) => entry.id !== pageId);
  rest.splice(Math.max(0, Math.min(toIndex, rest.length)), 0, page);
  return rest;
}

export function duplicateBlock(block: FormBlock): FormBlock {
  return {
    ...block,
    id: `block-${crypto.randomUUID()}`,
    text: `${block.text} (copy)`,
    // One identity per role, so the copy never claims it.
    identityRole: null,
  };
}

export function duplicatePage(page: Page): Page {
  const ids = new Map(page.blocks.map((block) => [block.id, `block-${crypto.randomUUID()}`]));
  return {
    ...page,
    id: `page-${crypto.randomUUID()}`,
    title: `${page.title} (copy)`,
    blocks: page.blocks.map((block) => ({
      ...block,
      id: ids.get(block.id) ?? block.id,
      text: `${block.text} (copy)`,
      identityRole: null,
      visibleWhen: block.visibleWhen.map((condition) => ({
        ...condition,
        fieldBlockId: ids.get(condition.fieldBlockId) ?? condition.fieldBlockId,
      })),
    })),
  };
}
