import { useId, type ReactElement } from 'react';
import type { blobs } from './styles';
import type { Pose } from './companion-poses';

const ink = 'rgb(40 32 57)';

type BlobShape = (typeof blobs)[number];

// Accessories stay in their own colours when the body is recoloured.
function Ornament({ name }: { readonly name: BlobShape[1] }): ReactElement {
  switch (name) {
    case 'Dew':
      return (
        <g fill="lightcyan">
          <path d="M59 26Q72 20 76 31Q69 41 57 33Z" />
          <path d="M54 29Q46 17 40 23Q35 36 54 34Z" />
          <circle cx="56" cy="31" r="4" fill="gold" />
        </g>
      );
    case 'Mochi':
      return (
        <g>
          <path fill="mediumseagreen" d="M46 28Q49 10 74 16Q66 33 46 28Z" />
          <path d="M49 27L63 21" />
          <g fill="mistyrose">
            {[0, 72, 144, 216, 288].map((angle) => (
              <ellipse
                key={angle}
                transform={`rotate(${String(angle)} 45 25)`}
                cx="45"
                cy="19"
                rx="4"
                ry="5"
              />
            ))}
          </g>
          <circle fill="gold" cx="45" cy="25" r="3" />
        </g>
      );
    case 'Fizz':
      return (
        <g fill="honeydew">
          <circle cx="66" cy="26" r="7" />
          <circle cx="78" cy="16" r="4" />
          <circle cx="80" cy="32" r="3" />
          <path stroke="mediumaquamarine" d="M65 30Q69 30 70 26" />
        </g>
      );
    case 'Wisp':
      return <path fill="lemonchiffon" d="M67 17A11 11 0 1 0 77 34Q61 35 67 17Z" />;
    case 'Sunny':
      return (
        <g fill="gold" strokeWidth="1.3">
          <circle cx="28" cy="16" r="3" />
          <circle cx="66" cy="10" r="3" />
          <circle cx="92" cy="30" r="3" />
        </g>
      );
    case 'Ripple':
      return <path fill="lightcyan" d="M38 30Q52 14 81 18Q73 22 69 31Q60 24 55 32Q47 24 38 30Z" />;
    case 'Pudding':
      return (
        <g>
          <path
            fill="sienna"
            d="M23 34C23 18 77 18 77 34Q68 32 67 39Q61 44 59 34Q49 31 42 35Q36 40 32 34Z"
          />
          <path fill="none" d="M51 18Q51 9 59 6" />
          <circle fill="crimson" cx="50" cy="20" r="7" />
          <circle fill="white" stroke="none" cx="48" cy="17" r="2" />
        </g>
      );
    case 'Pip':
      return (
        <g fill="yellowgreen">
          <path d="M50 29Q29 28 26 12Q49 8 50 29Q52 9 74 12Q72 30 50 29Z" />
          <path fill="none" d="M36 18L50 29L64 18" />
        </g>
      );
    case 'Petal':
      return (
        <g fill="lemonchiffon">
          <circle cx="43" cy="35" r="2.5" />
          <circle cx="50" cy="32" r="3" />
          <circle cx="57" cy="35" r="2.5" />
        </g>
      );
    case 'Tofu':
      return (
        <g>
          <path fill="seagreen" d="M53 22H69L74 28L59 32Z" />
          <path fill="mediumseagreen" d="M47 19L50 28L41 31L38 22Z" />
          <path fill="coral" d="M60 16L64 22L56 26L52 21Z" />
        </g>
      );
    case 'Comet':
      return <path fill="gold" d="M64 18L68 26L77 27L70 34L71 42L63 38L55 42L57 33L50 26L60 26Z" />;
    case 'Bramble':
      return (
        <g strokeWidth="3.5" stroke="indigo">
          <path d="M61 32L72 40M63 39L71 31" />
          <path stroke="lavender" strokeWidth="1.5" d="M61 32L72 40M63 39L71 31" />
        </g>
      );
    case 'Pebble':
      return (
        <g fill="aliceblue">
          <path d="M56 27Q68 18 76 29L67 35Z" />
          <path d="M56 27L66 27L76 29M66 27L67 35" />
        </g>
      );
    case 'Heart':
      return <path fill="pink" d="M68 38Q50 26 61 23Q66 22 68 27Q72 18 78 24Q83 30 68 38Z" />;
    case 'Nimbus':
      return <path fill="gold" d="M65 19L80 18L72 28H80L62 43L66 32H59Z" />;
    case 'Ember':
      return (
        <path
          fill="gold"
          d="M43 33Q40 24 53 11Q51 23 60 29L62 24Q67 34 54 38Q58 32 51 28Q51 33 43 33Z"
        />
      );
    case 'Bell':
      return (
        <g>
          <path fill="tomato" d="M30 31Q49 22 70 31L74 38Q50 31 26 38Z" />
          <circle cx="50" cy="32" r="6" fill="gold" />
          <path d="M50 34V38" />
        </g>
      );
    case 'Orbit':
      return (
        <g>
          <circle cx="50" cy="12" r="8" fill="khaki" />
          <ellipse cx="50" cy="12" rx="15" ry="3.5" fill="none" transform="rotate(-22 50 12)" />
        </g>
      );
    case 'Crown':
      return (
        <g fill="lemonchiffon">
          <circle cx="9" cy="22" r="4" />
          <circle cx="91" cy="22" r="4" />
          <path fill="crimson" d="M50 22L56 30L50 38L44 30Z" />
        </g>
      );
  }
}

