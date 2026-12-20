import { navigation, NixApiError, type HabitTracker, type NixClient } from '@nix/api-client';

const DAY = 86_400_000;

export async function readTrackerPages(
  client: NixClient,
  workspaceId: string,
  ids: readonly string[],
  from: string,
  to: string,
  signal: AbortSignal,
): Promise<PromiseSettledResult<HabitTracker>[]> {
  const days = 1 + (Date.parse(to) - Date.parse(from)) / DAY;
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    return ids.map(() => ({
      status: 'rejected',
      reason: new Error('Choose a range of 1 to 366 days.'),
    }));
  }
  const size = Math.min(50, Math.floor(3660 / days));
  const results: PromiseSettledResult<HabitTracker>[] = [];
  for (let offset = 0; offset < ids.length; offset += size) {
    if (signal.aborted) break;
    const page = ids.slice(offset, offset + size);
    try {
      const response = await client.query(navigation.habitTrackers(workspaceId, page, from, to), {
        signal,
        forceRefresh: true,
      });
      for (const entry of response.entries) {
        if (entry.tracker) results.push({ status: 'fulfilled', value: entry.tracker });
        else
          results.push({
            status: 'rejected',
            reason: new NixApiError({
              kind: 'problem',
              code: entry.error ?? 'unavailable',
              message:
                entry.error === 'habits.history_limit'
                  ? 'This habit has too much history to calculate safely.'
                  : 'Habit data could not be loaded.',
            }),
          });
      }
    } catch (reason) {
      results.push(...page.map(() => ({ status: 'rejected' as const, reason })));
    }
  }
  return results;
}
