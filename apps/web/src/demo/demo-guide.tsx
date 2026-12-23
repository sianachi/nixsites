import { Button, Icon, Text, blueprintFrame, cn, focusRing, inkWashStates } from '@nix/ui';
import { ListChecks, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';

import { useSelectedItem } from '@nix/web-platform/routing/selected-item';
import { useOpenItem } from '../tabs/use-open-item';
import { DEMO_WORKSPACE, LAUNCH_BRIEF, PRODUCT_LAUNCH } from './demo-core';

const selfHost = 'https://github.com/sianachi/nixsites#install';
const calendar = '/w/' + DEMO_WORKSPACE + '/calendar';
const actionClass = cn(
  'inline-flex min-h-(--control-md) items-center whitespace-nowrap rounded-md px-2 text-sm font-semibold text-accent-text any-pointer-coarse:min-h-(--control-lg)',
  focusRing,
  inkWashStates,
);

interface DemoGuideProps {
  readonly column: string;
  readonly deadline: string | null;
  readonly briefEdited: boolean;
}

export function DemoGuide({ column, deadline, briefEdited }: DemoGuideProps): ReactNode {
  const [expanded, setExpanded] = useState(true);
  const [dismissed, setDismissed] = useState<readonly number[]>([]);
  const [calendarOpened, setCalendarOpened] = useState(false);
  const panel = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!expanded) return;
    if (document.activeElement === trigger.current) close.current?.focus();
    function onEscape(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'dialog, [popover], [role="menu"], [contenteditable="true"], input, textarea, select, [inert]',
        )
      )
        return;
      if (trigger.current?.closest('[hidden], [inert]')) return;
      event.preventDefault();
      setExpanded(false);
      trigger.current?.focus();
    }
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onEscape);
    };
  }, [expanded]);
  const { openPreview } = useOpenItem();
  const { selectedId } = useSelectedItem();
  const { pathname } = useLocation();
  const challenges = [
    {
      title: 'Move a task',
      done: column !== 'To do',
      instruction: 'Use the arrows on Press kit to move it to In progress.',
      action: null,
    },
    {
      title: 'Change its deadline',
      done: calendarOpened,
      instruction:
        deadline === null
          ? 'Find Press kit in ' + column + ' and change its Due date.'
          : 'See Press kit on its new date in the calendar.',
      action:
        deadline === null ? null : (
          <Link
            className={actionClass}
            to={calendar + '?on=' + encodeURIComponent(deadline)}
            onClick={() => {
              setCalendarOpened(true);
            }}
          >
            Show in calendar
          </Link>
        ),
    },
    {
      title: 'Edit the launch brief',
      done: briefEdited,
      instruction: 'Add a goal or change a line in the launch brief.',
      action:
        selectedId === LAUNCH_BRIEF ? null : (
          <Button
            variant="ghost"
            onClick={() => {
              openPreview(LAUNCH_BRIEF);
            }}
          >
            Open launch brief
          </Button>
        ),
    },
  ];
  const active = challenges.findIndex(
    (challenge, index) => !challenge.done && !dismissed.includes(index),
  );
  const challenge = challenges[active];
  const action =
    challenge?.action ??
    (active >= 0 && active < 2 && (selectedId !== PRODUCT_LAUNCH || pathname === calendar) ? (
      <Button
        variant="ghost"
        onClick={() => {
          openPreview(PRODUCT_LAUNCH, 'board');
        }}
      >
        Open launch board
      </Button>
    ) : null);

  return (
    <aside
      aria-label="Demo"
      className="relative shrink-0 border-b border-divider bg-surface px-3 py-1 sm:px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <Text variant="bodySmall" as="p" tone="muted">
          <strong>Local demo · Scripted AI</strong>
          <span className="ml-2">
            Edits stay in this tab. Real AI and collaboration require a deployed instance.
          </span>
        </Text>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-1">
          <Button
            variant="subtle"
            onClick={() => {
              if (window.confirm('Reset the demo and discard your edits?'))
                window.location.reload();
            }}
          >
            Reset demo
          </Button>
          <a className={actionClass} href={selfHost} target="_blank" rel="noopener noreferrer">
            Self-host Nixsites
          </a>
          <Button
            ref={trigger}
            className="max-sm:px-2"
            variant={expanded ? 'secondary' : 'ghost'}
            aria-haspopup="dialog"
            aria-expanded={expanded}
            aria-controls={panel}
            onClick={() => {
              setExpanded(!expanded);
            }}
          >
            <Icon icon={ListChecks} size="sm" className="max-sm:hidden" />
            Challenges
          </Button>
        </div>
      </div>
      {expanded ? (
        <div
          id={panel}
          role="dialog"
          aria-label="Demo challenges"
          className={cn(
            blueprintFrame,
            'absolute top-full right-2 z-10 mt-2 w-64 max-w-[calc(100%-var(--spacing)*4)] sm:w-80 overflow-y-auto bg-background p-3 text-foreground shadow-lg sm:right-4',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <Text variant="bodySmall" as="p" tone="muted">
              {challenge ? 'Challenge ' + String(active + 1) + ' of 3' : 'Demo challenges'}
            </Text>
            <Button
              ref={close}
              variant="subtle"
              aria-label="Close challenges"
              onClick={() => {
                setExpanded(false);
                trigger.current?.focus();
              }}
            >
              <Icon icon={X} size="sm" />
            </Button>
          </div>
          <div aria-live="polite">
            {challenge ? (
              <>
                <Text variant="h4" as="h2">
                  {challenge.title}
                </Text>
                <Text variant="bodySmall" as="p" className="mt-1">
                  {challenge.instruction}
                </Text>
              </>
            ) : (
              <Text variant="bodySmall" as="p">
                {challenges.every(({ done }) => done)
                  ? 'All three challenges complete.'
                  : 'No challenges remaining.'}
              </Text>
            )}
          </div>
          {challenge ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2">
              <Button
                variant="subtle"
                aria-label="Dismiss challenge"
                onClick={() => {
                  setDismissed([...dismissed, active]);
                  close.current?.focus();
                }}
              >
                Dismiss
              </Button>
              {action}
            </div>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