// Body, expression and prop are separate so the ornament and iris colours
// remain independent of both the outline and the animated hand positions.
const movement: Partial<Record<Pose, string>> = {
  blink: 'translate(0 2) scale(1 .976)',
  talk: 'translate(0 -1)',
  smile: 'translate(0 -2)',
  round: 'translate(1 0)',
  greet: 'rotate(4 50 80)',
  wave: 'rotate(-4 50 80)',
  hello: 'translate(0 -3) rotate(3 50 60)',
  listen: 'rotate(-4 50 58)',
  tilt: 'translate(2.5 0) rotate(-11 50 58)',
  think: 'rotate(5 50 60)',
  ponder: 'rotate(-7 50 60)',
  reflect: 'translate(0 4) scale(1 .95)',
  ask: 'translate(0 -1)',
  lean: 'translate(-2 -2) scale(1.04 1.02)',
  read: 'translate(0 3) scale(1 .96)',
  write: 'rotate(-3 50 65)',
  jot: 'rotate(3 50 65)',
  idea: 'translate(0 -3)',
  crouch: 'translate(-2 16) scale(1.04 .82)',
  jump: 'translate(3 -2) scale(.94 .88)',
  cheer: 'translate(0 -3)',
  sad: 'translate(0 6) scale(1 .935)',
  bow: 'translate(-1 16) scale(1.02 .81)',
};

function Paw({
  x,
  y,
  angle,
  colour,
}: {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly colour: string;
}): ReactElement {
  return (
    <g
      transform={`translate(${String(x)} ${String(y)}) rotate(${String(angle)})`}
      strokeWidth="1.7"
    >
      <ellipse fill={colour} rx="6.4" ry="8.2" />
      <path fill="white" opacity=".7" stroke="none" d="M-4 -2Q-2 -8 1 -5Q-1 -5 -4 -2Z" />
    </g>
  );
}

