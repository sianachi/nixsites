import { z } from 'zod';
import { workspaceCalendarSchema } from './workspace-calendar.js';
import { workspaceQueryResultsSchema } from './workspace-query.js';

const daySection = z.enum(['tasks', 'habits', 'upcoming', 'schedule']);

export const myDaySchema = z
  .strictObject({
    workspaceId: z.uuid(),
    date: z.iso.date(),
    timeZone: z.string().min(1).max(128),
    tasks: workspaceQueryResultsSchema.nullable(),
    habits: workspaceQueryResultsSchema.nullable(),
    upcoming: workspaceQueryResultsSchema.nullable(),
    schedule: workspaceCalendarSchema.nullable(),
    unavailable: z
      .array(
        z.strictObject({
          widget: daySection,
          code: z.enum(['query.timed_out', 'query.could_not_run', 'query.too_many_in_flight']),
        }),
      )
      .max(4),
  })
  .refine((day) => {
    for (const rows of [day.tasks, day.habits, day.upcoming]) {
      if (
        rows &&
        (rows.workspaceId !== day.workspaceId ||
          rows.today !== day.date ||
          rows.limit !== 500 ||
          rows.results.some((row) => row.workspaceId !== day.workspaceId) ||
          rows.results.length > rows.limit)
      )
        return false;
    }
    const calendar = day.schedule;
    return (
      !calendar ||
      (calendar.workspaceId === day.workspaceId &&
        calendar.from === day.date &&
        calendar.to === day.date &&
        calendar.entries.length <= 2000)
    );
  }, 'Unexpected rows in a My Day response.');

export type MyDay = z.infer<typeof myDaySchema>;
export type DaySection = z.infer<typeof daySection>;
