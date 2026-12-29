import { isNixApiError, pets, type NixClient, type PetCall } from '@nix/api-client';
import { z } from 'zod';
import { ownerTurnContext } from '../turn-context';

function release(stream: MediaStream | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

export type Payer = 'personal' | 'instance';
export type Visual = 'screen' | 'camera';
export interface Caption {
  speaker: 'You' | 'Companion' | 'Nix';
  text: string;
}
export type Outcome = 'confirmed' | 'declined' | 'uncertain' | 'pending_save';
export interface Request {
  id: string;
  args: string;
  prompt?: (code: string) => void;
  claim: () => Promise<boolean>;
  respond: (outcome: Outcome, toolResult?: string) => void;
}
export interface Finished {
  id: string;
  captions: readonly Caption[];
  reason: string;
  confirmed: boolean;
}
interface Options {
  client: NixClient;
  workspaceId: string;
  petId: string;
  workspaceAccess: boolean;
  scope?: { rootItemId: string; readOnly: boolean };
  payer: Payer;
  minutes: number;
  audio: HTMLAudioElement;
  onActive: (seconds: number, video: boolean) => void;
  onVisual: (stream: MediaStream | null, source?: Visual) => void;
  onCaption: (line: Caption) => void;
  onRequest: (tool: Request) => void;
  onProblem: (reason: string) => void;
  onEnding: () => void;
  onFinish: (finished: Finished) => void;
  onFailure: (reason: string) => void;
}
const eventSchema = z.object({ type: z.string(), delta: z.string().max(8192).optional() });

async function gather(peer: RTCPeerConnection, signal: AbortSignal) {
  if (peer.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      done(false);
    }, 10000);
    function done(ok: boolean) {
      clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', changed);
      signal.removeEventListener('abort', aborted);
      if (ok) resolve();
      else reject(new Error('Network unavailable'));
    }
    function changed() {
      if (peer.iceGatheringState === 'complete') done(true);
    }
    function aborted() {
      done(false);
    }
    signal.addEventListener('abort', aborted, { once: true });
    peer.addEventListener('icegatheringstatechange', changed);
    if (signal.aborted) aborted();
  });
}

export interface Voice {
  end: (reason?: string) => void;
  mute: (muted: boolean) => void;
  interrupt: () => void;
  toggleOutput: () => Promise<void>;
  share: (mode: Visual) => Promise<void>;
  stopVisual: () => void;
  signal: AbortSignal;
  listen: (receive: (delta: string) => void) => () => void;
  spoken: (fact: string) => boolean;
  receipt: (text: string) => void;
}

