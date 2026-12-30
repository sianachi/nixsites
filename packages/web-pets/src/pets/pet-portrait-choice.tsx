import type { PetProfile } from '@nix/api-client';
import { Button, Icon, Text } from '@nix/ui';
import { Check, Pause, PawPrint, Play, UserRound, createLucideIcon } from 'lucide-react';
import { useRef, useState, type ReactElement } from 'react';

import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { animalCatalog, category } from './catalog';
import { humans } from './styles';
import { IllustrationFrame } from './illustration';
import { performances, useTimedFrames, type Sequence, type Pose } from './companion-poses';

type Appearance = PetProfile['appearance'];

const BlobFace = createLucideIcon('BlobFace', [
  [
    'path',
    {
      d: 'M2 14c0-4 3-5 4.5-8C8 3 11 2.5 14 4.5S22 7 22 13c0 5-4 7.5-10 7.5S2 18.5 2 14Z',
      key: 'body',
    },
  ],
  ['path', { d: 'M8 11.5v1.2M16 11.5v1.2M10 15q2 2 4 0', key: 'face' }],
]);

const petTypes = [
  ['Animals', PawPrint],
  ['Blobs', BlobFace],
  ['Humans', UserRound],
] as const;

export function PetGroups({
  group,
  select,
}: {
  readonly group: ReturnType<typeof category>;
  readonly select: (group: ReturnType<typeof category>) => void;
}): ReactElement {
  return (
    <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Companion type">
      {petTypes.map(([name, glyph]) => (
        <Button
          key={name}
          type="button"
          variant="subtle"
          title={name}
          aria-label={name}
          aria-pressed={name === group}
          className="w-12 aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent-text"
          onClick={() => {
            select(name);
          }}
        >
          <Icon icon={glyph} />
        </Button>
      ))}
    </div>
  );
}
export function BlobColour({
  appearance,
  change,
}: {
  readonly appearance: Appearance;
  readonly change: (value: Appearance) => void;
}): ReactElement | null {
  if (category(appearance) !== 'Blobs') return null;
  return (
    <label className="flex items-center gap-2 py-1">
      <Text as="span" variant="bodySmall">
        Blob colour
      </Text>
      <input
        type="color"
        aria-label="Blob colour"
        className="cursor-pointer"
        value={'#' + appearance.slice(-6)}
        onChange={(event) => {
          change(`blob-${appearance.slice(5, 7)}-${event.currentTarget.value.slice(1)}`);
        }}
      />
      <Text as="span" variant="caption">
        {'#' + appearance.slice(-6)}
      </Text>
    </label>
  );
}

// The picker uses one compact sheet per illustrated group instead of opening
// nineteen full-size atlases. Each row is a companion, in its original catalog order.
const animalIdle = [
  [0, 600],
  [1, 180],
  [2, 180],
  [3, 180],
  [4, 180],
  [5, 180],
] as const;
const animalGreeting = [
  [6, 180],
  [7, 180],
  [8, 180],
  [9, 180],
  [10, 180],
] as const;
const owlIdle = [
  [0, 960],
  [1, 240],
  [2, 240],
  [3, 240],
] as const;
const owlGreeting = [
  [6, 240],
  [7, 240],
  [8, 240],
  [9, 240],
] as const;
const animalPreview: Sequence<number> = [
  [0, 240],
  ...animalGreeting,
  ...animalIdle,
  ...animalIdle,
  [0, 1450],
];
const owlPreview: Sequence<number> = [[0, 240], ...owlGreeting, ...owlIdle, ...owlIdle, [0, 1450]];
const illustrationPreview: Sequence<Pose> = [
  ['rest', 240],
  ...performances.hover,
  ...performances.idle,
  ...performances.success,
  ...performances.idle,
];
const pickerSequences = {
  animal: { preview: animalPreview, greeting: animalGreeting },
  owl: { preview: owlPreview, greeting: owlGreeting },
  illustration: { preview: illustrationPreview, greeting: performances.hover },
};
const humanColumns: readonly Pose[] = [
  'rest',
  'blink',
  'greet',
  'wave',
  'hello',
  'crouch',
  'jump',
  'cheer',
];

export function usePetPreviews(): {
  readonly motion: Motion;
  readonly control: ReactElement | null;
} {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [paused, setPaused] = useState(false);
  const label = paused ? 'Play companion previews' : 'Pause companion previews';
  return {
    motion: paused || reduced ? 'reduced' : 'system',
    control: reduced ? null : (
      <Button
        type="button"
        variant="subtle"
        aria-label={label}
        title={label}
        className="shrink-0"
        onClick={() => {
          setPaused(!paused);
        }}
      >
        <Icon icon={paused ? Play : Pause} size="sm" />
      </Button>
    ),
  };
}

