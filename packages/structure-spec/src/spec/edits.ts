import { z } from 'zod';

import { RECURRENCE } from '../catalog/tables.js';
import { fieldSpecSchema } from './field.js';
import { formSpecSchema } from './form.js';

/** Additive field declarations for an existing item's schema. */
export const fieldsSpecSchema = z
  .object({ fields: z.array(fieldSpecSchema).min(1).max(20) })
  .strict();
export type FieldsSpec = z.infer<typeof fieldsSpecSchema>;

/** A replacement for one existing interactive form, optionally adding fields to its item. */
export const formEditSpecSchema = z
  .object({
    viewId: z.string().min(1).max(128),
    form: formSpecSchema,
    fields: z.array(fieldSpecSchema).max(10).optional(),
  })
  .strict();
export type FormEditSpec = z.infer<typeof formEditSpecSchema>;

/** A new recurrence rule for an existing item. */
export const recurrenceSpecSchema = z
  .object({
    frequency: z.enum(RECURRENCE.frequencies),
    interval: z.number().int().min(RECURRENCE.intervalMin).max(RECURRENCE.intervalMax),
    weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
    until: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict()
  .superRefine((spec, context) => {
    if (spec.until !== undefined && !z.iso.date().safeParse(spec.until).success) {
      context.addIssue({ code: 'custom', path: ['until'], message: 'Choose a real end date.' });
    }
    if (spec.weekdays === undefined) return;
    if (spec.weekdays.length > 0 && spec.frequency !== 'weekly') {
      context.addIssue({
        code: 'custom',
        path: ['weekdays'],
        message: 'Only weekly recurrence accepts weekdays.',
      });
    }
    if (new Set(spec.weekdays).size !== spec.weekdays.length) {
      context.addIssue({
        code: 'custom',
        path: ['weekdays'],
        message: 'Weekdays must not contain duplicates.',
      });
    }
  });
export type RecurrenceSpec = z.infer<typeof recurrenceSpecSchema>;
