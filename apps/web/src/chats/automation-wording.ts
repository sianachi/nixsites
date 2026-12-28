import type { AutomationRuleResponse } from '@nix/api-client';

/**
 * Plain words for an automation rule: when it runs, what it does, why a run did not do it.
 * Core stores triggers and actions as JSON documents and run reasons as codes, so the page reads
 * them here; a trigger, action, reason or origin this build does not know is shown as Core sent it.
 */

type Doc = Readonly<Record<string, unknown>>;

const weekdayNames: Record<string, string> = {
  mo: 'Monday',
  tu: 'Tuesday',
  we: 'Wednesday',
  th: 'Thursday',
  fr: 'Friday',
  sa: 'Saturday',
  su: 'Sunday',
};
const workdays = ['mo', 'tu', 'we', 'th', 'fr'];

const asDoc = (value: unknown): Doc =>
  value !== null && typeof value === 'object' ? (value as Doc) : {};
const humanKey = (key: unknown): string =>
  (typeof key === 'string' ? key : 'date').replaceAll(/[_-]+/g, ' ');
const count = (n: number, unit: string): string => `${String(n)} ${unit}${n === 1 ? '' : 's'}`;

function offsetText(minutes: number): string {
  const size = Math.abs(minutes);
  if (size % 1440 === 0) return count(size / 1440, 'day');
  if (size % 60 === 0) return count(size / 60, 'hour');
  return count(size, 'minute');
}

function scheduleText(trigger: Doc): string {
  const interval = typeof trigger.interval === 'number' ? trigger.interval : 1;
  const time = typeof trigger.time === 'string' ? ` at ${trigger.time}` : '';
  const days = Array.isArray(trigger.weekdays)
    ? trigger.weekdays.filter((day): day is string => typeof day === 'string')
    : [];
  if (trigger.freq === 'weekly') {
    if (interval === 1 && days.length === 5 && workdays.every((day) => days.includes(day))) {
      return `Every weekday${time}`;
    }
    const names = days.map((day) => weekdayNames[day] ?? day).join(', ');
    const every = interval === 1 ? 'Every week' : `Every ${count(interval, 'week')}`;
    return `${every}${names === '' ? '' : ` on ${names}`}${time}`;
  }
  if (trigger.freq === 'monthly') {
    return `${interval === 1 ? 'Every month' : `Every ${count(interval, 'month')}`}${time}`;
  }
  return `${interval === 1 ? 'Every day' : `Every ${count(interval, 'day')}`}${time}`;
}

/** When the rule runs. `scope` is the title of the item it is scoped to, when there is one. */
export function triggerText(trigger: Doc, scope: string | null): string {
  const where = scope === null ? 'in this workspace' : `under ${scope}`;
  switch (trigger.type) {
    case 'schedule':
      return scheduleText(trigger);
    case 'date_arrives': {
      const offset = typeof trigger.offsetMinutes === 'number' ? trigger.offsetMinutes : 0;
      const date = `the ${humanKey(trigger.key)}`;
      if (offset === 0) return `When ${date} arrives`;
      return `${offsetText(offset)} ${offset < 0 ? 'before' : 'after'} ${date} arrives`;
    }
    case 'property_changed': {
      const to = asDoc(trigger.to);
      const from = asDoc(trigger.from);
      const value = (match: Doc): string =>
        match.value === null || match.value === undefined
          ? 'empty'
          : typeof match.value === 'string'
            ? match.value
            : JSON.stringify(match.value);
      return [
        `When ${humanKey(trigger.key)} changes`,
        trigger.from === undefined || trigger.from === null ? '' : ` from ${value(from)}`,
        trigger.to === undefined || trigger.to === null ? '' : ` to ${value(to)}`,
      ].join('');
    }
    case 'item_created':
      return `When an item is created ${where}`;
    case 'comment_added':
      return `When a comment is added ${where}`;
    case 'file_uploaded':
      return `When a file is uploaded ${where}`;
    case 'message_received':
      return `When you receive a message ${where}`;
    default:
      return typeof trigger.type === 'string' ? trigger.type : 'Unknown trigger';
  }
}

