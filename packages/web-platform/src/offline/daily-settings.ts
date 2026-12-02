import { dailyNoteSettingsSchema, type DailyNoteSettings } from '@nix/api-client';
import type { SqliteMirrorStore } from '@nix/sync-sqlite';
import { z } from 'zod';

const cached = z.object({ savedAt: z.number(), settings: dailyNoteSettingsSchema });
const settingsKey = (workspaceId: string) => `workspace:${workspaceId}:daily-note-settings`;

export const dailySettingsWorkspace = (path: string): string | undefined =>
  /^\/api\/v1\/workspaces\/([0-9a-f-]{36})\/daily-notes\/settings$/i.exec(path)?.[1]?.toLowerCase();

export async function readDailySettings(
  store: Pick<SqliteMirrorStore, 'getSetting'>,
  workspaceId: string,
): Promise<z.infer<typeof cached> | null> {
  const raw = await store.getSetting(settingsKey(workspaceId));
  if (raw === null) return null;
  try {
    return cached.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}

export function saveDailySettings(
  store: Pick<SqliteMirrorStore, 'setSetting'>,
  workspaceId: string,
  settings: DailyNoteSettings | null,
): Promise<void> {
  return store.setSetting(
    settingsKey(workspaceId),
    settings === null ? null : JSON.stringify({ savedAt: Date.now(), settings }),
  );
}

export async function rememberDailySettings(
  store: Pick<SqliteMirrorStore, 'setSetting'>,
  workspaceId: string,
  response: Response,
): Promise<void> {
  if ([401, 403, 404, 423].includes(response.status))
    return saveDailySettings(store, workspaceId, null);
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return;
  const settings = dailyNoteSettingsSchema.safeParse(await response.clone().json());
  if (settings.success) await saveDailySettings(store, workspaceId, settings.data);
}
