import { useState, type ReactNode } from 'react';

import { CreationStudioFrame } from './creation-studio-frame';
import { Checkbox } from '@nix/ui';
import { storyItem } from '@nix/web-collections/core/story-container';
import { draftToAdd, draftFor, FALLBACK_RECIPE } from './creation-studio-model';
import { BasicsStep, OptionsStep } from './creation-studio-steps';
import { findStructuredRecipe, type StructuredRecipeId } from './structured-recipes';

export default { title: 'Nix/Creation/Guided setup', parameters: { layout: 'fullscreen' } };

const noop = (): void => undefined;

const fields = [
  {
    key: 'status',
    label: 'Status',
    type: 'select',
    options: ['Planned', 'In progress', 'Shipped'],
    required: false,
  },
  {
    key: 'priority',
    label: 'Priority',
    type: 'select',
    options: ['High', 'Normal', 'Low'],
    required: false,
  },
  { key: 'starts', label: 'Start date', type: 'timestamp', options: [], required: false },
];
const children = [
  storyItem('notes', 'Update release notes', 1, { status: 'Planned', priority: 'Normal' }),
  storyItem('invite', 'Invite testers', 2, { status: 'In progress', priority: 'High' }),
  storyItem('review', 'Review copy', 3, { status: 'Shipped', priority: 'Normal' }),
  storyItem('publish', 'Publish landing page', 4, { status: 'Planned', priority: 'High' }),
];

function Example({
  add = false,
  small = false,
  recipeId = 'board',
  quick = false,
  initialStep = 0,
  initialPreviewing = false,
}: {
  readonly add?: boolean;
  readonly small?: boolean;
  readonly recipeId?: StructuredRecipeId;
  readonly quick?: boolean;
  readonly initialStep?: number;
  readonly initialPreviewing?: boolean;
}): ReactNode {
  const [recipe, setRecipe] = useState(findStructuredRecipe(recipeId) ?? FALLBACK_RECIPE);
  const [makeDefault, setMakeDefault] = useState(false);
  const [customizing, setCustomizing] = useState(!quick);
  const simple = !customizing && recipe.id !== 'query';
  const [draft, setDraft] = useState(() =>
    add ? draftToAdd(recipe, fields, []) : draftFor(recipe),
  );
  const [step, setStep] = useState(initialStep);
  const [previewing, setPreviewing] = useState(initialPreviewing);
  const [error, setError] = useState<string | null>(null);
  return (
    <main
      aria-label="Guided setup example"
      className={`flex h-dvh ${small ? 'w-full [&>dialog]:max-w-60' : 'w-full'}`}
    >
      <CreationStudioFrame
        recipe={recipe}
        itemId={add ? 'website' : undefined}
        defaultControl={
          add ? (
            <Checkbox
              label="Make default"
              checked={makeDefault}
              onChange={(event) => {
                setMakeDefault(event.target.checked);
              }}
            />
          ) : null
        }
        previewItems={add ? children : undefined}
        viewId={undefined}
        destination={add ? 'Autumn launch' : 'Personal workspace'}
        intent={add ? 'add' : 'create'}
        step={step}
        draft={draft}
        existingProperties={add ? fields : []}
        previewing={previewing}
        saving={false}
        error={error}
        onCustomize={
          simple
            ? () => {
                setCustomizing(true);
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
          <BasicsStep
            intent={add ? 'add' : 'create'}
            existingProperties={add ? fields : []}
            onLayoutChange={(next) => {
              const initial = add ? draftToAdd(next, fields, []) : draftFor(next);
              const title =
                draft.title === (add ? recipe.defaultViewName : recipe.defaultTitle)
                  ? initial.title
                  : draft.title;
              setRecipe(next);
              setDraft({ ...initial, title });
            }}
            showFields={!simple}
            recipe={recipe}
            draft={draft}
            onChange={setDraft}
          />
        ) : (
          <OptionsStep draft={draft} existingProperties={add ? fields : []} onChange={setDraft} />
        )}
      </CreationStudioFrame>
    </main>
  );
}

export const Desktop = { render: (): ReactNode => <Example /> };

function checkCreationFits({ canvasElement }: { readonly canvasElement: HTMLElement }): void {
  const example = canvasElement.querySelector<HTMLDialogElement>('dialog[open]');
  const setup = canvasElement.querySelector<HTMLElement>('[aria-label="Guided setup"]');
  if (example === null || setup === null) throw new Error('Guided setup must be visible.');
  if (example.scrollWidth > example.clientWidth || setup.scrollWidth > setup.clientWidth) {
    throw new Error('Guided setup fields and actions must fit within the available pane width.');
  }
  const bounds = example.getBoundingClientRect();
  const viewport = example.ownerDocument.documentElement;
  if (
    bounds.left <= 0 ||
    bounds.top <= 0 ||
    bounds.right >= viewport.clientWidth ||
    bounds.bottom >= viewport.clientHeight
  )
    throw new Error('The whole dialog frame must be inset from the viewport.');
  const footer = example.querySelector('footer')?.getBoundingClientRect();
  if (!footer || footer.bottom > bounds.bottom || footer.height === 0)
    throw new Error('Setup actions must stay within the frame.');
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
    <div className="[&_main>dialog]:max-w-4xl">
      <Example initialStep={1} />
    </div>
  ),
  play: checkCreationFits,
};
export const DarkSmallScreen = { ...SmallScreen, globals: { ground: 'dark' } };
export const DarkSmallScreenOptions = { ...SmallScreenOptions, globals: { ground: 'dark' } };

function checkStudioLayout({ canvasElement }: { readonly canvasElement: HTMLElement }): void {
  checkCreationFits({ canvasElement });
  const example = canvasElement.querySelector<HTMLDialogElement>('dialog[open]');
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
    <div className="[&_main>dialog]:max-w-sm">
      <Example quick />
    </div>
  ),
  play: checkStudioLayout,
};
export const TabletCalendar = {
  render: (): ReactNode => (
    <div className="[&_main>dialog]:max-w-3xl">
      <Example recipeId="calendar" quick />
    </div>
  ),
  play: checkStudioLayout,
};
export const SplitScreenChart = {
  render: (): ReactNode => (
    <div className="[&_main>dialog]:max-w-lg">
      <Example recipeId="chart" quick />
    </div>
  ),
  play: checkStudioLayout,
};
export const DarkTabletCalendar = { ...TabletCalendar, globals: { ground: 'dark' } };

export const AddView = { render: (): ReactNode => <Example quick add />, play: checkCreationFits };
export const DarkAddView = { ...AddView, globals: { ground: 'dark' } };
export const NarrowAddView = {
  render: (): ReactNode => <Example quick add small />,
  play: checkCreationFits,
};

export const NewCollection = {
  render: (): ReactNode => <Example quick />,
  play: checkStudioLayout,
};
export const DarkNewCollection = { ...NewCollection, globals: { ground: 'dark' } };
