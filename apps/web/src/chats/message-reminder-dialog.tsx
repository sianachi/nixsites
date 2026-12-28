import type { ChatAddress } from '@nix/api-client';
import { Button, Dialog, Icon, Input, Text } from '@nix/ui';
import { AlarmClock, Bell, Clock3, Sunrise } from 'lucide-react';
import { useId, useState, type ReactElement } from 'react';
import { messageKey, reminderTime } from './message-target';
import type { MessageSaves } from './use-message-saves';
import { useChatFormGuard } from './use-workspace-chat';

export function localMinute(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function presets(now: Date) {
  const morning = (days: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9);
  return [
    { label: 'In an hour', icon: Clock3, time: new Date(now.getTime() + 3_600_000) },
    { label: 'Tomorrow', icon: Sunrise, time: morning(1) },
    { label: 'Next week', icon: AlarmClock, time: morning(7) },
  ] as const;
}

export function MessageReminderDialog({
  target,
  preview,
  saves,
  close,
}: {
  readonly target: ChatAddress;
  readonly preview: string;
  readonly saves: MessageSaves;
  readonly close: () => void;
}): ReactElement {
  const dateId = useId();
  const key = messageKey(target);
  const current = saves.byMessage.get(key)?.remindAt;
  const busy = saves.busy.has(key);
  const [suggestions] = useState(() => presets(new Date()));
  const [initial] = useState(() =>
    localMinute(
      current && Date.parse(current) > Date.now() ? new Date(current) : suggestions[1].time,
    ),
  );
  const [value, setValue] = useState(initial);
  useChatFormGuard(busy || value !== initial);
  const [problem, setProblem] = useState('');
  const scheduled = new Date(value);
  const valid = Number.isFinite(scheduled.getTime()) && localMinute(scheduled) === value;
  async function save(remove: boolean): Promise<void> {
    setProblem('');
    if (!remove && (!valid || scheduled.getTime() <= Date.now())) {
      setProblem('Choose a time in the future.');
      return;
    }
    const saved = await saves.change(
      target,
      remove ? { action: 'cancel' } : { action: 'remind', remindAt: scheduled.toISOString() },
    );
    if (saved) close();
    else setProblem('Could not update the reminder. Check your connection and access.');
  }
  return (
    <Dialog
      open
      title={current ? 'Edit reminder' : 'Remind me'}
      titleIcon={Bell}
      className="sm:max-w-md"
      closeDisabled={busy}
      onClose={close}
      actions={
        <>
          {current ? (
            <Button
              variant="ghost"
              className="mr-auto px-2 text-danger"
              disabled={busy}
              onClick={() => void save(true)}
            >
              Remove
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button disabled={busy || !valid} onClick={() => void save(false)}>
            {busy ? 'Saving…' : current ? 'Save changes' : 'Set reminder'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Text
          variant="bodySmall"
          className="line-clamp-2 border-l-2 border-accent pl-3 wrap-anywhere"
        >
          {preview || 'Attachment'}
        </Text>
        <div className="flex flex-col gap-1">
          {suggestions.map(({ time, icon, label }) => (
            <Button
              key={label}
              variant="subtle"
              disabled={busy}
              aria-pressed={value === localMinute(time)}
              className="h-auto min-h-(--control-lg) justify-start gap-2 px-2 aria-pressed:bg-view-selected aria-pressed:text-accent-text"
              onClick={() => {
                setProblem('');
                setValue(localMinute(time));
              }}
            >
              <Icon icon={icon} size="sm" />
              {label}
              <Text as="span" variant="note" className="ml-auto tabular-nums">
                {reminderTime(time.toISOString())}
              </Text>
            </Button>
          ))}
        </div>
        <label htmlFor={dateId} className="flex min-w-0 flex-col gap-1">
          <Text variant="note">Date and time</Text>
          <Input
            id={dateId}
            type="datetime-local"
            value={value}
            disabled={busy}
            onChange={(event) => {
              setValue(event.target.value);
              setProblem('');
            }}
          />
        </label>
        <Text variant="note" tone="muted">
          Only you’ll get this notification. Times are local. Quiet hours and muted chats apply.
        </Text>
        {problem ? (
          <Text variant="note" role="alert" className="text-danger">
            {problem}
          </Text>
        ) : null}
      </div>
    </Dialog>
  );
}
