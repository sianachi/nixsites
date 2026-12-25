import { Button, Dialog, Icon, Text, cn } from '@nix/ui';
import { ArrowRight, Columns3, Compass, PanelLeft, Search, SlidersHorizontal } from 'lucide-react';
import { useContext, useState, type ReactNode } from 'react';
import { DemoProjectContext } from '../demo/demo-context';
import { DemoWelcome } from '../demo/demo-walkthrough';

const steps = [
  {
    target: 'explorer',
    icon: PanelLeft,
    title: 'Find your way around',
    body: 'Open the Explorer at the top left to browse your workspace. Choose an item to open it, or use the plus beside Explorer to start a note.',
  },
  {
    target: 'content',
    icon: Columns3,
    title: 'Turn a note into a project',
    body: 'Each item can hold notes and tasks. Open the “New note” menu to choose List, Board or Tracker. Use Add view to see the same items in a different layout.',
  },
  {
    target: 'search',
    icon: Search,
    title: 'Find a note again',
    body: 'Use Search to look across workspaces. Try a word from the title or a phrase you remember writing in the note.',
  },
  {
    target: 'profile',
    icon: SlidersHorizontal,
    title: 'Make Nix yours',
    body: 'Open your profile and choose Preferences to change the theme, add Calendar to the sidebar or set up AI. You can also take this tour again from your profile.',
  },
] as const;

export function WorkspaceTour({
  replay,
  onClose,
  onCustomize,
}: {
  readonly replay: boolean;
  readonly onClose: () => void;
  readonly onCustomize: () => void;
}): ReactNode {
  const [index, setIndex] = useState(replay ? 0 : -1);
  const project = useContext(DemoProjectContext);
  if (project) {
    return (
      <DemoWelcome
        onClose={onClose}
        onCustomize={() => {
          onClose();
          onCustomize();
        }}
        onStart={() => {
          onClose();
          project.startTour(replay);
        }}
      />
    );
  }
  const step = steps[index];
  const last = index === steps.length - 1;
  return (
    <Dialog
      open
      title={step ? 'Workspace tour' : 'Welcome to Nix'}
      className="max-w-md max-sm:mb-auto max-sm:w-11/12 max-sm:rounded-b-md"
      onClose={onClose}
      actions={
        <>
          {!last && (
            <Button variant="subtle" className="mr-auto" onClick={onClose}>
              {step ? 'End tour' : 'Skip'}
            </Button>
          )}
          {!step ? (
            <Button variant="secondary" onClick={onCustomize}>
              Customize Nix
            </Button>
          ) : index > 0 || !replay ? (
            <Button
              variant="secondary"
              onClick={() => {
                setIndex(index - 1);
              }}
            >
              Back
            </Button>
          ) : null}
          <Button
            onClick={
              last
                ? onClose
                : () => {
                    setIndex(index + 1);
                  }
            }
          >
            {last ? 'Finish' : step ? 'Next' : 'Take a tour'}
            {!last && <Icon icon={ArrowRight} size="sm" />}
          </Button>
        </>
      }
    >
      <div aria-live="polite" aria-atomic="true" data-tour={step?.target} className="space-y-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent-text">
            <Icon icon={step?.icon ?? Compass} />
          </span>
          <div>
            {step && (
              <Text as="p" variant="note" tone="muted">
                Step {index + 1} of {steps.length}
              </Text>
            )}
            <Text as="h3" variant="h4">
              {step?.title ?? 'Your first workspace'}
            </Text>
          </div>
        </div>
        <Text as="p" variant="body">
          {step?.body ??
            'Keep notes, tasks and files together in Nix. Take a quick tour to see where to start, or explore on your own.'}
        </Text>
        {step && (
          <div aria-hidden="true" className="flex gap-1">
            {steps.map(({ target }, position) => (
              <span
                key={target}
                className={cn(
                  'h-1 flex-1 rounded-full motion-safe:transition-colors',
                  position <= index ? 'bg-accent-fill' : 'bg-divider',
                )}
              />
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
