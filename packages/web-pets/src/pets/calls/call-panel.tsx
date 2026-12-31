import { guardUnsavedWork } from '@nix/web-foundation/lib/pending-work';
import { readReadWithoutAsking } from '@nix/web-foundation/lib/device-preferences';
import { isReadCall } from '@nix/companion/tool-args';
import { useMediaQuery } from '@nix/web-foundation/layout/viewport';
import { Button, Checkbox, cn, floatingSurface, Icon, Text } from '@nix/ui';
import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import {
  BellRing,
  Captions,
  ChevronDown,
  Ellipsis,
  Hand,
  History,
  MessageCircle,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  Phone,
  SlidersHorizontal,
  Video,
  VideoOff,
  Volume2,
  X,
} from 'lucide-react';
import {
  AudioControls,
  CallerArea,
  CallTime,
  Handset,
  Portrait,
  RoundButton,
} from './call-controls';
import { useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import { PetAvatar } from '../pet-avatar';
import { Assist, Pointer, parseAssist, type Tool } from './assist';
import { isWebRead, parseWorkspaceCall } from './workspace-actions';
import { ChatReview } from './chat-review';
import { AfterCall, SavedCalls } from './call-history';
import {
  Billing,
  VoiceApprovalSetting,
  AllowEverythingSetting,
  useAllowEverything,
  useCallReadPreference,
  effectivePayer,
  eligible,
  useCallInfo,
  useCallPreferences,
  type CallPayer,
} from './call-settings';
import { durationLabel, Preview } from './media-controls';
import type { CallLaunch } from './media-host';
import type { PanelProps } from './media-panel';
import { startVoice, type Caption, type Finished, type Visual, type Voice } from './voice';

function devices(): MediaDevices | undefined {
  return navigator.mediaDevices;
}
function supportsVoice() {
  return (
    typeof RTCPeerConnection === 'function' &&
    typeof devices()?.getUserMedia === 'function' &&
    typeof AbortSignal.any === 'function'
  );
}
type Phase = 'setup' | 'connecting' | 'active' | 'ending' | 'finished';

export function CallPanel({
  workspaceId,
  launch,
  modal,
  landscape,
  minimized,
  onMinimize,
  onClose,
}: PanelProps & {
  readonly launch: CallLaunch;
  readonly modal: boolean;
  readonly landscape: boolean;
}): ReactElement {
  const client = useApiClient();
  // Leave room for three caption lines, the browser bars and the phone's safe areas.
  const compact = useMediaQuery('(max-height: 49rem)');
  const shortScreen = useMediaQuery('(max-height: 56rem)');
  const { pet } = launch;
  const audio = useRef<HTMLAudioElement>(null);
  const session = useRef<Voice | null>(null);
  const [voice, setVoice] = useState<Voice | null>(null);
  const [phase, setPhase] = useState<Phase>('setup');
  const [history, setHistory] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [automatic, setAutomatic] = useState(launch.applyWithoutAsking);
  const apply = useRef(automatic);
  const [seconds, setSeconds] = useState(0);
  const [video, setVideo] = useState(false);
  const [muted, setMuted] = useState(false);
  const [spoken, setSpoken] = useState('');
  const [caption, setCaption] = useState<Caption | null>(null);
  const [visual, setVisual] = useState<{ stream: MediaStream; source: Visual } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [held, setHeld] = useState(launch.held);
  const reviewRequired = useRef(launch.held);
  function requireReview() {
    reviewRequired.current = true;
    setHeld(true);
  }
  const [tool, setTool] = useState<Tool | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const [point, setPoint] = useState<ComponentProps<typeof Pointer>['name'] | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [facts, setFacts] = useState<readonly string[]>([]);
  const access = useCallInfo();
  const options = useCallPreferences();
  const mode = useAllowEverything(workspaceId, pet.id);
  const readWithoutAsking = useCallReadPreference();
  const { minutes, keep } = options.value;
  const [attemptPayer, setAttemptPayer] = useState<CallPayer | null>(null);
  const payer = attemptPayer ?? effectivePayer(access.info, options.value.payer);
  const active = phase === 'active';
  const snug = compact || (active && shortScreen);
  const connecting = phase === 'connecting';
  const setup = phase === 'setup';
  const sharingSupported = typeof devices()?.getDisplayMedia === 'function';
  const writable = launch.workspaceAccess && !launch.scope?.readOnly;
  const canStart = supportsVoice() && eligible(access.info, payer);
  const payerLabel = payer === 'instance' ? 'Instance' : 'Personal';
  // Only the caller can decide what to keep. Block app updates through the final review.
  useEffect(() => (setup ? undefined : guardUnsavedWork()), [setup]);
  useEffect(() => {
    const hide = () => {
      session.current?.end();
      onClose();
    };
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      session.current?.end();
    };
  }, [onClose]);
  useEffect(() => {
    if (!point) return;
    const timer = setTimeout(() => {
      setPoint(null);
    }, 7000);
    return () => {
      clearTimeout(timer);
    };
  }, [point]);
  function start() {
    if (!audio.current || !payer || !canStart || session.current) return;
    setAttemptPayer(payer);
    setError('');
    setStatus('');
    setPhase('connecting');
    setMenu(null);
    const next = startVoice({
      client,
      workspaceId,
      petId: pet.id,
      workspaceAccess: launch.workspaceAccess,
      ...(launch.scope ? { scope: launch.scope } : {}),
      payer,
      minutes,
      audio: audio.current,
      onActive(limit, available) {
        setStarted(performance.now());
        setSeconds(limit);
        setVideo(available);
        setPhase('active');
      },
      onCaption(line) {
        setCaption(line);
        if (line.speaker === 'You') {
          setSpoken(line.text);
          setStatus('');
        }
      },
      onProblem: setError,
      onRequest(request) {
        const allowEverything = launch.workspaceAccess && mode.read();
        const shortcut = parseAssist(request.args)?.action;
        const args = shortcut ? null : parseWorkspaceCall(request.args);
        const automaticRead =
          !allowEverything &&
          launch.workspaceAccess &&
          !reviewRequired.current &&
          readReadWithoutAsking() &&
          (shortcut === 'current_item' ||
            (args !== null &&
              isReadCall(args.operation, args.query) &&
              !isWebRead(args) &&
              args.operation !== 'look' &&
              args.operation !== 'run_action'));
        setNeedsReview(false);
        setTool({
          ...request,
          automatic: apply.current || allowEverything,
          allowEverything,
          automaticRead,
        });
      },
      onVisual(stream, source) {
        // A frame can still influence the call after sharing stops. Cancelling the
        // browser picker before it hands us a stream has no such effect.
        if (stream) requireReview();
        setVisual(stream && source ? { stream, source } : null);
      },
      onEnding() {
        setPhase('ending');
        setError('');
        setPoint(null);
        setTool(null);
        onMinimize(false);
      },
      onFinish(result) {
        setFinished(result);
        setPhase('finished');
        session.current = null;
      },
      onFailure(message) {
        setError(message);
        setPhase('setup');
        session.current = null;
        setVoice(null);
        access.reload();
      },
    });
    session.current = next;
    setVoice(next);
  }
  function share(source: Visual) {
    if (!voice || tool || sharing || visual) return;
    setSharing(true);
    setError('');
    void voice.share(source).finally(() => {
      setSharing(false);
    });
  }
  function stageFact(text: string) {
    if (
      launch.memoryMode === 'off' ||
      facts.length >= 12 ||
      /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\u2028\u2029]/u.test(text)
    )
      return false;
    setFacts((list) => (list.includes(text) ? list : [...list, text]));
    return true;
  }
  const actionRef = useRef<HTMLButtonElement>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const [captions, setCaptions] = useState(true);
  const [menu, setMenu] = useState<'audio' | 'details' | 'chat' | null>(null);
  const [started, setStarted] = useState(0);
  const controls = useRef<HTMLDivElement>(null);
  const invoker = useRef<HTMLButtonElement | null>(null);
  const review = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (history || finished) review.current?.focus({ preventScroll: true });
  }, [history, finished]);
  function backToSetup() {
    setHistory(false);
    requestAnimationFrame(() => {
      historyButton.current?.focus({ preventScroll: true });
    });
  }
  function toggleMuted() {
    voice?.mute(!muted);
    setMuted(!muted);
  }
  function minimize(next: boolean) {
    setMenu(null);
    onMinimize(next);
    requestAnimationFrame(() => {
      actionRef.current?.focus({ preventScroll: true });
    });
  }
  function toggleMenu(which: 'audio' | 'details' | 'chat' | null, trigger?: HTMLButtonElement) {
    if (trigger) invoker.current = trigger;
    setMenu(which);
    requestAnimationFrame(() => {
      if (which && controls.current?.contains(document.activeElement)) return;
      (which ? controls.current : invoker.current)?.focus({ preventScroll: true });
    });
  }
  function end() {
    voice?.end();
  }
  const accessLabel = !launch.workspaceAccess
    ? 'Voice only'
    : launch.scope?.readOnly
      ? 'Read only'
      : launch.scope
        ? 'This note only'
        : 'Workspace access';
  const needsChoice = eligible(access.info, 'personal') && eligible(access.info, 'instance');
  const simpleSetup = setup && canStart && !needsChoice;
  const title = setup
    ? 'Companion call'
    : connecting
      ? 'Calling…'
      : active
        ? muted
          ? 'Microphone muted'
          : 'Nix Audio'
        : 'Ending call…';
  const reviewing = !!tool && needsReview;
  const sheetOpen = active && (!!menu || reviewing);
  const splitLayout = landscape && !sheetOpen;
  const state = connecting
    ? 'thinking'
    : reviewing
      ? 'awaiting-approval'
      : active
        ? caption?.speaker === 'Companion'
          ? 'speaking'
          : 'listening'
        : 'idle';
  useEffect(() => {
    if (tool && reviewing && !minimized && parseAssist(tool.args)?.action !== 'click')
      reviewRef.current?.focus({ preventScroll: true });
  }, [tool, reviewing, minimized]);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        (minimized && !menu) ||
        reviewing ||
        finished
      )
        return;
      if (menu) toggleMenu(null);
      else if (history) backToSetup();
      else if (setup) onClose();
      else if (active) {
        onMinimize(true);
        requestAnimationFrame(() => {
          actionRef.current?.focus({ preventScroll: true });
        });
      } else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
    };
  }, [menu, history, setup, active, onClose, onMinimize, finished, minimized, reviewing]);
  const reviewInChat = (
    <RoundButton
      small
      glyph={MessageCircle}
      label="Continue in chat"
      selected={menu === 'chat'}
      onClick={(event) => {
        toggleMenu(menu === 'chat' ? null : 'chat', event.currentTarget);
      }}
    />
  );
  const requestEditor =
    menu === 'chat' ? (
      <ChatReview
        workspaceId={workspaceId}
        launch={launch}
        spoken={spoken}
        onContinue={(open) => {
          if (!voice || voice.signal.aborted) return;
          open();
          setMenu(null);
          onMinimize(true);
        }}
        onDismiss={() => {
          toggleMenu(null);
        }}
      />
    ) : null;
  const inputControls = (
    <>
      <RoundButton
        small
        glyph={muted ? MicOff : Mic}
        selected={muted}
        label={muted ? 'Unmute' : 'Mute'}
        onClick={toggleMuted}
      />
      {visual ? (
        <RoundButton
          small
          selected
          glyph={visual.source === 'screen' ? MonitorOff : VideoOff}
          label={visual.source === 'screen' ? 'Stop sharing' : 'Stop camera'}
          onClick={() => {
            voice?.stopVisual();
          }}
        />
      ) : null}
    </>
  );
  if (finished || history)
    return (
      <div className="flex min-h-0 grow flex-col justify-end pt-4">
        <div
          ref={review}
          tabIndex={-1}
          className={`flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain rounded-t-call px-5 py-6 ${floatingSurface}`}
        >
          <div className="mx-auto h-1 w-12 rounded-full bg-muted/40" />
          <div className="flex items-center gap-3">
            <PetAvatar size="compact" appearance={pet.appearance} state="idle" label={pet.name} />
            <Text variant="h3" as="h2" truncate>
              {pet.name}
            </Text>
          </div>
          {finished ? (
            <AfterCall
              call={finished}
              mode={launch.memoryMode}
              initial={keep}
              facts={facts}
              workspaceId={workspaceId}
              onClose={onClose}
            />
          ) : (
            <>
              <Button variant="secondary" onClick={backToSetup}>
                Back to setup
              </Button>
              <SavedCalls workspaceId={workspaceId} petId={pet.id} />
            </>
          )}
        </div>
      </div>
    );
  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- Live captions arrive on the data channel and are rendered below. */}
      <audio ref={audio} autoPlay hidden />
      {minimized && active ? (
        <div className="flex max-w-full items-center gap-2 p-1.5">
          <button
            ref={actionRef}
            aria-label="Expand call"
            type="button"
            onClick={() => {
              minimize(false);
            }}
            className="flex min-h-(--control-lg) min-w-0 cursor-pointer items-center gap-2 rounded-full px-3 outline-none focus-visible:ring-2 focus-visible:ring-call-light"
          >
            <Icon
              icon={reviewing ? BellRing : Phone}
              size="sm"
              className="fill-current text-call-live"
            />
            <CallTime started={started} small />
            {reviewing ? (
              <Text as="span" variant="note" className="text-call-light">
                Review
              </Text>
            ) : null}
          </button>
          {!reviewing ? reviewInChat : null}
          {inputControls}
          <Handset label="End call" small onClick={end} />
          {requestEditor ? (
            <div
              ref={controls}
              tabIndex={-1}
              className={`absolute top-full left-1/2 mt-2 max-h-[74dvh] w-92 max-w-[95vw] -translate-x-1/2 overflow-y-auto overscroll-contain rounded-lg border border-divider p-4 shadow-lg outline-none ${floatingSurface}`}
            >
              {requestEditor}
            </div>
          ) : null}
        </div>
      ) : null}
      <div
        hidden={minimized}
        className={minimized ? 'hidden' : 'relative flex min-h-0 grow flex-col'}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
        >
          <div className="absolute -top-10 -right-24 size-96 rounded-full bg-call-light/10 blur-3xl" />
          <div className="absolute top-1/3 -left-40 size-96 rounded-full bg-accent/30 blur-3xl" />
        </div>
        {/* design-token-exempt: calls extend to a phone's safe area. */}
        <div
          className={cn(
            snug
              ? 'flex min-h-0 grow flex-col gap-1 overflow-y-auto overscroll-contain px-4 py-2'
              : 'flex min-h-0 grow flex-col gap-3 overflow-y-auto overscroll-contain px-6 pt-4 pb-3',
            sheetOpen && 'shrink-0',
          )}
        >
          <div className="grid shrink-0 grid-cols-3 items-center">
            <div className="flex justify-start">
              {setup ? (
                <RoundButton
                  small
                  buttonRef={historyButton}
                  glyph={History}
                  label="Saved calls"
                  onClick={() => {
                    setHistory(true);
                  }}
                />
              ) : active ? (
                <RoundButton
                  small
                  buttonRef={actionRef}
                  label="Minimize call"
                  glyph={ChevronDown}
                  onClick={() => {
                    minimize(true);
                  }}
                />
              ) : null}
            </div>
            <Text
              role="status"
              variant="bodySmall"
              className="text-center font-medium text-call-light/85"
            >
              {title}
            </Text>
            <div className="flex justify-end">
              {setup ? (
                <RoundButton small glyph={X} label="Close call setup" onClick={onClose} />
              ) : active ? (
                <>
                  <div hidden={sheetOpen} className={sheetOpen ? undefined : 'flex gap-1'}>
                    {reviewInChat}
                    <RoundButton
                      small
                      glyph={Ellipsis}
                      label="Call options"
                      selected={menu === 'details'}
                      onClick={(event) => {
                        toggleMenu('details', event.currentTarget);
                      }}
                    />
                  </div>
                  {sheetOpen ? <div className="flex gap-1">{inputControls}</div> : null}
                </>
              ) : null}
            </div>
          </div>
          <div
            className={
              splitLayout
                ? cn('grid shrink-0 grow items-center gap-3', setup ? 'grid-cols-5' : 'grid-cols-2')
                : 'contents'
            }
          >
            <div
              className={
                splitLayout
                  ? cn(
                      'flex min-w-0 flex-col gap-2',
                      setup && (simpleSetup ? 'col-span-5' : 'col-span-2'),
                    )
                  : 'contents'
              }
            >
              <CallerArea
                landscape={landscape || sheetOpen}
                canMinimize={modal && active && !sheetOpen}
                onMinimize={() => {
                  minimize(true);
                }}
              >
                <div
                  className={cn(
                    splitLayout ? 'w-28 shrink-0' : 'contents',
                    visual && (landscape || sheetOpen) && 'block w-32 shrink-0',
                    sheetOpen && '[&_video]:hidden',
                  )}
                >
                  {visual ? (
                    <div
                      className={cn(
                        'flex w-full flex-col [&_video]:bg-call-base',
                        compact ? 'gap-1 [&_video]:max-h-20' : 'mb-2 gap-2 [&_video]:max-h-36',
                      )}
                    >
                      <Preview stream={visual.stream} />
                      <Text
                        variant={landscape ? 'note' : 'bodySmall'}
                        role="status"
                        className="text-call-light"
                      >
                        {visual.source === 'screen'
                          ? 'Sharing your screen · view only'
                          : 'Camera on'}
                      </Text>
                    </div>
                  ) : sheetOpen ? (
                    <PetAvatar
                      size="compact"
                      appearance={pet.appearance}
                      state={state}
                      label={pet.name}
                    />
                  ) : (
                    <Portrait
                      pet={pet}
                      state={state}
                      compact={compact && (!simpleSetup || landscape)}
                    />
                  )}
                </div>
                <div
                  className={
                    landscape || sheetOpen
                      ? 'flex min-w-0 max-w-48 flex-col items-center gap-1'
                      : 'contents'
                  }
                >
                  <Text
                    variant={sheetOpen || visual || (compact && !simpleSetup) ? 'h3' : 'h1'}
                    as="h2"
                    className="w-full font-medium tracking-tight text-call-light"
                    truncate
                  >
                    {pet.name}
                  </Text>
                  {active ? <CallTime started={started} /> : null}
                </div>
              </CallerArea>
              {error ? (
                <Text role="alert" variant="bodySmall" className="text-center text-call-light">
                  {error}
                </Text>
              ) : null}
              {active && voice && !sheetOpen ? (
                <div className="flex min-h-7 shrink-0 flex-col items-center justify-center gap-1 text-center">
                  {status ? (
                    <Text role="status" variant="bodySmall" className="text-call-light">
                      {status}
                    </Text>
                  ) : null}
                  {captions && caption ? (
                    <Text
                      variant="body"
                      className="flex max-h-[3lh] w-full flex-col-reverse overflow-hidden break-words text-call-light"
                    >
                      {caption.speaker === 'You' ? 'You · ' : ''}
                      {caption.text.slice(-512)}
                    </Text>
                  ) : null}
                </div>
              ) : null}
            </div>
            {setup && !simpleSetup ? (
              <div
                className={cn(
                  'flex w-full min-w-0 shrink-0 flex-col text-center [&_button]:border-call-light/25 [&_button]:text-call-light [&_p]:text-call-light/90',
                  landscape ? 'col-span-3 gap-2' : 'gap-4',
                )}
              >
                <Billing
                  compact
                  options={options}
                  access={access}
                  attemptPayer={attemptPayer}
                  onPayerChange={() => {
                    setAttemptPayer(null);
                    requestAnimationFrame(() => {
                      actionRef.current?.focus();
                    });
                  }}
                />
                {!supportsVoice() ? (
                  <Text role="status" variant="bodySmall" className="text-call-light">
                    Voice needs a secure browser with microphone and WebRTC support. Text chat is
                    still available.
                  </Text>
                ) : null}
              </div>
            ) : null}
            {active && voice ? (
              <div
                hidden={sheetOpen}
                className={
                  sheetOpen
                    ? undefined
                    : snug
                      ? 'grid shrink-0 grid-cols-3 items-start justify-items-center gap-2 py-1'
                      : 'grid shrink-0 grid-cols-3 items-start justify-items-center gap-x-2 gap-y-5 py-2'
                }
              >
                <RoundButton
                  glyph={muted ? MicOff : Mic}
                  selected={muted}
                  label={muted ? 'Unmute' : 'Mute'}
                  onClick={toggleMuted}
                />
                <RoundButton
                  glyph={Volume2}
                  selected={menu === 'audio'}
                  label="Audio"
                  onClick={(event) => {
                    toggleMenu('audio', event.currentTarget);
                  }}
                />
                <RoundButton
                  glyph={visual?.source === 'camera' ? VideoOff : Video}
                  selected={visual?.source === 'camera'}
                  disabled={
                    !video || sharing || visual?.source === 'screen' || Boolean(tool && !visual)
                  }
                  label={visual?.source === 'camera' ? 'Stop camera' : 'Camera'}
                  onClick={() => {
                    if (visual) voice.stopVisual();
                    else share('camera');
                  }}
                />
                {sharingSupported && video ? (
                  <RoundButton
                    glyph={visual?.source === 'screen' ? MonitorOff : MonitorUp}
                    selected={visual?.source === 'screen'}
                    label={visual?.source === 'screen' ? 'Stop sharing' : 'Share screen'}
                    disabled={sharing || visual?.source === 'camera' || Boolean(tool && !visual)}
                    onClick={() => {
                      if (visual) voice.stopVisual();
                      else share('screen');
                    }}
                  />
                ) : (
                  <RoundButton
                    label="Controls"
                    glyph={SlidersHorizontal}
                    onClick={(event) => {
                      toggleMenu('details', event.currentTarget);
                    }}
                  />
                )}
                <RoundButton
                  glyph={Captions}
                  label="Captions"
                  selected={captions}
                  onClick={() => {
                    setCaptions(!captions);
                  }}
                />
                <RoundButton
                  glyph={Hand}
                  label="Interrupt"
                  onClick={() => {
                    voice.interrupt();
                    setStatus('Audio paused. Speak to resume.');
                  }}
                />
              </div>
            ) : null}
            {connecting ? (
              <Text variant="body" role="status" className="text-center text-call-light">
                Waiting for microphone access and a connection…
              </Text>
            ) : null}
          </div>
        </div>
        {active && voice && tool ? (
          <div className={reviewing ? 'mx-3 flex min-h-0 flex-col' : 'hidden'}>
            <div
              ref={reviewRef}
              tabIndex={-1}
              className={`flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain rounded-call p-5 shadow-lg outline-none ${floatingSurface}`}
            >
              <Assist
                key={tool.id}
                voice={voice}
                request={tool}
                spokenRequest={spoken}
                verbal={options.value.verbal && !muted}
                workspaceId={workspaceId}
                launch={launch}
                held={held}
                automatic={(tool.allowEverything ? mode.checked : automatic) && !held}
                readWithoutAsking={readWithoutAsking}
                onReview={() => {
                  setMenu(null);
                  setNeedsReview(true);
                  onMinimize(false);
                }}
                onHeld={requireReview}
                onFact={stageFact}
                onPoint={setPoint}
                onGuided={() => {
                  setMenu(null);
                  onMinimize(true);
                }}
                onDone={(message) => {
                  const focus = reviewRef.current?.contains(document.activeElement);
                  setTool(null);
                  setStatus(message);
                  if (focus)
                    requestAnimationFrame(() => {
                      actionRef.current?.focus({ preventScroll: true });
                    });
                }}
              />
            </div>
          </div>
        ) : null}
        {active && menu && !minimized ? (
          <div
            ref={controls}
            tabIndex={-1}
            className={cn(
              'mx-2 flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain rounded-call p-5 text-center shadow-lg ring-1 ring-call-light/20',
              requestEditor ? floatingSurface : 'bg-call-base/95 backdrop-blur-lg',
            )}
          >
            {menu === 'chat' ? (
              requestEditor
            ) : menu === 'audio' ? (
              <AudioControls
                player={audio}
                toggleOutput={async () => {
                  await voice?.toggleOutput();
                  setError('');
                  setStatus('');
                }}
                close={() => {
                  toggleMenu(null);
                }}
              />
            ) : (
              <>
                <Text variant="h4" as="h3" className="text-call-light">
                  Call options
                </Text>
                <Text variant="bodySmall" className="text-call-light/85">
                  {accessLabel} · {payerLabel} key ·{' '}
                  {durationLabel((seconds || minutes * 60) * 1000)} limit
                </Text>
                <div className="flex flex-col gap-3 rounded-lg bg-background p-3 text-left text-foreground">
                  {launch.workspaceAccess ? <AllowEverythingSetting mode={mode} /> : null}
                  {!(launch.workspaceAccess && mode.checked) ? (
                    <VoiceApprovalSetting options={options} />
                  ) : null}
                </div>
                {writable && !mode.checked ? (
                  held ? (
                    <Text variant="bodySmall" className="text-call-light">
                      Review stays on after visual input or a protected read.
                    </Text>
                  ) : (
                    <div className="rounded-lg bg-background p-3 text-left text-foreground">
                      <Checkbox
                        label="Apply eligible changes without asking"
                        checked={automatic}
                        onChange={(event) => {
                          apply.current = event.currentTarget.checked;
                          setAutomatic(event.currentTarget.checked);
                        }}
                      />
                    </div>
                  )
                ) : null}
                <Text variant="bodySmall" className="text-call-light/85">
                  {!video
                    ? 'Video is unavailable for this call.'
                    : !sharingSupported
                      ? 'This browser can’t share its screen.'
                      : 'External windows are view only. Earlier frames can inform replies after sharing stops.'}
                </Text>
                <button
                  type="button"
                  className="min-h-(--control-lg) cursor-pointer rounded-full bg-call-light/15 text-call-light"
                  onClick={() => {
                    toggleMenu(null);
                  }}
                >
                  <Text as="span" className="text-call-light">
                    Done
                  </Text>
                </button>
              </>
            )}
          </div>
        ) : null}
        {phase !== 'ending' ? (
          <div
            className={
              snug
                ? 'flex shrink-0 flex-col items-center gap-1 px-4 pt-1 pb-3'
                : 'flex shrink-0 flex-col items-center gap-2 px-4 pt-2 pb-7'
            }
          >
            {setup ? (
              <Handset
                buttonRef={actionRef}
                start
                label="Start call"
                onClick={start}
                disabled={!canStart}
              />
            ) : (
              <Handset label={connecting ? 'Cancel call' : 'End call'} onClick={end} />
            )}
          </div>
        ) : null}
      </div>
      {point ? (
        <Pointer
          key={point}
          workspaceId={workspaceId}
          name={point}
          onLost={() => {
            setPoint(null);
            setStatus('The highlighted control moved or closed.');
          }}
        />
      ) : null}
    </>
  );
}
