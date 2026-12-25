import { Button, Dialog, Icon, Text, cn, focusRing, useUndo } from '@nix/ui';
import { PetAvatar } from '@nix/web-pets/pets/pet-avatar';
import { ViewIllustration } from '@nix/web-views/core/view-illustration';
import type { Item } from '@nix/web-collections/core/container-model';
import { ArrowLeft, ArrowRight, Columns3, PanelsTopLeft, SlidersHorizontal, X } from 'lucide-react';
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CaptureIllustration } from '../items/capture-formats';
import { DemoProjectContext, type DemoPresentation, type DemoTour } from './demo-context';
import { planNote, type DemoGrouping } from './demo-note-plan';

export function DemoWelcome({
  onClose,
  onCustomize,
  onStart,
}: {
  readonly onClose: () => void;
  readonly onCustomize: () => void;
  readonly onStart: () => void;
}): ReactNode {
  const project = useContext(DemoProjectContext);
  return (
    <Dialog
      open
      title="Welcome to Nix"
      className="max-w-md"
      onClose={onClose}
      actions={
        <>
          <Button variant="subtle" className="mr-auto" onClick={onClose}>
            Skip
          </Button>
          <Button variant="secondary" onClick={onCustomize}>
            Customize Nix
          </Button>
          <Button onClick={onStart}>
            Start <Icon icon={ArrowRight} size="sm" />
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div
          aria-hidden="true"
          className="flex items-center justify-center gap-2 rounded-lg border border-accent/15 bg-accent/5 px-3 py-4 text-accent-text sm:gap-4"
        >
          <span className="flex w-16 justify-center">
            <CaptureIllustration format="note" />
          </span>
          <Icon icon={ArrowRight} size="sm" />
          <span className="w-16">
            <ViewIllustration kind="checklist" small />
          </span>
          <Icon icon={ArrowRight} size="sm" />
          <span className="w-16">
            <ViewIllustration kind="board" small />
          </span>
        </div>
        <div className="space-y-1">
          <Text as="h3" variant="h4">
            Plan a picnic
          </Text>
          <Text as="p" variant="body">
            Try our note or write your own. {project?.pet.name ?? 'Pip'} will turn it into a
            checklist and a board right here in the demo.
          </Text>
        </div>
      </div>
    </Dialog>
  );
}

export function DemoProjectToggle({
  presentation,
}: {
  readonly presentation: DemoPresentation;
}): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  const { note, simple, tour, toggle } = presentation;
  const guiding = tour !== null;
  const wasGuiding = useRef(false);
  useLayoutEffect(() => {
    if (wasGuiding.current && !guiding) button.current?.focus({ preventScroll: true });
    wasGuiding.current = guiding;
  }, [guiding]);
  if (guiding) return null;
  const label = note
    ? simple
      ? 'More tools'
      : 'Fewer tools'
    : simple
      ? 'Full project'
      : 'Simple board';
  return (
    <Button
      ref={button}
      variant="secondary"
      className="shrink-0"
      aria-label={note ? `${label} for this note` : label}
      title={
        note ? undefined : simple ? 'Show all views and project tools' : 'Show a simpler board'
      }
      aria-expanded={!simple}
      onClick={toggle}
    >
      <Icon icon={note ? SlidersHorizontal : simple ? PanelsTopLeft : Columns3} size="sm" />
      {label}
    </Button>
  );
}

const by = { person: 'person', section: 'section', status: 'progress' } as const;

function stepCopy(
  step: DemoTour['step'],
  first: Item | undefined,
  checked: Item | undefined,
  grouping: DemoGrouping,
  count: number,
) {
  switch (step) {
    case 'note':
      return {
        progress: 'Step 1 of 3',
        title: 'Start with a note',
        hint: 'Try this note or write your own, one idea per line. I’ll turn it into a checklist.',
        action: 'Make checklist',
      };
    case 'checklist':
      return {
        progress: 'Step 2 of 3',
        title: checked
          ? `You checked off “${checked.title}”`
          : `I made a checklist with ${String(count)} ${count === 1 ? 'item' : 'items'}`,
        hint:
          !checked && first
            ? `Check off “${first.title}”, then I’ll group the cards by ${by[grouping]}.`
            : `I can group the same items by ${by[grouping]} on a board.`,
        action: 'Make board',
      };
    case 'board': {
      // On a phone only one column is visible, so point to the right one by name.
      const column = checked?.properties.group;
      return {
        progress: 'Step 3 of 3',
        title: `I grouped your checklist by ${by[grouping]}`,
        hint:
          checked && typeof column === 'string' && column
            ? `Find “${checked.title}” checked off under ${column}. Try moving a card.`
            : 'Move a card between columns or check one off. Your checklist stays in sync.',
        action: 'Finish',
      };
    }
  }
}