/** What the rule does, one phrase per action. `pet` is the owner's companion name. */
export function actionTexts(
  actions: readonly unknown[],
  trigger: Doc,
  scope: string | null,
  pet: string,
): string[] {
  return actions.map((entry) => {
    const action = asDoc(entry);
    switch (action.type) {
      case 'start_pet_run': {
        const target =
          trigger.type === 'schedule' && scope !== null ? scope : 'the item that triggered it';
        return `Starts ${pet} on ${target}`;
      }
      case 'set_property': {
        const value = action.value;
        const shown = typeof value === 'string' ? value : JSON.stringify(value);
        return `Sets ${humanKey(action.key)} to ${shown}`;
      }
      case 'create_item':
        return typeof action.title === 'string'
          ? `Creates an item called ${action.title}`
          : 'Creates an item';
      case 'notify':
        return typeof action.title === 'string'
          ? `Sends a notification: ${action.title}`
          : 'Sends a notification';
      default:
        return typeof action.type === 'string' ? action.type : 'Unknown action';
    }
  });
}

const reasons: Record<string, string> = {
  throttled: 'It ran too often in the last hour.',
  hourly_cap: 'It ran too often in the last hour.',
  pet_runs_daily_cap: 'The pet reached its daily limit of runs for this routine.',
  chain_depth: 'Rules were setting each other off too many times in a row.',
  bulk_write: 'Too many items changed at once.',
  duplicate: 'This was already handled.',
  condition_changed: 'A condition stopped being true before it ran.',
  conditions_unmet: 'Its conditions were not met.',
  date_changed: 'The date moved before it ran.',
  trigger_changed: 'What set it off changed before it ran.',
  schedule_changed: 'The schedule changed before it ran.',
  no_change: 'Nothing to change: the value was already set.',
  item_gone: 'The item is gone.',
  item_required: 'It needs an item to run on.',
  item_locked: 'The item is locked.',
  scope_gone: 'The item it is scoped to is gone.',
  scope_locked: 'The item it is scoped to is locked.',
  out_of_scope: 'The item is outside the rule scope.',
  rule_disabled: 'The rule is off.',
  rule_changed: 'The rule was edited before it ran.',
  rule_gone: 'The rule was deleted.',
  schedule_only:
    'Not run: this pet routine only starts on its own trigger or from Run now on a schedule.',
  owner_inactive: 'The rule owner is no longer active.',
  access_lost: 'The rule owner can no longer read this workspace.',
  action_failed: 'An action could not be completed.',
  'set_property.target_locked': 'The item to change is locked.',
  'set_property.target_not_found': 'The item to change was not found.',
  'create_item.parent_locked': 'The place for the new item is locked.',
  'create_item.parent_not_found': 'The place for the new item was not found.',
  'notify.not_owner': 'Only the rule owner can be notified.',
  'pet_run.target_not_note': 'A pet can only work on a note.',
  'pet_run.target_withheld': 'The item is withheld from pets.',
  'pet_runs.routine_unavailable': 'This pet routine is no longer available.',
  'pet_runs.disabled': 'AI is off in this workspace.',
  'automation.action_unavailable': 'An action of this rule is not available.',
};

export function reasonText(reason: string | null): string | null {
  return reason === null ? null : (reasons[reason] ?? reason);
}

const origins: Record<string, string> = {
  schedule: 'On schedule',
  date: 'A date arrived',
  property: 'A property changed',
  manual: 'You ran it',
  pet_run: 'After the pet finished',
};
export const originText = (origin: string): string => origins[origin] ?? origin;

const outcomes: Record<string, string> = {
  succeeded: 'Done',
  noop: 'Done, nothing to change',
  skipped: 'Skipped',
  failed: 'Failed',
  throttled: 'Held back',
  suppressed: 'Stopped',
};
export const outcomeText = (status: string): string => outcomes[status] ?? status;

/** A manual run from Chats supplies no triggering item. Event-driven pets need their event. */
export function canRunFromChats(rule: AutomationRuleResponse): boolean {
  if (!rule.enabled || rule.conditions.length > 0) return false;
  return rule.actions.every((entry) => {
    const action = asDoc(entry);
    if (action.type === 'start_pet_run') return rule.trigger.type === 'schedule';
    if (action.type === 'set_property') return action.target !== 'triggering_item';
    if (action.type === 'create_item') return action.parent !== 'triggering_item';
    return true;
  });
}

export function ruleWarning(reason: string | null, failures: number): string | null {
  if (reason === 'repeated_failures') {
    return failures > 0
      ? `Paused by Nix after ${count(failures, 'consecutive failure')}.`
      : 'Paused by Nix after repeated failures.';
  }
  if (reason === 'proposed') return 'Your pet proposed this rule. Turn it on to start using it.';
  if (reason !== null) return `Paused · ${reason}`;
  return failures > 0 ? `Failed ${count(failures, 'time')} in a row.` : null;
}
