import { z } from 'zod';

const participant = z.object({ id: z.uuid(), name: z.string() });
export const groupChatSchema = z.object({
  pets: z.array(participant),
  people: z.array(participant).nullish(),
  ownerId: z.uuid().nullish(),
  revision: z.number().int().nonnegative().optional(),
});

export const groupChatDetailsSchema = z.object({
  ownerId: z.uuid(),
  people: z.array(participant.extend({ active: z.boolean() })),
  pets: z.array(participant),
  revision: z.number().int().nonnegative(),
  canEdit: z.boolean(),
});

/** A group chat's participants: workspace members and pets, as Core named them then. */
export type GroupChatDetails = z.infer<typeof groupChatDetailsSchema>;
export type GroupChat = z.infer<typeof groupChatSchema>;

/** The item kind of a group chat. Mirrors `ChatItem.Type` in Core. */
export const CHAT_ITEM_TYPE = 'chat';

/**
 * Reads the participants an item of type `chat` carries, or null when it is not one or its server-owned
 * `$chat` property is missing or unreadable (an older client or a damaged row never throws here).
 */
export function readGroupChat(item: {
  readonly type: string;
  readonly properties: Readonly<Record<string, unknown>>;
}): GroupChat | null {
  if (item.type !== CHAT_ITEM_TYPE) return null;
  const raw = item.properties.$chat;
  if (typeof raw !== 'string') return null;
  try {
    const parsed = groupChatSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
