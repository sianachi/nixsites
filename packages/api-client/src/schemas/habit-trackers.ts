import { z } from 'zod';
import { habitTrackerSchema } from './habits.js';

export const habitTrackersSchema = z
  .object({
    entries: z
      .array(
        z.object({
          habitId: z.uuid(),
          tracker: habitTrackerSchema.nullable(),
          error: z
            .enum([
              'unavailable',
              'habits.invalid_settings',
              'habits.not_configured',
              'habits.history_limit',
              'habits.invalid_history',
            ])
            .nullable(),
        }),
      )
      .min(1)
      .max(50),
  })
  .refine(
    ({ entries }) =>
      entries.every((row) =>
        row.tracker
          ? row.error === null && row.tracker.habitId === row.habitId
          : row.error !== null,
      ),
    'Unexpected tracker result.',
  );
export type HabitTrackers = z.infer<typeof habitTrackersSchema>;
