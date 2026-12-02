import { z } from 'zod';

// Imported first by main.tsx, before any module that would trip the page's script policy.

// zod probes for `new Function` to compile validators; the policy refuses it, so say so up front
// instead of logging a violation on every load.
z.config({ jitless: true });

// In development the generated-UI library mounts a devtools panel loaded from a CDN, which the
// policy blocks. This is the library's own "already mounted" flag, so it never tries.
(globalThis as Record<symbol, unknown>)[Symbol.for('openui.devtools.autoMount')] = true;
