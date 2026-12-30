import { z } from 'zod';

// An HTTP 200 batch can contain both saved rows and failures. Expose only
// counts and indexes into the caller's own request, never Core's item or error.
const count = z
  .union([
    z.int(),
    z
      .string()
      .regex(/^\d{1,3}$/)
      .transform(Number),
  ])
  .pipe(z.int().min(0).max(100));
const counts = z.object({ created: count, updated: count, unchanged: count, failed: count });
const response = counts.extend({
  rows: z
    .array(
      z.object({
        index: count,
        status: z.enum(['created', 'updated', 'unchanged', 'error']),
      }),
    )
    .min(1)
    .max(100),
});
const request = z.object({ rows: z.array(z.unknown()).min(1).max(100) });

export const batchSummary = counts
  .extend({
    complete: z.boolean(),
    failedIndexes: z.array(count).max(100),
  })
  .refine((r) => r.complete === (r.failed === 0) && r.failed === r.failedIndexes.length);

type BatchReceipt =
  | (z.infer<typeof batchSummary> & { notice?: string })
  | { complete: false; uncertain: true; notice: string };

export function batchReceipt(body: unknown, result: unknown): BatchReceipt {
  const expected = request.safeParse(body);
  const received = response.safeParse(result);
  const uncertain: BatchReceipt = {
    complete: false,
    uncertain: true,
    notice: 'Check the saved rows before retrying. The complete batch result was unavailable.',
  };
  if (!expected.success || !received.success) return uncertain;
  const { rows, ...totals } = received.data;
  if (rows.length !== expected.data.rows.length || rows.some((row, i) => row.index !== i))
    return uncertain;
  for (const status of ['created', 'updated', 'unchanged', 'error'] as const) {
    if (
      totals[status === 'error' ? 'failed' : status] !==
      rows.filter((row) => row.status === status).length
    )
      return uncertain;
  }
  return {
    ...totals,
    complete: totals.failed === 0,
    failedIndexes: rows.filter((row) => row.status === 'error').map((row) => row.index),
    ...(totals.failed > 0
      ? {
          notice:
            'Indexes start at zero. Verify saved rows and correct only failed rows. Do not repeat the full batch.',
        }
      : {}),
  };
}
