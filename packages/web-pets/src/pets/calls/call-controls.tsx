import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { cn, Icon, Text } from '@nix/ui';
import { AudioLines, Check, Phone, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
  type ReactElement,
  type RefObject,
  type MouseEventHandler,
} from 'react';
import type { PetProfile } from '@nix/api-client';
import { PetAvatar, type PetAnimationState } from '../pet-avatar';
import { durationLabel } from './media-controls';

const press =
  'inline-flex shrink-0 cursor-pointer select-none flex-col items-center justify-center rounded-full outline-none transition duration-150 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-call-light focus-visible:ring-offset-2 focus-visible:ring-offset-call-base active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-default disabled:opacity-45';
const glass =
  'bg-call-light/15 text-call-light ring-1 ring-inset ring-call-light/15 backdrop-blur-lg enabled:hover:bg-call-light/25';
/** Only the caller area handles a pull. Controls and approval sheets retain native scrolling. */
export function CallerArea({
  children,
  canMinimize,
  landscape,
  onMinimize,
}: {
  readonly children: ReactNode;
  readonly canMinimize: boolean;
  readonly landscape: boolean;
  readonly onMinimize: () => void;
}): ReactElement {
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  function reset(event: PointerEvent<HTMLDivElement>) {
    origin.current = null;
    event.currentTarget.style.removeProperty('translate');
  }
  function pull(event: PointerEvent<HTMLDivElement>) {
    const start = origin.current;
    if (!start || !canMinimize || start.id !== event.pointerId) {
      reset(event);
      return;
    }
    const distance = event.clientY - start.y;
    const sideways = Math.abs(event.clientX - start.x);
    if (distance < -10 || sideways > Math.max(10, distance)) {
      reset(event);
      return;
    }
    if (event.type === 'pointerup') {
      reset(event);
      // A deliberate vertical pull of one handset button's height.
      if (distance >= 72 && distance > sideways * 1.5) onMinimize();
    } else if (!reduceMotion) {
      event.currentTarget.style.translate = `0 ${String(Math.min(24, Math.max(0, distance / 4)))}px`;
    }
  }
  return (
    <div
      className={cn(
        'flex min-w-0 shrink-0 grow items-center justify-center gap-2 text-center',
        !landscape && 'flex-col',
        canMinimize && 'touch-pan-x touch-pinch-zoom select-none',
      )}
      onPointerDown={(event) => {
        reset(event);
        if (canMinimize && event.isPrimary && event.pointerType === 'touch')
          origin.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={pull}
      onPointerUp={pull}
      onPointerCancel={reset}
      onLostPointerCapture={reset}
    >
      {children}
    </div>
  );
}

export function RoundButton({
  glyph,
  label,
  onClick,
  selected,
  disabled = false,
  small = false,
  buttonRef,
}: {
  readonly glyph: LucideIcon;
  readonly label: string;
  readonly onClick: MouseEventHandler<HTMLButtonElement>;
  readonly selected?: boolean | undefined;
  readonly disabled?: boolean;
  readonly small?: boolean;
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
}): ReactElement {
  const compact = useMediaQuery('(max-height: 45rem)');
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      aria-label={label}
      aria-pressed={selected}
      title={label}
      onClick={onClick}
      className={cn(press, 'gap-2', !small && 'rounded-lg self-start')}
    >
      <span
        className={cn(
          'flex items-center justify-center rounded-full transition-colors',
          small ? 'size-(--control-lg)' : compact ? 'size-15' : 'size-20',
          selected ? 'bg-call-light text-call-base' : glass,
        )}
      >
        <Icon icon={glyph} size={small ? 'md' : 'lg'} className={small ? '' : 'size-8'} />
      </span>
      {!small ? (
        <Text as="span" variant="bodySmall" className="font-medium text-call-light">
          {label}
        </Text>
      ) : null}
    </button>
  );
}

export function Handset({
  buttonRef,
  label,
  onClick,
  start = false,
  disabled = false,
  small = false,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly start?: boolean;
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
  readonly disabled?: boolean;
  readonly small?: boolean;
}): ReactElement {
  const compact = useMediaQuery('(max-height: 45rem)');
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        press,
        small ? 'size-(--control-lg)' : compact ? 'size-16' : 'size-21',
        start ? 'bg-call-connect' : 'bg-call-end',
        'text-call-light ring-1 ring-inset ring-call-light/15',
      )}
    >
      <Icon
        icon={Phone}
        size={small ? 'md' : 'lg'}
        className={cn('fill-current', !start && 'rotate-135', !small && 'size-9')}
      />
    </button>
  );
}

