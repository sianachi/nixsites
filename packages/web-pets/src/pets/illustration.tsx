import { useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { Blob } from './blob';
import { cells, useCompanionPose, type Pose } from './companion-poses';
import { blobs, humans } from './styles';
import type { PetAnimationState } from './pet-avatar';

const ink = 'rgb(40 32 57)';
const width = 192;
const height = 208;
const columns = 5;
const rows = 5;

// Show a small still in message history. While a live sheet
// loads, keep the same pose visible, including when the request fails.
function HumanSprite({
  code,
  pose,
  portrait,
}: {
  readonly code: string;
  readonly pose: Pose;
  readonly portrait: boolean;
}): ReactElement {
  const [ready, setReady] = useState(false);
  // Noir and Kit wink in the first talking cell. Keep the wink for greetings.
  const winks = code === '03' || code === '09';
  const cell =
    winks && pose === 'talk' ? cells.smile : winks && pose === 'greet' ? cells.talk : cells[pose];
  const x = (cell % columns) * width;
  const y = Math.floor(cell / columns) * height;
  return (
    <>
      {(!ready || portrait) && (
        <image
          href={`/pets/human-${code}.webp`}
          x="4"
          y="0"
          width="92"
          height="100"
          preserveAspectRatio="none"
        />
      )}
      {!portrait && (
        <svg
          x="4"
          y="0"
          width="92"
          height="100"
          overflow="hidden"
          preserveAspectRatio="none"
          viewBox={[x, y, width, height].join(' ')}
        >
          <image
            href={`/pets/human-${code}-atlas.webp`}
            width={width * columns}
            height={height * rows}
            onLoad={() => {
              setReady(true);
            }}
          />
        </svg>
      )}
    </>
  );
}

function Accent({ pose }: { readonly pose: Pose }): ReactElement | null {
  switch (pose) {
    case 'jump':
    case 'cheer':
    case 'idea':
    case 'hello':
      return (
        <g
          fill="khaki"
          strokeWidth="1.45"
          transform={pose === 'jump' ? 'translate(0 -5)' : 'translate(0 1)'}
        >
          <path d="M86 9Q87 17 94 18Q87 19 86 27Q84 19 78 18Q84 17 86 9Z" />
          <path d="M12 22L14 27L19 29L14 31L12 36L10 31L5 29L10 27Z" />
        </g>
      );
    case 'listen':
    case 'tilt':
      return (
        <g fill="none" strokeWidth="2.6">
          <path d="M15 36Q11 41 15 46" />
          {pose === 'tilt' && <path d="M10 31Q2 40 10 51" />}
        </g>
      );
    case 'think':
    case 'ponder':
    case 'reflect':
      return (
        <g fill="white" strokeWidth="1.55">
          <circle cx="72" cy="22" r="2.6" />
          {pose !== 'think' && <circle cx="81" cy="14" r="3.7" />}
          {pose === 'reflect' && <circle cx="92" cy="8" r="5" />}
        </g>
      );
    case 'ask':
    case 'lean':
      return (
        <g transform={pose === 'lean' ? 'translate(0 -3)' : undefined} strokeWidth="1.8">
          <path fill="lemonchiffon" d="M78 22C68 6 96 1 96 17Q96 29 83 27L76 31Z" />
          <path
            strokeWidth="2.4"
            fill="none"
            d="M82 15C82 10 90 11 89 15Q89 17 86 18V19M86 23h.1"
          />
        </g>
      );
    case 'sad':
    case 'bow':
      return (
        <g transform={pose === 'bow' ? 'translate(2 9)' : undefined} strokeWidth="1.4">
          <path fill="lightskyblue" d="M84 15Q73 29 84 30Q94 29 84 15Z" />
          <path stroke="white" d="M82 27L81 25" />
        </g>
      );
    default:
      return null;
  }
}

export function Illustration({
  appearance,
  state,
  motion,
  label,
  box,
}: {
  readonly appearance: string;
  readonly state: PetAnimationState;
  readonly motion: 'system' | 'reduced';
  readonly label: string;
  readonly box: string;
}): ReactElement {
  const subject = useRef<SVGSVGElement>(null);
  const pose = useCompanionPose(subject, state, motion);
  return (
    <IllustrationFrame
      ref={subject}
      appearance={appearance}
      pose={pose}
      portrait={motion === 'reduced' && state === 'idle'}
      label={label}
      box={box}
    />
  );
}

// The small picker sprite can replace the full human sheet without losing
// the shadow, gesture accents or the blob's live colour.
export function IllustrationFrame({
  ref,
  appearance,
  pose,
  portrait = false,
  label,
  box,
  children,
}: {
  readonly ref?: Ref<SVGSVGElement>;
  readonly appearance: string;
  readonly pose: Pose;
  readonly portrait?: boolean;
  readonly label: string;
  readonly box: string;
  readonly children?: ReactNode;
}): ReactElement {
  const [kind, key, hex = 'ffffff'] = appearance.split('-');
  const person = kind === 'human' ? humans.find(([code]) => code === key) : undefined;
  const shape = kind === 'blob' ? blobs.find(([code]) => code === key) : undefined;
  return (
    <svg
      ref={ref}
      viewBox="0 0 100 100"
      className={`${box} shrink-0`}
      role="img"
      aria-label={label}
      aria-hidden={label === '' ? true : undefined}
      stroke={ink}
      strokeWidth="2.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <ellipse
        cx="50"
        cy="94"
        rx={pose === 'jump' ? 20 : pose === 'crouch' ? 35 : 30}
        ry={pose === 'jump' ? 2.5 : 4}
        stroke="none"
        fill={ink}
        opacity={pose === 'jump' ? '.08' : '.14'}
      />
      {children ??
        (person ? (
          <HumanSprite
            key={person[0] + (portrait ? '-still' : '-live')}
            code={person[0]}
            pose={pose}
            portrait={portrait}
          />
        ) : shape ? (
          <Blob shape={shape} colour={'#' + hex} pose={pose} />
        ) : null)}
      <Accent pose={pose} />
    </svg>
  );
}
