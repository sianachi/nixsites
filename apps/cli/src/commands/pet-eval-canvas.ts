import type { ChatAssertion } from '@nix/structure-spec';
import type { CanvasElement } from '../canvas-body.ts';

type CanvasAssertion = Extract<ChatAssertion, { kind: 'canvas' }>;
type ProgramAssertion = Extract<ChatAssertion, { kind: 'program' }>;
type CanvasRef = NonNullable<CanvasAssertion['inside']>[number]['element'];
type Shape = Record<string, unknown>;

/** How far (scene units) an arrow end may sit from a shape and still count as touching it. */
const REACH = 16;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function box(el: Shape): { x: number; y: number; w: number; h: number } | undefined {
  const [x, y, w, h] = [num(el.x), num(el.y), num(el.width), num(el.height)];
  return x === undefined || y === undefined || w === undefined || h === undefined
    ? undefined
    : { x, y, w, h };
}

function labelOf(el: Shape): string {
  return typeof el.text === 'string' ? el.text : typeof el.label === 'string' ? el.label : '';
}

/** The live element a reference names: by id, or the shape that shows the matching text. */
function resolve(live: readonly Shape[], ref: CanvasRef): Shape | undefined {
  if ('id' in ref) return live.find((el) => el.id === ref.id);
  const pattern = new RegExp(ref.text, 'i');
  const hit = live.find((el) => labelOf(el) !== '' && pattern.test(labelOf(el)));
  const holder = typeof hit?.containerId === 'string' ? hit.containerId : undefined;
  if (holder !== undefined) return live.find((el) => el.id === holder) ?? hit;
  // Loose text drawn inside a clean shape stands for that shape.
  const at = hit && box(hit);
  if (!at) return hit;
  const [cx, cy] = [at.x + at.w / 2, at.y + at.h / 2];
  return (
    live.find((el) => {
      const area = box(el);
      return (
        ['rectangle', 'ellipse', 'diamond'].includes(String(el.type)) &&
        area !== undefined &&
        cx >= area.x &&
        cx <= area.x + area.w &&
        cy >= area.y &&
        cy <= area.y + area.h
      );
    }) ?? hit
  );
}

function ends(arrow: Shape): { x: number; y: number }[] {
  const [x, y] = [num(arrow.x) ?? 0, num(arrow.y) ?? 0];
  const points = Array.isArray(arrow.points) ? (arrow.points as unknown[]) : [];
  return [points[0], points[points.length - 1]].flatMap((point) =>
    Array.isArray(point) && typeof point[0] === 'number' && typeof point[1] === 'number'
      ? [{ x: x + point[0], y: y + point[1] }]
      : [],
  );
}

function touches(arrow: Shape, target: Shape, which: 'start' | 'end'): boolean {
  const binding = (which === 'start' ? arrow.startBinding : arrow.endBinding) as Shape | null;
  if (binding?.elementId === target.id) return true;
  const area = box(target);
  const point = which === 'start' ? ends(arrow)[0] : ends(arrow).at(-1);
  return (
    area !== undefined &&
    point !== undefined &&
    point.x >= area.x - REACH &&
    point.x <= area.x + area.w + REACH &&
    point.y >= area.y - REACH &&
    point.y <= area.y + area.h + REACH
  );
}

/** Scores a saved canvas scene against one assertion; undefined means it holds. */
export function checkCanvasScene(
  assertion: CanvasAssertion,
  scene: readonly CanvasElement[],
): string | undefined {
  const live = scene.filter((el) => el.isDeleted !== true) as Shape[];
  for (const want of assertion.count ?? []) {
    const found = live.filter((el) => want.type === '*' || el.type === want.type).length;
    if (want.equals !== undefined && found !== want.equals)
      return `${assertion.item} has ${String(found)} '${want.type}' elements, expected ${String(want.equals)}`;
    if (want.min !== undefined && found < want.min)
      return `${assertion.item} has ${String(found)} '${want.type}' elements, expected at least ${String(want.min)}`;
    if (want.max !== undefined && found > want.max)
      return `${assertion.item} has ${String(found)} '${want.type}' elements, expected at most ${String(want.max)}`;
  }
  for (const text of assertion.hasText ?? [])
    if (!live.some((el) => new RegExp(text, 'i').test(labelOf(el))))
      return `${assertion.item} shows no text matching /${text}/`;
  for (const { element, region } of assertion.inside ?? []) {
    const el = resolve(live, element);
    const area = el && box(el);
    if (!area) return `${assertion.item} has no placed element ${JSON.stringify(element)}`;
    if (
      area.x < region.x ||
      area.y < region.y ||
      area.x + area.w > region.x + region.width ||
      area.y + area.h > region.y + region.height
    )
      return `${assertion.item} element ${JSON.stringify(element)} lies outside its region`;
  }
  for (const { from, to } of assertion.joins ?? []) {
    const [a, b] = [resolve(live, from), resolve(live, to)];
    if (!a || !b)
      return `${assertion.item} lacks an element to join: ${JSON.stringify({ from, to })}`;
    const joined = live.some(
      (el) =>
        (el.type === 'arrow' || el.type === 'line') &&
        ((touches(el, a, 'start') && touches(el, b, 'end')) ||
          (touches(el, b, 'start') && touches(el, a, 'end'))),
    );
    if (!joined) return `${assertion.item} has no arrow joining ${JSON.stringify({ from, to })}`;
  }
  for (const refs of assertion.grouped ?? []) {
    const groups = refs.map((ref) => {
      const groupIds = resolve(live, ref)?.groupIds;
      return new Set(Array.isArray(groupIds) ? (groupIds as string[]) : []);
    });
    const [first, ...others] = groups;
    if (![...(first ?? [])].some((id) => others.every((group) => group.has(id))))
      return `${assertion.item} does not group ${JSON.stringify(refs)}`;
  }
  for (const id of assertion.absentIds ?? [])
    if (live.some((el) => el.id === id)) return `${assertion.item} still has element '${id}'`;
  return undefined;
}

/** Scores a custom view's saved program: non-empty, and it names the given fields and components. */
export function checkProgram(
  assertion: ProgramAssertion,
  program: string | null | undefined,
): string | undefined {
  if (program === undefined || program === null || program.trim() === '')
    return `${assertion.item} has no saved program`;
  for (const key of assertion.fields)
    if (!program.includes(key)) return `${assertion.item} program never names field '${key}'`;
  for (const key of assertion.absent)
    if (program.includes(key))
      return `${assertion.item} program names '${key}', which does not exist`;
  for (const name of assertion.components)
    if (!new RegExp(`\\b${name}\\(`).test(program))
      return `${assertion.item} program never uses ${name}`;
  return undefined;
}
