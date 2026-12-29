import { z } from 'zod';
import { canvasElementSchema, type CanvasElement } from './canvas-plan.js';
import { readGuardedBody, type BodySource } from './guarded-body.js';

export const readQuery = z.strictObject({
  after: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,96}$/u)
    .optional(),
  limit: z.number().int().min(1).max(4).default(2),
});
const metadata = z.looseObject({ nix: z.looseObject({ kind: z.string(), itemId: z.string() }) });
const endBinding = z.looseObject({ elementId: z.string() });
const nixLinkPrefix = 'nix://item/';
const textEncoder = new TextEncoder();

export function sceneFrom(map: { toJSON(): Record<string, unknown> }): CanvasElement[] {
  const entries = Object.entries(map.toJSON());
  if (entries.length > 10_000) throw new Error('The canvas has too many elements.');
  return entries.map(([key, value]) => {
    const element = canvasElementSchema.parse(value);
    if (element.id !== key) throw new Error('The canvas contains inconsistent element identities.');
    return element;
  });
}

function linkedItems(element: CanvasElement): string[] {
  const info = metadata.safeParse(element.customData).data?.nix;
  const ids = info?.kind === 'item' || info?.kind === 'file' ? [info.itemId] : [];
  if (element.type === 'card' && typeof element.itemId === 'string') ids.push(element.itemId);
  if (element.type === 'image' && typeof element.imageItemId === 'string')
    ids.push(element.imageItemId);
  if (typeof element.link === 'string' && element.link.startsWith(nixLinkPrefix)) {
    const target = element.link.slice(nixLinkPrefix.length);
    try {
      ids.push(decodeURIComponent(target));
    } catch {
      ids.push(target);
    }
  }
  return ids;
}

export function referencedLinks(
  element: CanvasElement,
  byId: ReadonlyMap<string, CanvasElement>,
): string[] {
  const ids = [
    typeof element.containerId === 'string' ? element.containerId : undefined,
    endBinding.safeParse(element.startBinding).data?.elementId,
    endBinding.safeParse(element.endBinding).data?.elementId,
  ];
  return [
    ...linkedItems(element),
    ...ids.flatMap((id) => {
      const referenced = id === undefined ? undefined : byId.get(id);
      return referenced === undefined ? [] : linkedItems(referenced);
    }),
  ];
}

interface ElementSummary {
  id: string;
  type: string;
  x: number | undefined;
  y: number | undefined;
  width: number | undefined;
  height: number | undefined;
  text?: string;
}

export interface CanvasReadResult {
  total: number;
  elements: ElementSummary[];
  next?: string;
}

function summary(element: CanvasElement): ElementSummary {
  const coordinate = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined;
  return {
    id: element.id,
    type: element.type.slice(0, 40),
    x: coordinate(element.x),
    y: coordinate(element.y),
    width: coordinate(element.width),
    height: coordinate(element.height),
    ...(element.type === 'text' && typeof element.text === 'string'
      ? { text: element.text.slice(0, 72) }
      : {}),
  };
}

/** What a pet may see of a canvas: live elements that name no other item, in a stable order. */
function petVisibleScene(elements: readonly CanvasElement[]): CanvasElement[] {
  const byId = new Map(elements.map((element) => [element.id, element]));
  return elements
    .filter(
      (element) =>
        !element.isDeleted &&
        /^[a-zA-Z0-9_-]{1,96}$/u.test(element.id) &&
        referencedLinks(element, byId).length === 0,
    )
    .sort((left, right) => left.id.localeCompare(right.id));
}

/** The same guarded read and element filter as `readPetCanvas`, for a picture of the whole canvas. */
export async function readPetCanvasScene(
  source: BodySource,
  signal?: AbortSignal,
): Promise<CanvasElement[]> {
  const snapshot = await readGuardedBody(source, signal);
  try {
    return petVisibleScene(sceneFrom(snapshot.doc.getMap('elements')));
  } finally {
    snapshot.doc.destroy();
  }
}

export async function readPetCanvas(
  source: BodySource,
  query: z.infer<typeof readQuery>,
  signal?: AbortSignal,
): Promise<CanvasReadResult> {
  const snapshot = await readGuardedBody(source, signal);
  try {
    const scene = petVisibleScene(sceneFrom(snapshot.doc.getMap('elements')));
    const after =
      query.after === undefined ? -1 : scene.findIndex((element) => element.id === query.after);
    if (after === -1 && query.after !== undefined)
      throw new Error('The canvas changed during paging. Read it again from the beginning.');
    const values: ElementSummary[] = [];
    for (const element of scene.slice(after + 1, after + 1 + query.limit)) {
      const elementSummary = summary(element);
      if (textEncoder.encode(JSON.stringify([...values, elementSummary])).byteLength > 450) {
        if (values.length !== 0) break;
        delete elementSummary.text;
      }
      values.push(elementSummary);
    }
    const last = values.at(-1)?.id;
    return {
      total: scene.length,
      elements: values,
      ...(last !== undefined && after + 1 + values.length < scene.length ? { next: last } : {}),
    };
  } finally {
    snapshot.doc.destroy();
  }
}
