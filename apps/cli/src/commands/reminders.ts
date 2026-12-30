/**
 * `nixctl remind set|clear`: an item's explicit reminder (ADR-0051 section 4).
 *
 * A reminder is the item's reserved `reminder` property, an RFC 9557 time with its zone such as
 * `2026-10-01T09:00:00+01:00[Europe/London]`, fired once to whoever set it. `props set` can
 * already write that value; this command exists because writing it by hand means knowing the
 * zone's offset on that day. It accepts what a person types - a local time, an instant, or a
 * relative `+90m` - and writes the exact value Core validates.
 *
 * The zone is `--zone`, else the caller's own preference (`nixctl notifications prefs`), so a
 * local time means the same thing here as it does to the reminder planner.
 */

import { notifications, structure } from '@nix/api-client';
import { parseTimeZone, parseUuid, resolveSession, type SessionDeps } from './shared.ts';
import { printResult, type OutputOptions } from '../output.ts';
import type { Session } from '../session.ts';
import { resolveReminderWhen } from '@nix/companion/reminder-time';
export { resolveReminderWhen };

export interface ReminderOptions {
  /** The IANA zone a local time is read in; the caller's preference when absent. */
  readonly zone?: string | undefined;
}

export interface ReminderResult {
  readonly id: string;
  readonly title: string;
  readonly reminder: string | null;
}

/** Sets the reminder, reading the caller's preferred zone when none is given. */
export async function executeSetReminder(
  session: Session,
  itemId: string,
  when: string,
  options: ReminderOptions,
  now: Date = new Date(),
): Promise<ReminderResult> {
  const zone =
    options.zone === undefined
      ? (await session.client.query(notifications.preferences(), { forceRefresh: true })).timeZone
      : parseTimeZone(options.zone, '--zone');
  const reminder = resolveReminderWhen(when, zone, now);
  const item = await session.client.execute(structure.setItemProperties(itemId, { reminder }));
  return { id: item.id, title: item.title, reminder };
}

/** Removes the reminder; a pending one is cancelled when the planner next reconciles. */
export async function executeClearReminder(
  session: Session,
  itemId: string,
): Promise<ReminderResult> {
  const item = await session.client.execute(
    structure.setItemProperties(itemId, { reminder: null }),
  );
  return { id: item.id, title: item.title, reminder: null };
}

export async function setReminder(
  profileName: string | undefined,
  itemId: string,
  when: string,
  options: ReminderOptions,
  output: OutputOptions,
  deps: SessionDeps = {},
): Promise<void> {
  parseUuid(itemId, 'The item');
  const zone = options.zone === undefined ? 'UTC' : parseTimeZone(options.zone, '--zone');
  // Refuse a malformed time before any request; the real zone is resolved below.
  resolveReminderWhen(when, zone, new Date());
  const session = await resolveSession(profileName, deps);
  printResult(await executeSetReminder(session, itemId, when, options), output);
}

export async function clearReminder(
  profileName: string | undefined,
  itemId: string,
  output: OutputOptions,
  deps: SessionDeps = {},
): Promise<void> {
  parseUuid(itemId, 'The item');
  const session = await resolveSession(profileName, deps);
  printResult(await executeClearReminder(session, itemId), output);
}