type Motion = 'system' | 'reduced';

function PickerSprite({
  row,
  column,
  human,
  live,
}: {
  readonly row: number;
  readonly column: number;
  readonly human: boolean;
  readonly live: boolean;
}): ReactElement {
  const [loaded, setLoaded] = useState(false);
  const sheet = human ? '/pets/picker-humans.webp' : '/pets/picker-animals.webp';
  const columns = human ? humanColumns.length : 11;
  // The original portraits cover loading, errors, and reduced motion.
  return (
    <svg width="100%" height="100%" viewBox="0 0 1 1" overflow="hidden">
      {(!live || !loaded) &&
        (human ? (
          <image
            href={`/pets/human-${String(row + 1).padStart(2, '0')}.webp`}
            width="1"
            height="1"
          />
        ) : (
          <image href="/pets/gallery.webp" x={-row} width={animalCatalog.length} height="1" />
        ))}
      {live && (
        <image
          href={sheet}
          width={columns}
          height={human ? humans.length : animalCatalog.length}
          x={-column}
          y={-row}
          onLoad={() => {
            setLoaded(true);
          }}
        />
      )}
    </svg>
  );
}

function PickerPortrait({
  appearance,
  motion,
  greeting,
}: {
  readonly appearance: Appearance;
  readonly motion: Motion;
  readonly greeting: boolean;
}): ReactElement {
  const portrait = useRef<HTMLSpanElement>(null);
  const kind = category(appearance);
  const row =
    kind === 'Animals'
      ? animalCatalog.findIndex((entry) => entry.appearance === appearance)
      : Number(appearance.split('-')[1]) - 1;
  const sequences =
    kind !== 'Animals'
      ? pickerSequences.illustration
      : appearance === 'owl'
        ? pickerSequences.owl
        : pickerSequences.animal;
  // Step through the nineteen slots out of order so neighbours rarely greet together.
  const stagger = greeting ? 0 : ((row * 7) % 19) * 205;
  const frame = useTimedFrames<number | Pose>(
    portrait,
    greeting ? sequences.greeting : sequences.preview,
    motion,
    stagger,
  );
  const live = motion === 'system';
  return (
    <span
      ref={portrait}
      aria-hidden
      className="pointer-events-none aspect-square w-16 max-w-full shrink-0"
    >
      {typeof frame === 'number' ? (
        <PickerSprite key={motion} row={row} column={frame} human={false} live={live} />
      ) : (
        <IllustrationFrame appearance={appearance} label="" box="size-full" pose={frame}>
          {kind === 'Humans' ? (
            <PickerSprite
              key={motion}
              row={row}
              column={humanColumns.indexOf(frame)}
              human
              live={live}
            />
          ) : null}
        </IllustrationFrame>
      )}
    </span>
  );
}

export function PetPortraitChoice({
  group,
  name,
  appearance,
  checked,
  onSelect,
  motion,
}: {
  readonly group: string;
  readonly name: string;
  readonly appearance: Appearance;
  readonly checked: boolean;
  readonly onSelect: () => void;
  readonly motion: Motion;
}): ReactElement {
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const greeting = motion === 'system' && (over || focused);
  return (
    <label
      onPointerEnter={(event) => {
        setOver(event.pointerType !== 'touch');
      }}
      onPointerLeave={() => {
        setOver(false);
      }}
      onPointerCancel={() => {
        setOver(false);
      }}
      onFocus={() => {
        setFocused(!over);
      }}
      onBlur={() => {
        setFocused(false);
      }}
      className="relative flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-md border border-divider bg-surface p-1 text-center hover:border-accent has-checked:border-accent has-checked:bg-accent/10 has-focus-visible:outline-2 has-focus-visible:outline-accent"
    >
      <input type="radio" className="sr-only" name={group} checked={checked} onChange={onSelect} />
      <PickerPortrait appearance={appearance} motion={motion} greeting={greeting} />
      <Text as="span" variant="caption" className="wrap-anywhere">
        {name}
      </Text>
      {checked ? (
        <span className="absolute right-1 top-1 text-accent-text" aria-hidden>
          <Icon icon={Check} size="sm" />
        </span>
      ) : null}
    </label>
  );
}
