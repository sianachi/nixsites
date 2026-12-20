import { Button, Icon, Popover, Text, cn, focusRing } from '@nix/ui';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import {
  monthLabel,
  shiftMonth,
  WEEKDAY_ABBREVIATIONS,
  type CalendarMonth,
} from '@nix/web-collections/core/calendar-dates';
import { DayNumber, buildWeeks } from '../month-grid';

interface DateJumperProps {
  /** The heading: what the calendar is showing now. */
  readonly label: string;
  readonly month: CalendarMonth;
  /** The day the calendar is on, marked in the picker. */
  readonly selected: string;
  readonly todayText: string;
  /** Days that hold at least one item, in any month, each drawn with a dot. */
  readonly busy: ReadonlySet<string>;
  readonly onJump: (date: string) => void;
}

/** The heading as a button: it opens a small month to jump to any day in one tap. */
export function DateJumper(props: DateJumperProps): ReactNode {
  const { label, month, selected, todayText, busy, onJump } = props;

  return (
    <Popover
      label="Jump to a date"
      trigger={(trigger) => (
        <button
          {...trigger}
          title="Jump to a date"
          className={cn(
            focusRing,
            'flex min-w-0 items-center gap-1 rounded-md px-2 py-0.5 text-left hover:bg-foreground/7 active:scale-[0.98] pointer-coarse:min-h-(--control-lg)',
          )}
        >
          <span className="min-w-0 break-words">{label}</span>
          <Icon icon={ChevronDown} size="sm" />
        </button>
      )}
    >
      {({ close }) => (
        <JumpPanel
          start={month}
          selected={selected}
          todayText={todayText}
          busy={busy}
          onJump={(date) => {
            onJump(date);
            close();
          }}
        />
      )}
    </Popover>
  );
}

function JumpPanel(props: {
  readonly start: CalendarMonth;
  readonly selected: string;
  readonly todayText: string;
  readonly busy: ReadonlySet<string>;
  readonly onJump: (date: string) => void;
}): ReactNode {
  const { start, selected, todayText, busy, onJump } = props;
  const [shown, setShown] = useState(start);

  return (
    <div className="flex w-72 max-w-full flex-col gap-1">
      <div className="flex items-center justify-between gap-1">
        <Button
          variant="subtle"
          aria-label="Show previous month"
          onClick={() => {
            setShown((current) => shiftMonth(current, -1));
          }}
        >
          <Icon icon={ChevronLeft} size="sm" />
        </Button>
        <Text variant="bodySmall" as="span" className="font-medium">
          {monthLabel(shown)}
        </Text>
        <Button
          variant="subtle"
          aria-label="Show next month"
          onClick={() => {
            setShown((current) => shiftMonth(current, 1));
          }}
        >
          <Icon icon={ChevronRight} size="sm" />
        </Button>
      </div>

      <div aria-hidden="true" className="grid grid-cols-7 text-center">
        {WEEKDAY_ABBREVIATIONS.map((abbreviation) => (
          <Text key={abbreviation} variant="kicker" as="span" tone="muted">
            {abbreviation}
          </Text>
        ))}
      </div>

      {buildWeeks(shown).map((week) => (
        <div key={week[0]?.date} className="grid grid-cols-7">
          {week.map((cell) => (
            <button
              key={cell.date}
              type="button"
              aria-current={cell.date === selected ? 'date' : undefined}
              aria-label={busy.has(cell.date) ? `${cell.name}, has items` : cell.name}
              onClick={() => {
                onJump(cell.date);
              }}
              className={cn(
                focusRing,
                'flex min-h-9 flex-col items-center justify-center gap-0.5 rounded-md hover:bg-foreground/7 pointer-coarse:min-h-(--control-lg)',
                cell.date === selected ? 'bg-foreground/7' : '',
              )}
            >
              <DayNumber day={cell.day} isToday={cell.date === todayText} outside={cell.outside} />
              <span
                aria-hidden="true"
                className={cn('size-1 rounded-full', busy.has(cell.date) ? 'bg-accent' : '')}
              />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