/** Work only on request. Navigating away during the short demo animation cancels it. */
export function DemoWalkthrough({
  tour,
  tasks,
  readNote,
  reload,
}: {
  readonly tour: DemoTour;
  readonly tasks: readonly Item[];
  readonly readNote?: (() => string) | undefined;
  readonly reload?: () => Promise<void>;
}): ReactNode {
  const project = useContext(DemoProjectContext);
  const undo = useUndo();
  const [alreadyDone, setAlreadyDone] = useState(
    () => new Set(tasks.filter(isDone).map((task) => task.id)),
  );
  const [working, setWorking] = useState<DemoTour['step'] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const checked = tasks.reduce<Item | undefined>((latest, task) => {
    if (!isDone(task) || alreadyDone.has(task.id)) return latest;
    return !latest || task.updatedAt > latest.updatedAt ? task : latest;
  }, undefined);
  const first = tasks.find((task) => !isDone(task));
  const { step } = tour;
  const board = step === 'board';
  const complete = step === 'checklist' && checked !== undefined;
  const guide = useRef<HTMLElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const grouping = project?.organizer.grouping ?? 'person';
  const name = project?.pet.name ?? 'Pip';
  const busy = working === step;
  const ready = step !== 'note' || !project || readNote !== undefined;

  useEffect(() => {
    const target = complete ? next.current : guide.current;
    target?.focus({ preventScroll: true });
  }, [step, complete]);

  const convert = useEffectEvent(async (signal: AbortSignal) => {
    if (step === 'note' && project) {
      const plan = planNote(readNote?.() ?? '');
      if (!plan.rows.length) {
        setProblem('Write a line in the note first, then try again.');
        setWorking(null);
        return;
      }
      const change = project.organizer.apply(plan);
      if (change) {
        setAlreadyDone(new Set(change.completed));
        undo.push(`${name} updated the checklist`, () => {
          change.undo();
          setAlreadyDone(alreadyDone);
        });
        await reload?.();
      }
    }
    if (!signal.aborted) {
      setWorking(null);
      tour.next();
    }
  });

  useEffect(() => {
    if (!busy || !ready) return;
    const controller = new AbortController();
    const reduced = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(
      () => {
        void convert(controller.signal);
      },
      reduced ? 0 : 550,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [busy, ready, step]);

  const copy = stepCopy(step, first, checked, grouping, tasks.length);
  const activity = step === 'note' ? 'Reading your note…' : `Grouping by ${by[grouping]}…`;
  return (
    <section
      ref={guide}
      aria-label="Demo walkthrough"
      tabIndex={-1}
      className={cn(
        'mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 sm:mx-8',
        focusRing,
      )}
    >
      <span
        aria-hidden="true"
        className="shrink-0 self-start rounded-full bg-accent/10 sm:self-center"
      >
        <PetAvatar
          appearance={project?.pet.appearance ?? 'owl'}
          state={busy ? 'thinking' : board || complete ? 'success' : 'idle'}
          size="header"
          label=""
        />
      </span>
      <div
        className="min-w-0 flex-1 basis-40 space-y-0.5 [overflow-wrap:anywhere]"
        aria-live="polite"
        aria-atomic="true"
      >
        <div className="flex flex-wrap items-center gap-x-2">
          <Text variant="note" className="font-semibold text-accent-text">
            {name} · Simulated
          </Text>
          <Text variant="note" tone="muted">
            {copy.progress}
          </Text>
        </div>
        <Text as="h3" variant="h5" lines={2}>
          {busy ? activity : copy.title}
        </Text>
        <Text as="p" variant="bodySmall" tone="muted" lines={3}>
          {problem ?? copy.hint}
        </Text>
      </div>
      <div className="ml-auto flex items-center gap-1 max-sm:justify-end max-sm:basis-full">
        {tour.back && (
          <Button
            variant="subtle"
            onClick={() => {
              setWorking(null);
              tour.back?.();
            }}
          >
            <Icon icon={ArrowLeft} size="sm" /> Back
          </Button>
        )}
        <Button
          ref={next}
          disabled={busy}
          onClick={() => {
            if (board) tour.finish();
            else {
              setProblem(null);
              setWorking(step);
            }
          }}
        >
          {copy.action}
          {!board && <Icon icon={ArrowRight} size="sm" />}
        </Button>
        {!board && (
          <Button
            variant="subtle"
            className="size-(--control-lg)"
            title="End tour"
            aria-label="End tour"
            onClick={tour.finish}
          >
            <Icon icon={X} size="sm" />
          </Button>
        )}
      </div>
    </section>
  );
}

function isDone(task: Item): boolean {
  return task.properties.done === true;
}
