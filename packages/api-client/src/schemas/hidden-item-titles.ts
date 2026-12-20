import { z } from 'zod';

export const hiddenItemTitlesSchema = z.object({
  entries: z
    .array(
      z
        .object({
          id: z.uuid(),
          title: z.string().nullable(),
          retryable: z.boolean(),
        })
        .refine(
          (row) => !row.retryable || row.title === null,
          'A closed ancestor must withhold its title.',
        ),
    )
    .min(1)
    .max(50),
});
export type HiddenItemTitles = z.infer<typeof hiddenItemTitlesSchema>;
