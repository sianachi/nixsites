import { Button, Dialog, Icon, Text, cn, focusRing } from '@nix/ui';
import { ViewIllustration } from '@nix/web-views/core/view-illustration';
import type { Item } from '@nix/web-collections/core/container-model';
import {
  ArrowRight,
  CircleCheck,
  CircleDashed,
  Columns3,
  ListChecks,
  PanelsTopLeft,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { DemoBoard, DemoTour } from './demo-context';

export function DemoWelcome({
  onClose,
  onCustomize,
  onStart,
}: {
  readonly onClose: () => void;
  readonly onCustomize: () => void;
  readonly onStart: () => void;
}): ReactNode {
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
            Next <Icon icon={ArrowRight} size="sm" />
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div
          aria-hidden="true"
          className="flex items-center justify-center gap-5 rounded-lg border border-accent/15 bg-accent/5 py-3 text-accent-text"
        >
          <span className="w-24">
            <ViewIllustration kind="board" small />
          </span>
          <Icon icon={ArrowRight} />
          <span className="w-24">
            <ViewIllustration kind="list" small />
          </span>
        </div>
        <div className="space-y-1">
          <Text as="p" variant="note" tone="muted">
            Step 1 of 3
          </Text>
          <Text as="h3" variant="h4">
            Help launch a product
          </Text>
          <Text as="p" variant="body">
            Finish a task on the board, then see what changed in the list. You can try things here
            and reset the demo at any time.
          </Text>
        </div>
      </div>
    </Dialog>
  );
}

export function DemoProjectToggle({ board }: { readonly board: DemoBoard }): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  const guiding = board.tour !== null;
  const wasGuiding = useRef(false);
  // Restore focus as the walkthrough leaves, before the next interaction can start.
  useLayoutEffect(() => {
    if (wasGuiding.current && !guiding) button.current?.focus({ preventScroll: true });
    wasGuiding.current = guiding;
  }, [guiding]);
  if (guiding) return null;
  return (
    <Button
      ref={button}
      variant="secondary"
      className="shrink-0"
      title={board.simple ? 'Show all views and project tools' : 'Show a simpler board'}
      aria-expanded={!board.simple}
      onClick={board.toggle}
    >
      <Icon icon={board.simple ? PanelsTopLeft : Columns3} size="sm" />
      {board.simple ? 'Full project' : 'Simple board'}
    </Button>
  );
}

/** Read the actual tasks, so moving a card works too and Undo immediately restores the prompt. */
export function DemoWalkthrough({
  tour,
  tasks,
}: {
  readonly tour: DemoTour;
  readonly tasks: readonly Item[];
}): ReactNode {
  const [alreadyDone] = useState(() => new Set(tasks.filter(isDone).map((task) => task.id)));
  const finished = tasks.find((task) => isDone(task) && !alreadyDone.has(task.id));
  const first =
    tasks.find((task) => task.properties.status === 'To do') ?? tasks.find((task) => !isDone(task));
  const ready = finished !== undefined || first === undefined;
  const guide = useRef<HTMLElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const completedStep = !tour.inList && finished !== undefined;
  useEffect(() => {
    // The completed card may move many tab stops away from the next step.
    const target = completedStep ? next.current : guide.current;
    target?.focus({ preventScroll: true });
  }, [tour.inList, completedStep]);

  const title = tour.inList
    ? 'Same tasks, different view'
    : finished
      ? `“${finished.title}” moved to Done`
      : first
        ? 'Finish a task'
        : 'See your tasks in a list';
  const hint = tour.inList
    ? finished
      ? `“${finished.title}” is done here too. Finish to return to the board.`
      : 'Changes here also appear on the board. Finish to return to the board.'
    : ready
      ? 'See how the same tasks look in a list.'
      : `Select the circle next to “${first.title}” or any open task.`;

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
      <span className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent-text sm:flex">
        <Icon icon={tour.inList ? ListChecks : ready ? CircleCheck : CircleDashed} />
      </span>
      <div
        className="min-w-0 flex-1 basis-52 space-y-0.5 [overflow-wrap:anywhere]"
        aria-live="polite"
        aria-atomic="true"
      >
        <Text as="p" variant="note" tone="muted">
          {tour.inList ? 'Step 3 of 3' : 'Step 2 of 3'}
        </Text>
        <Text as="h3" variant="h5" lines={2}>
          {title}
        </Text>
        <Text as="p" variant="bodySmall" tone="muted" lines={3}>
          {hint}
        </Text>
      </div>
      <div className="ml-auto flex items-center gap-1">
        {tour.inList ? (
          <Button onClick={tour.finish}>Finish</Button>
        ) : (
          <>
            <Button ref={next} variant={ready ? 'primary' : 'subtle'} onClick={tour.showList}>
              {ready ? 'See in list' : 'Skip step'} <Icon icon={ArrowRight} size="sm" />
            </Button>
            <Button variant="subtle" title="End tour" aria-label="End tour" onClick={tour.finish}>
              <Icon icon={X} size="sm" />
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

function isDone(task: Item): boolean {
  return task.properties.status === 'Done';
}
