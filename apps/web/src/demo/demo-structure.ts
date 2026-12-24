import { z } from 'zod';
import type { DemoItem } from './demo-navigation';

type Json = Record<string, unknown>;
export interface DemoStructure {
  properties: Json[];
  views: Json[];
  default: string;
  hideDocument?: boolean;
  inherit?: boolean;
}

const changes = z.object({
  fills: z.record(z.string(), z.unknown()).optional(),
  schema: z.object({
    properties: z.array(z.looseObject({ key: z.string(), type: z.string() })),
    inherit: z.boolean(),
  }),
  views: z.object({
    views: z.array(z.record(z.string(), z.unknown())),
    default: z.string(),
    hideDocument: z.boolean(),
  }),
  choices: z.array(z.object({ key: z.string(), from: z.string(), to: z.string().nullable() })),
  apply: z.boolean(),
  expectedPreview: z.string().optional(),
});

// The offline demo has a private in-memory tree. Receipts live only for the lifetime of this tab.
export function demoStructures(
  structure: Map<string, DemoStructure>,
  children: (parent: string) => DemoItem[],
): (id: string, input: unknown) => unknown {
  const undo = new Map<string, () => boolean>();
  const empty = { items: [], truncated: false, issues: [], undoToken: null, version: 'demo' };
  const stale = { ...empty, issues: ['The example changed. Reopen settings and try again.'] };
  return (id, input) => {
    const receipt = z.object({ undoToken: z.string() }).safeParse(input);
    if (receipt.success) {
      const token = receipt.data.undoToken;
      const ok = undo.get(token)?.() === true;
      undo.delete(token);
      return ok ? empty : stale;
    }
    const parsed = changes.safeParse(input);
    if (!parsed.success) return stale;
    const data = parsed.data;
    const current = structure.get(id);
    const next = {
      properties: data.schema.properties,
      inherit: data.schema.inherit,
      ...data.views,
    };
    const rows = new Map<
      DemoItem,
      { depth: number; before: Json; after: Json; issues: string[] }
    >();
    function visit(parent: string, depth: number, shadowed: ReadonlySet<unknown>): void {
      for (const child of children(parent)) {
        if (child.id === id || rows.has(child)) continue;
        const local = structure.get(child.id);
        if (local?.inherit === false) continue;
        const blocked = new Set([...shadowed, ...(local?.properties.map((f) => f.key) ?? [])]);
        const before = child.properties;
        const after = { ...before };
        const issues: string[] = [];
        for (const { key, type } of next.properties) {
          if (blocked.has(key)) continue;
          const previous = before[key];
          if (
            previous == null ||
            previous === '' ||
            (Array.isArray(previous) && !previous.length)
          ) {
            if (data.fills && Object.hasOwn(data.fills, key)) after[key] = data.fills[key];
            continue;
          }
          const move = (v: unknown): unknown => {
            const rule = data.choices.find((c) => c.key === key && c.from === v);
            return rule ? rule.to : v;
          };
          const raw = before[key];
          const value: unknown = Array.isArray(raw)
            ? [...new Set(raw.map(move).filter((x) => x !== null))]
            : move(raw);
          if (value === null) {
            Reflect.deleteProperty(after, key);
            continue;
          }
          if (current?.properties.some((p) => p.key === key && p.type !== type)) {
            if (
              type === 'number' &&
              typeof value === 'string' &&
              value.trim() !== '' &&
              Number.isFinite(Number(value))
            )
              after[key] = Number(value);
            else if (
              (type === 'text' || type === 'long_text') &&
              (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string')
            )
              after[key] = String(value);
            else issues.push('This value cannot be converted in the demo.');
          } else after[key] = value;
        }
        rows.set(child, { depth, before, after, issues });
        visit(child.id, depth + 1, blocked);
      }
    }
    visit(id, 1, new Set());
    const items = [...rows].map(([item, row]) => ({
      id: item.id,
      parentId: item.parentId,
      title: item.title,
      ...row,
    }));
    const version = JSON.stringify([current, items, next]);
    if (!data.apply) return { ...empty, items, version };
    if (data.expectedPreview !== version || items.some((row) => row.issues.length)) return stale;
    structure.set(id, next);
    for (const [child, row] of rows) child.properties = row.after;
    const token = crypto.randomUUID();
    undo.set(token, () => {
      if (
        structure.get(id) !== next ||
        [...rows].some(([child, row]) => child.properties !== row.after)
      )
        return false;
      if (current) structure.set(id, current);
      else structure.delete(id);
      for (const [child, row] of rows) child.properties = row.before;
      return true;
    });
    return { ...empty, undoToken: token };
  };
}
