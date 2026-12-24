import { useRef, useState, type ReactNode } from 'react';
import { TemplateStudioShell } from './template-studio-shell';
import { Basics, Contents } from './template-studio-steps';
import { Review } from './template-studio-facts';
import { newDraft } from './template-studio-model';

export default { title: 'Nix/Creation/Template wizard', parameters: { layout: 'fullscreen' } };

const rootFacts = { fieldCount: 4, viewCount: 2, viewKinds: ['board', 'calendar'] };
const destination = 'Shared research';
const noop = (): void => undefined;

function Example(): ReactNode {
  const [draft, setDraft] = useState(() => newDraft('Project planning', 'example'));
  const [step, setStep] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const stepMainRef = useRef<HTMLElement>(null);
  const changeStep = (next: number): void => {
    setPreviewing(false);
    setStep(next);
  };
  const details = {
    mode: 'capture',
    draft,
    destination,
    template: null,
    rootFacts,
    missingFactsLabel: null,
  } as const;
  return (
    <main className="flex h-dvh min-w-0 flex-col">
      <TemplateStudioShell
        {...details}
        title="Save as template"
        step={step}
        working={false}
        statusMessage={null}
        previewing={previewing}
        error={null}
        discarding={discarding}
        stepMainRef={stepMainRef}
        onRequestDiscard={() => {
          setDiscarding(true);
        }}
        onCloseDiscard={() => {
          setDiscarding(false);
        }}
        onDiscard={noop}
        onTogglePreview={() => {
          setPreviewing((value) => !value);
        }}
        onStepChange={changeStep}
        onBack={() => {
          changeStep(step - 1);
        }}
        onNext={() => {
          changeStep(step + 1);
        }}
        onFinish={noop}
        finishLabel="Save template"
        finishDisabled={false}
      >
        {step === 0 ? (
          <Basics
            mode="capture"
            draft={draft}
            destination={destination}
            targetTitle={null}
            nameError={null}
            initialization={null}
            itemOptions={[]}
            onChange={setDraft}
          />
        ) : step === 1 ? (
          <Contents
            mode="capture"
            draft={draft}
            template={null}
            editOperation={null}
            bodySync={null}
            onBodySync={noop}
            itemOptions={[]}
            onChange={setDraft}
          />
        ) : (
          <Review {...details} preflight={null} />
        )}
      </TemplateStudioShell>
    </main>
  );
}
export const Capture = { render: (): ReactNode => <Example /> };
export const DarkCapture = { ...Capture, globals: { ground: 'dark' } };
