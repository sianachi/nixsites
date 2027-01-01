import { browserSessionStorage } from '@nix/web-foundation/lib/browser-storage';
import { z } from 'zod';

const key = 'nix.homepage.demo';
const projectSchema = z.object({
  name: z.string().max(40),
  active: z.string().optional(),
  view: z.string().optional(),
  discussions: z
    .array(
      z.object({
        pageId: z.string(),
        comments: z.array(z.object({ author: z.string(), body: z.string() })),
      }),
    )
    .optional(),
  friend: z
    .object({
      name: z.string().trim().min(1).max(22),
      appearance: z.enum(['owl', 'cat', 'blob-01-53cbec', 'fox']),
    })
    .optional(),
  pages: z
    .array(
      z.object({
        id: z.string(),
        parent: z.string().nullable(),
        title: z.string(),
        body: z.string(),
      }),
    )
    .min(1),
  tasks: z.array(
    z.object({
      title: z.string(),
      stage: z.enum(['Backlog', 'In progress', 'Done']),
      due: z.iso.date(),
      owner: z.string().optional(),
      details: z.string().optional(),
    }),
  ),
});
export type HomeProject = z.infer<typeof projectSchema>;

// The full demo runs in a fresh root. Only an explicit hand-off may seed it.
export function saveDemoProject(value: HomeProject): void {
  const project = projectSchema.parse(value);
  const storage = browserSessionStorage();
  if (!storage) throw new Error('Tab storage is unavailable');
  storage.setItem(key, JSON.stringify({ project, expires: Date.now() + 120000 }));
}

export function takeDemoProject(): HomeProject | undefined {
  try {
    const storage = browserSessionStorage();
    if (!storage) return;
    const source = storage.getItem(key);
    if (!source) return;
    storage.removeItem(key);
    if (new URLSearchParams(globalThis.location.search).get('from') !== 'homepage') return;
    const { project, expires } = z
      .object({ project: projectSchema, expires: z.number() })
      .parse(JSON.parse(source));
    if (expires < Date.now()) return;
    const known = new Set<string>();
    for (const page of project.pages) {
      if (known.has(page.id) || (page.parent !== null && !known.has(page.parent))) return;
      known.add(page.id);
    }
    return project;
  } catch {
    return undefined;
  }
}