/** One call attempt. No automatic reconnect, payer substitution or device reacquisition. */
export function startVoice(options: Options): Voice {
  const { client, audio } = options;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const ended = () => signal.aborted;
  audio.muted = false;
  const captions: Caption[] = [];
  const listeners = new Set<(delta: string) => void>();
  let bytes = 0;
  let mic: MediaStream | undefined;
  let view: MediaStream | undefined;
  let video: RTCRtpTransceiver | undefined;
  let peer: RTCPeerConnection | undefined;
  let events: RTCDataChannel | undefined;
  let id = '';
  let ready = false;
  let reserved = 0;
  let visualAttempt = 0;
  let interrupted = false;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let cutoff: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let pending: string | undefined;
  const scope = {
    workspaceAccess: options.workspaceAccess,
    ...(options.scope
      ? { rootItemId: options.scope.rootItemId, readOnly: options.scope.readOnly }
      : {}),
  };
  let reply:
    { toolId: string; outcome: Outcome; claimId?: string; toolResult?: string } | undefined;
  let checking = false;
  const handled = new Set<string>();
  function stopVisual() {
    ++visualAttempt;
    release(view);
    view = undefined;
    if (video) void video.sender.replaceTrack(null).catch(() => undefined);
    options.onVisual(null);
  }
  async function share(source: Visual) {
    if (!video || ended() || !ready || view) return;
    const attempt = ++visualAttempt;
    let stream: MediaStream | undefined;
    try {
      stream = await (source === 'screen'
        ? navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        : navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }));
      const track = stream.getVideoTracks()[0];
      if (!track || signal.aborted || attempt !== visualAttempt) {
        release(stream);
        return;
      }
      view = stream;
      track.addEventListener(
        'ended',
        () => {
          if (view === stream) stopVisual();
        },
        { once: true },
      );
      // Hold automatic actions before the first frame can reach the provider.
      options.onVisual(stream, source);
      await video.sender.replaceTrack(track);
      if (ended() || view !== stream || track.readyState === 'ended') {
        release(stream);
        if (view === stream) stopVisual();
        return;
      }
    } catch {
      release(stream);
      if (!signal.aborted && attempt === visualAttempt) {
        stopVisual();
        options.onProblem('Sharing was cancelled or unavailable. Voice is still on.');
      }
    }
  }
  function caption(speaker: Caption['speaker'], text: string) {
    if (signal.aborted || !text) return;
    bytes += new TextEncoder().encode(text).length;
    if (bytes > 225000) {
      end('The call reached its caption limit.');
      return;
    }
    const last = captions.at(-1);
    const line = {
      speaker,
      text: last?.speaker === speaker && speaker !== 'Nix' ? last.text + text : text,
    };
    if (last?.speaker === speaker && speaker !== 'Nix') captions.pop();
    captions.push(line);
    if (captions.length >= 1600) {
      end('The call reached its caption limit.');
      return;
    }
    options.onCaption(line);
  }
  function active() {
    if (ready || signal.aborted || !reserved) return;
    ready = true;
    clearTimeout(watchdog);
    options.onActive(reserved, video?.currentDirection === 'sendonly');
  }
  function received({ data }: MessageEvent<unknown>) {
    if (signal.aborted || typeof data !== 'string' || data.length > 262144) return;
    let decoded: unknown;
    try {
      decoded = JSON.parse(data);
    } catch {
      return;
    }
    const result = eventSchema.safeParse(decoded);
    if (!result.success) return;
    const { type, delta } = result.data;
    if (type === 'session.started') active();
    if (type === 'session.input_transcript.delta' && interrupted) {
      audio.muted = false;
      interrupted = false;
    }
    if (type === 'session.closed') end('The provider ended the call.');
    if (type === 'error') end('OpenAI could not continue the call.');
    if (type === 'session.input_transcript.delta' && delta) {
      caption('You', delta);
      if (mic?.getAudioTracks().some((track) => track.enabled && track.readyState === 'live'))
        for (const receive of listeners) receive(delta);
    }
    if (type === 'session.output_transcript.delta' && delta) caption('Companion', delta);
  }
  let transportClosed = false;
  function closeTransport() {
    if (transportClosed) return;
    transportClosed = true;
    window.removeEventListener('pagehide', leave);
    events?.close();
    peer?.close();
  }
  function end(reason = '') {
    if (signal.aborted) return;
    lifetime.abort();
    listeners.clear();
    clearTimeout(watchdog);
    clearTimeout(heartbeat);
    clearTimeout(cutoff);
    stopVisual();
    release(mic);
    audio.pause();
    audio.srcObject = null;
    if (events?.readyState === 'open') {
      try {
        events.send(JSON.stringify({ type: 'session.close' }));
      } catch {
        /* Core also ends the session. */
      }
    }
    // Release local capture immediately. Keep the peer alive until the worker receives
    // session.closed on its private connection or Core's bounded finalization fails.
    options.onEnding();
    const finish = (response?: PetCall) => {
      closeTransport();
      if (ready || captions.length)
        options.onFinish({ id, captions, reason, confirmed: response?.state === 'closed' });
      else options.onFailure(reason || 'Call cancelled.');
    };
    if (id) {
      void client
        .execute(pets.call({ operation: 'end', callId: id }), {
          signal: AbortSignal.timeout(12000),
        })
        .then(finish, () => {
          finish();
        });
    } else finish();
  }
  function leave() {
    end('You left the page.');
    closeTransport();
    captions.length = 0;
  }
  function disconnected() {
    end('The connection was interrupted. Start a new call to reconnect.');
  }
  // Only the browser that originated the call can claim its pending request. A late
  // reply (even a successful one) never authorizes work after hang-up or dismissal.
  function request(toolId: string, args: string): Request {
    const claimId = crypto.randomUUID();
    let claimed: boolean | undefined;
    let revoked = false;
    let attempt: Promise<boolean> | undefined;
    const current = () => !ended() && pending === toolId && !reply;
    function respond(outcome: Outcome, toolResult?: string) {
      if (!current() || (!claimed && outcome !== 'declined')) return;
      // The server may already own this claim. Wait for its acknowledgement so a
      // cancellation carries the matching ID and releases the next queued request.
      if (attempt && claimed === undefined) {
        revoked = true;
        return;
      }
      const canShare =
        claimed &&
        scope.workspaceAccess &&
        outcome !== 'pending_save' &&
        toolResult !== undefined &&
        toolResult.length <= 32000 &&
        !toolResult.includes('\0');
      reply = {
        toolId,
        outcome,
        ...(claimed ? { claimId } : {}),
        ...(canShare ? { toolResult } : {}),
      };
      if (!checking) void poll();
    }
    async function claim() {
      try {
        const update = await client.execute(
          pets.call({ operation: 'claim', callId: id, toolId, claimId, ...scope }),
          { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) },
        );
        if (!current()) return false;
        if (update.state !== 'active') {
          end('The call ended. Check your selected key and allowance.');
          return false;
        }
        claimed = update.claimed === true;
        if (revoked) {
          respond('declined');
          return false;
        }
        return claimed;
      } catch {
        if (current()) disconnected();
        return false;
      }
    }
    return {
      id: toolId,
      args,
      prompt(code) {
        if (!current() || attempt || !/^[1-9][0-9]{2}$/.test(code)) return;
        // Speech is best effort. Keep the on-screen decision available if the prompt fails.
        void client
          .execute(
            pets.call({ operation: 'prompt', callId: id, toolId, content: code, ...scope }),
            { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
          )
          .catch(() => undefined);
      },
      claim() {
        if (!current()) return Promise.resolve(false);
        attempt ??= claim();
        return attempt;
      },
      respond,
    };
  }
  async function poll(interrupt = false) {
    if (ended() || checking) return;
    clearTimeout(heartbeat);
    checking = true;
    const sent = reply;
    try {
      const update = await client.execute(
        pets.call({
          operation: interrupt ? 'interrupt' : 'status',
          callId: id,
          today: ownerTurnContext().today,
          ...scope,
          ...sent,
        }),
        { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) },
      );
      if (signal.aborted) return;
      if (update.state !== 'active') {
        end('The call ended. Check your selected key and allowance.');
        return;
      }
      if (sent) {
        reply = undefined;
        pending = undefined;
      }
      const toolId = update.toolId;
      if (ready && toolId && update.arguments && !pending && !handled.has(toolId)) {
        pending = toolId;
        handled.add(toolId);
        options.onRequest(request(toolId, update.arguments));
      }
    } catch {
      if (!signal.aborted) disconnected();
    } finally {
      checking = false;
      // A confirmed step often leads directly to another one (find, read, edit).
      // Make one earlier check, then return to the idle heartbeat.
      if (!signal.aborted)
        heartbeat = setTimeout(
          () => {
            void poll();
          },
          reply ? 0 : sent?.outcome === 'confirmed' && !pending ? 1750 : 3000,
        );
    }
  }
  async function connect() {
    mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    if (signal.aborted) {
      release(mic);
      return;
    }
    const track = mic.getAudioTracks()[0];
    if (!track) throw new Error('No microphone');
    track.addEventListener(
      'ended',
      () => {
        end('The microphone disconnected.');
      },
      { once: true },
    );
    const connection = new RTCPeerConnection();
    peer = connection;
    connection.addEventListener('connectionstatechange', () => {
      if (connection.connectionState === 'connected') active();
      if (['failed', 'disconnected', 'closed'].includes(connection.connectionState)) disconnected();
    });
    connection.addEventListener('track', (event) => {
      if (signal.aborted || event.track.kind !== 'audio') return;
      audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      void audio.play().catch(() => {
        if (!signal.aborted)
          options.onProblem('Open Audio and choose Play audio to hear the companion.');
      });
    });
    connection.addTrack(track, mic);
    if (typeof connection.addTransceiver === 'function')
      video = connection.addTransceiver('video', { direction: 'sendonly' });
    events = connection.createDataChannel('oai-events');
    events.addEventListener('open', active);
    events.addEventListener('message', received);
    events.addEventListener('close', disconnected);
    const offer = await connection.createOffer();
    signal.throwIfAborted();
    await connection.setLocalDescription(offer);
    await gather(connection, signal);
    signal.throwIfAborted();
    const sdp = connection.localDescription?.sdp;
    if (!sdp) throw new Error('Could not negotiate media.');
    const reservation = await client.execute(
      pets.call({
        operation: 'reserve',
        requestId: crypto.randomUUID(),
        workspaceId: options.workspaceId,
        petId: options.petId,
        payer: options.payer,
        minutes: options.minutes,
      }),
      { signal },
    );
    signal.throwIfAborted();
    if (!reservation.callId || !reservation.seconds) throw new Error('No reservation.');
    id = reservation.callId;
    reserved = reservation.seconds;
    cutoff = setTimeout(() => {
      end('The time reserved for this call has ended.');
    }, reserved * 1000);
    watchdog = setTimeout(() => {
      end('OpenAI did not start in time. Check the key and network.');
    }, 30000);
    const result = await client.execute(
      pets.call({
        operation: 'connect',
        callId: id,
        offer: sdp,
        ...ownerTurnContext(),
        ...scope,
      }),
      { signal },
    );
    signal.throwIfAborted();
    if (result.state !== 'active' || !result.answer) throw new Error('No answer.');
    await connection.setRemoteDescription({ type: 'answer', sdp: result.answer });
    void poll();
  }
  window.addEventListener('pagehide', leave);
  void connect().catch((error: unknown) => {
    if (!signal.aborted)
      end(
        isNixApiError(error) && error.code.startsWith('pets.') && error.detail
          ? error.detail
          : !mic
            ? 'Allow microphone access to call. Text chat is still available.'
            : 'Could not start voice. Check the network and selected key.',
      );
  });
  return {
    end,
    signal,
    share,
    stopVisual,
    listen(receive) {
      listeners.add(receive);
      return () => {
        listeners.delete(receive);
      };
    },
    mute(muted) {
      for (const track of mic?.getAudioTracks() ?? []) track.enabled = !muted;
    },
    async toggleOutput() {
      if (ended()) return;
      interrupted = false;
      audio.muted = !audio.muted && !audio.paused;
      if (!audio.muted) await audio.play();
    },
    interrupt() {
      if (ready && !signal.aborted) {
        interrupted = interrupted || !audio.muted;
        audio.muted = true;
        if (!checking) void poll(true);
        else
          void client
            .execute(pets.call({ operation: 'interrupt', callId: id, ...scope }), { signal })
            .catch(disconnected);
      }
    },
    spoken: (text) =>
      captions.some(
        (line) => line.speaker === 'You' && line.text.toLowerCase().includes(text.toLowerCase()),
      ),
    receipt: (text) => {
      caption('Nix', text);
    },
  };
}