function Gesture({
  pose,
  colour,
}: {
  readonly pose: Pose;
  readonly colour: string;
}): ReactElement | null {
  switch (pose) {
    case 'greet':
    case 'wave':
    case 'hello':
    case 'listen':
    case 'tilt':
      return (
        <Paw
          x={pose === 'tilt' ? 23 : pose === 'listen' ? 20 : 16}
          y={pose === 'hello' ? 42 : pose === 'wave' ? 52 : 61}
          angle={pose === 'hello' ? -44 : pose === 'wave' ? -10 : -25}
          colour={colour}
        />
      );
    case 'think':
    case 'ponder':
    case 'reflect':
      return (
        <Paw
          x={pose === 'ponder' ? 52 : 43}
          y={pose === 'reflect' ? 76 : 73}
          angle={-45}
          colour={colour}
        />
      );
    case 'ask':
    case 'lean':
    case 'cheer':
    case 'crouch':
    case 'jump': {
      const raised = pose === 'jump' || pose === 'cheer';
      const x = raised ? 14 : pose === 'crouch' ? 30 : 44;
      const y = pose === 'jump' ? 36 : pose === 'cheer' ? 54 : pose === 'lean' ? 73 : 77;
      return (
        <>
          <Paw x={x} y={y} angle={raised ? -35 : 38} colour={colour} />
          <Paw x={100 - x} y={y} angle={raised ? 35 : -38} colour={colour} />
        </>
      );
    }
    case 'book':
    case 'read':
    case 'write':
    case 'jot':
    case 'idea': {
      const tip = pose === 'jot' ? 46 : pose === 'write' ? 39 : pose === 'idea' ? 25 : 34;
      const top = pose === 'idea' ? 68 : 81;
      return (
        <g strokeWidth="1.55">
          <path fill="sienna" d="M26 72L50 77L74 72L71 90L50 94L29 90Z" />
          <path fill="cornsilk" d="M28 70Q41 69 50 75Q58 69 72 70L69 87Q59 86 50 91Q41 86 31 87Z" />
          <path d="M50 75V91M55 78L66 75M55 83L64 80" fill="none" opacity=".56" />
          <Paw colour={colour} x={73} y={82} angle={18} />
          <g
            transform={`translate(${String(tip)} ${String(top)}) rotate(${pose === 'idea' ? '-14' : '-57'})`}
          >
            <path fill="gold" d="M-2.5 -23H2.5V-4L0 1L-2.5 -4Z" />
            <path d="M-2 -18H2" />
          </g>
          <Paw colour={colour} x={tip - (pose === 'idea' ? 4 : 9)} y={top - 4} angle={-22} />
        </g>
      );
    }
    default:
      return null;
  }
}