export function CallTime({
  started,
  small = false,
}: {
  readonly started: number;
  readonly small?: boolean;
}): ReactElement {
  const [elapsed, setElapsed] = useState(() => performance.now() - started);
  useEffect(() => {
    const tick = setInterval(() => {
      setElapsed(performance.now() - started);
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, [started]);
  return (
    <Text
      as="span"
      variant={small ? 'bodySmall' : 'h4'}
      className={cn('font-normal tabular-nums', small ? 'text-call-live' : 'text-call-light/85')}
    >
      {durationLabel(elapsed)}
    </Text>
  );
}

export function Portrait({
  pet,
  state,
  compact = false,
}: {
  readonly pet: PetProfile;
  readonly state: PetAnimationState;
  readonly compact?: boolean;
}): ReactElement {
  return (
    <div
      className={cn(
        'relative mx-auto flex shrink-0 items-center justify-center rounded-full bg-linear-to-b from-call-light/25 to-call-light/5 ring-1 ring-inset ring-call-light/25',
        compact ? 'size-27' : 'size-44',
      )}
    >
      {state === 'speaking' || state === 'thinking' ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full ring-2 ring-call-light/40 motion-safe:animate-pulse"
        />
      ) : null}
      <PetAvatar
        appearance={pet.appearance}
        label={pet.name}
        size={compact ? 'regular' : 'preview'}
        state={state}
      />
    </div>
  );
}

interface Chooser extends MediaDevices {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>;
}

export function AudioControls({
  player,
  toggleOutput,
  close,
}: {
  readonly player: RefObject<HTMLAudioElement | null>;
  readonly toggleOutput: () => Promise<void>;
  readonly close: () => void;
}): ReactElement {
  const [message, setMessage] = useState('');
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    const element = player.current;
    if (!element) return;
    const sync = () => {
      setSilent(element.muted || element.paused);
    };
    sync();
    element.addEventListener('volumechange', sync);
    element.addEventListener('playing', sync);
    return () => {
      element.removeEventListener('volumechange', sync);
      element.removeEventListener('playing', sync);
    };
  }, [player]);
  const devices: Chooser = navigator.mediaDevices;
  async function choose() {
    const element = player.current;
    if (!element || !devices.selectAudioOutput) return;
    try {
      const route = await devices.selectAudioOutput();
      if (element !== player.current) return;
      await element.setSinkId(route.deviceId);
      setMessage('Audio output changed.');
    } catch {
      setMessage('Your audio output stayed the same.');
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <Text variant="h4" as="h3" className="text-call-light">
        Audio
      </Text>
      <button
        type="button"
        className={cn(press, glass, 'min-h-(--control-lg) flex-row gap-2 px-4')}
        onClick={() => {
          void toggleOutput().catch(() => {
            setMessage('Audio is blocked. Check your browser permissions.');
          });
        }}
      >
        <Icon icon={silent ? Volume2 : VolumeX} size="sm" />
        <Text as="span" variant="body" className="text-call-light">
          {silent ? 'Play audio' : 'Mute companion'}
        </Text>
      </button>
      {typeof devices.selectAudioOutput === 'function' &&
      typeof HTMLMediaElement.prototype.setSinkId === 'function' ? (
        <button
          type="button"
          className={cn(press, glass, 'min-h-(--control-lg) flex-row gap-2 px-4')}
          onClick={() => {
            void choose();
          }}
        >
          <Icon icon={AudioLines} size="sm" />
          <Text as="span" variant="body" className="text-call-light">
            Choose audio output
          </Text>
        </button>
      ) : (
        <Text variant="bodySmall" className="text-call-light/85">
          Use your device’s audio controls to choose a speaker or headphones.
        </Text>
      )}
      {message ? (
        <Text variant="note" role="status" className="text-call-light">
          {message}
        </Text>
      ) : null}
      <button
        type="button"
        className={cn(press, glass, 'min-h-(--control-lg) flex-row gap-2 px-4')}
        onClick={close}
      >
        <Icon icon={Check} size="sm" />
        <Text as="span" className="text-call-light">
          Done
        </Text>
      </button>
    </div>
  );
}
