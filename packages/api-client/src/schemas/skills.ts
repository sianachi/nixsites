import { z } from 'zod';

const skillScopeSchema = z.enum(['workspace', 'personal']);

/** A skill in a library or an item's enabled list. */
export const skillSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  scope: skillScopeSchema,
  fileCount: z.number(),
  createdAt: z.string(),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;
export const skillListSchema = z.array(skillSummarySchema);

export const skillFileSchema = z.object({ path: z.string(), text: z.string() });
export type SkillFile = z.infer<typeof skillFileSchema>;

/** A skill with its instructions and reference text files. */
export const skillDetailSchema = skillSummarySchema.omit({ fileCount: true }).extend({
  instructions: z.string(),
  files: z.array(skillFileSchema),
});
export type SkillDetail = z.infer<typeof skillDetailSchema>;

/** A skill to store: SKILL.md (front matter with name and description, then the instructions) and reference text files. */
export interface SkillInput {
  skillMd: string;
  files: SkillFile[];
}