export function Blob({
  shape,
  colour,
  pose,
}: {
  readonly shape: BlobShape;
  readonly colour: string;
  readonly pose: Pose;
}): ReactElement {
  const id = useId();
  const [, name, , , outline] = shape;
  const rgb = Number.parseInt(colour.slice(1), 16);
  const brightness = (rgb >> 16) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114;
  const face = brightness < 130 ? 'white' : ink;
  const happy = pose === 'jump' || pose === 'hello' || pose === 'idea';
  const closed = pose === 'blink' || pose === 'reflect' || pose === 'bow';
  const lookingDown = pose === 'read' || pose === 'jot' || pose === 'write' || pose === 'sad';
  const lookX =
    pose === 'think' || pose === 'listen' ? -1.4 : pose === 'ponder' || pose === 'tilt' ? 1.4 : 0;
  const lookY = lookingDown ? 1.25 : lookX !== 0 ? -1 : 0;
  const sad = pose === 'sad' || pose === 'bow';
  const open = pose === 'smile' || pose === 'cheer' || pose === 'wave' || happy;
  const round = pose === 'round' || pose === 'tilt' || pose === 'ask' || pose === 'ponder';

  const grin = ['Sunny', 'Fizz', 'Ember', 'Comet', 'Nimbus'].includes(name);
  const pout = ['Wisp', 'Tofu', 'Pebble', 'Bramble', 'Mochi'].includes(name);
  const y = name === 'Heart' ? 51 : name === 'Petal' ? 53 : 56;
  return (
    <g strokeWidth="1.9" transform={movement[pose]}>
      <defs>
        <clipPath id={id}>
          <path d={outline} />
        </clipPath>
      </defs>
      <path d={outline} fill={colour} data-body="" />
      <g clipPath={`url(#${id})`} stroke="none">
        <path fill={ink} opacity=".22" d="M0 48Q26 94 66 71Q86 59 74 12L100 0V100H0Z" />
        <path
          d={outline}
          transform="translate(-2 -4)"
          fill="none"
          stroke={ink}
          strokeWidth="8"
          opacity=".12"
        />
        <path
          d={outline}
          transform="translate(3 4)"
          fill="none"
          stroke="white"
          strokeWidth="4"
          opacity=".37"
        />
        <path d="M23 43Q25 37 34 36Q40 37 33 40L27 45Q21 47 23 43" fill="white" opacity=".85" />
        <circle cx="38" cy="35" r="1.6" fill="white" opacity=".85" />
      </g>
      <path d={outline} strokeWidth="2.1" fill="none" />
      <g strokeWidth="1.55">
        <Ornament name={name} />
      </g>
      <g
        transform={`translate(50 ${String(y + (pose === 'bow' ? 5 : lookingDown ? 2 : pose === 'lean' ? -2 : 0))})`}
      >
        {[-1, 1].map((side) => (
          <g key={side} transform={`translate(${String(side * 14)} 0)`}>
            <ellipse
              cy="9"
              cx={side * 5}
              rx="6"
              ry="2.8"
              fill="salmon"
              opacity=".76"
              stroke="none"
            />
            <path
              d="M-2 1L-1 -1M1 1L2 -1"
              transform={`translate(${String(side * 5)} 9)`}
              stroke="mistyrose"
              strokeWidth=".85"
            />
            {happy || closed ? (
              <path
                data-expression=""
                d={happy ? 'M-6 2Q0 -7 6 2' : 'M-6 1Q0 7 6 1'}
                fill="none"
                stroke={face}
                strokeWidth="3"
              />
            ) : (
              <g>
                <ellipse cy="0" rx="8" ry="9.4" fill="white" strokeWidth="1.2" />
                <g transform={`translate(${String(lookX)} ${String(lookY)})`}>
                  <ellipse rx="6.4" ry={lookY ? 7.65 : 8.6} fill={ink} stroke="none" />
                  <path
                    fill={colour}
                    data-iris=""
                    stroke="none"
                    d="M-5 1Q0 6 5 1Q5 8 0 8Q-5 8 -5 1Z"
                  />
                  <path fill="white" opacity=".48" stroke="none" d="M-4 4Q0 7 4 4Q0 11 -4 4Z" />
                  <circle cx="-2.7" cy="-4" r="2.6" fill="white" stroke="none" />
                  <circle cx="3" cy="2" r="1.35" fill="white" stroke="none" />
                </g>
                <path
                  transform={`scale(${String(side)} 1)`}
                  d="M-8 -1Q-6 -11 4 -9L9 -11L8 -8L11 -8L8 -5L8 -1Q4 -13 -8 -1Z"
                  fill={ink}
                  strokeWidth=".8"
                />
              </g>
            )}
          </g>
        ))}
        <g stroke={face} data-expression="" strokeWidth="1.65">
          {sad ? (
            <path d="M-4 9Q0 4 4 9" fill="none" />
          ) : round ? (
            <ellipse cy="8" rx="2.7" ry="3.1" fill="maroon" />
          ) : pose === 'talk' ? (
            <path fill="lightpink" d="M-4 6H4Q0 13 -4 6Z" />
          ) : open || (grin && pose === 'rest') ? (
            <g>
              <path d="M-5 5Q0 7 5 5C4 15 -4 15 -5 5Z" fill="maroon" />
              <path fill="lightpink" stroke="none" d="M-3 10Q0 7 3 10Q0 14 -3 10Z" />
            </g>
          ) : (
            <path
              fill="none"
              d={
                pose === 'read' || pose === 'jot' || pose === 'write'
                  ? 'M-2 7H2'
                  : pout
                    ? 'M-5 6Q-3 10 0 6Q3 10 5 6'
                    : 'M-4 6Q0 11 4 6'
              }
            />
          )}
        </g>
      </g>
      <Gesture pose={pose} colour={colour} />
    </g>
  );
}
