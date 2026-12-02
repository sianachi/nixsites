import { expect, it } from 'vitest';

import { dailyNoteIds, dailyRootIds } from './daily-note-ids';

it('matches the Core daily-note protocol vectors and derives 64 distinct generations for each', async () => {
  const workspace = 'a223a8a8-2d53-8a5a-82ba-a33b57dd8b3d';
  const roots = await dailyRootIds(workspace);
  const notes = await dailyNoteIds(workspace, '2026-08-30');
  expect(roots[0]).toBe('c1e197d7-e0e3-8d22-9f37-5aa0bf4cd6b3');
  expect(notes[0]).toBe('ccf9ed8d-7ee0-83e4-81f8-afeb647964b1');
  expect(roots).toHaveLength(64);
  expect(notes).toHaveLength(64);
  expect(new Set([...roots, ...notes]).size).toBe(128);
});
