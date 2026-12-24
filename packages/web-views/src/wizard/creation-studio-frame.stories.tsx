import { useState, type ReactNode } from 'react';

import { CreationStudioFrame } from './creation-studio-frame';
import { draftFor, FALLBACK_RECIPE } from './creation-studio-model';
import { BasicsStep, OptionsStep } from './creation-studio-steps';
import { findStructuredRecipe, type StructuredRecipeId } from './structured-recipes';

export default { title: 'Nix/Creation/Guided setup', parameters: { layout: 'fullscreen' } };

const noop = (): void => undefined;

function Example({
  small = false,
  recipeId = 'board',
  quick = false,
  initialStep = 0,
  initialPreviewing = false,
}: {
  readonly small?: boolean;
  readonly recipeId?: StructuredRecipeId;
  readonly quick?: boolean;
  readonly initialStep?: number;
  readonly initialPreviewing?: boolean;
}): ReactNode {
  const recipe = findStructuredRecipe(recipeId) ?? FALLBACK_RECIPE;
  const [simple, setSimple] = useState(quick);
  const [draft, setDraft] = useState(() => draftFor(recipe));
  const [step, setStep] = useState(initialStep);
  const [previewing, setPreviewing] = useState(initialPreviewing);
  const [error, setError] = useState<string | null>(null);
  return (
    <main
      aria-label="Guided setup example"
      className={`flex h-dvh ${small ? 'w-60 max-w-full' : 'w-full'}`}
    >
      <CreationStudioFrame
        recipe={recipe}
        itemId={undefined}
        viewId={undefined}
        destination="Personal workspace"
        intent="create"
        step={step}
        draft={draft}
        existingProperties={[]}
        previewing={previewing}
        saving={false}
        error={error}
        onCustomize={
          simple
            ? () => {
                setSimple(false);
              }
            : undefined
        }
        onStepChange={setStep}
        onError={setError}
        onPreviewToggle={() => {
          setPreviewing((value) => !value);
        }}
        onCancel={noop}
        onFinish={noop}
      >
        {step === 0 ? (
          <BasicsStep showFields={!simple} recipe={recipe} draft={draft} onChange={setDraft} />
        ) : (
          <OptionsStep draft={draft} existingProperties={[]} onChange={setDraft} />
        )}
      </CreationStudioFrame>
    </main>
  );
}

export const Desktop = { render: (): ReactNode => <Example /> };

function checkCreationFits({ canvasElement }: { readonly canvasElement: HTMLElement }): void {
  const example = canvasElement.querySelector<HTMLElement>('[aria-label="Guided setup example"]');
  const setup = canvasElement.querySelector<HTMLElement>('[aria-label="Guided setup"]');
  if (example === null || setup === null) throw new Error('Guided setup must be visible.');
  if (example.scrollWidth > example.clientWidth || setup.scrollWidth > setup.clientWidth) {
    throw new Error('Guided setup fields and actions must fit within the available pane width.');
  }
  const bounds = example.getBoundingClientRect();
  for (const button of example.querySelectorAll('button')) {
    const rect = button.getBoundingClientRect();
    if (rect.width > 0 && (rect.left < bounds.left || rect.right > bounds.right)) {
      throw new Error('Setup controls must stay reachable inside the narrow pane.');
    }
  }
}

export const SmallScreen = { render: (): ReactNode => <Example small />, play: checkCreationFits };
export const SmallScreenOptions = {
  render: (): ReactNode => <Example small initialStep={1} />,
  play: checkCreationFits,
};
export const SmallScreenPreviewing = {
  render: (): ReactNode => <Example small initialPreviewing />,
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }): void => {
    const create = [...canvasElement.querySelectorAll('button')].find((button) =>
      button.textContent.startsWith('Create'),
    );
    if (create === undefined || create.getBoundingClientRect().height === 0) {
      throw new Error('Create must stay visible while the preview is open.');
    }
  },
};
export const ConstrainedDesktopOptions = {
  render: (): ReactNode => (
    <div className="w-4xl max-w-full">
      <Example initialStep={1} />
    </div>
  ),
  play: checkCreationFits,
};
export const DarkSmallScreen = { ...SmallScreen, globals: { ground: 'dark' } };
export const DarkSmallScreenOptions = { ...SmallScreenOptions, globals: { ground: 'dark' } };

function checkStudioLayout({ canvasElement }: { readonly canvasElement: HTMLElement }): void {
  checkCreationFits({ canvasElement });
  const example = canvasElement.querySelector<HTMLElement>('[aria-label="Guided setup example"]');
  const setup = canvasElement.querySelector<HTMLElement>('[aria-label="Guided setup"]');
  const preview = canvasElement.querySelector<HTMLElement>('[aria-label="Live preview"]');
  if (!setup || !preview || !example) throw new Error('Setup and preview should both be visible.');
  const form = setup.getBoundingClientRect();
  const sample = preview.getBoundingClientRect();
  if (!form.height || !sample.height || preview.scrollWidth > preview.clientWidth)
    throw new Error('A compact preview must fit across the pane.');
  const split =
    example.clientWidth >= 42 * parseFloat(getComputedStyle(document.documentElement).fontSize);
  if (split ? form.right > sample.left : form.bottom > sample.top)
    throw new Error('The preview must follow the form below or alongside it.');
}

export const PhoneBoard = {
  render: (): ReactNode => (
    <div className="w-sm max-w-full">
      <Example quick />
    </div>
  ),
  play: checkStudioLayout,
};
export const TabletCalendar = {
  render: (): ReactNode => (
    <div className="w-3xl max-w-full">
      <Example recipeId="calendar" quick />
    </div>
  ),
  play: checkStudioLayout,
};
export const SplitScreenChart = {
  render: (): ReactNode => (
    <div className="w-lg max-w-full">
      <Example recipeId="chart" quick />
    </div>
  ),
  play: checkStudioLayout,
};
export const DarkTabletCalendar = { ...TabletCalendar, globals: { ground: 'dark' } };
