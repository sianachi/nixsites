import { createNixClient, type NixClient, type pets } from '@nix/api-client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startVoice, type Request, type Finished } from '../../../pets/calls/voice';
import { ownerTurnContext } from '../../../pets/turn-context';

const workspaceId = 'aaaa0000-0000-4000-8000-000000000000';
const petId = 'aaaa0000-0000-4000-8000-000000000001';
const callId = 'aaaa0000-0000-4000-8000-000000000002';
class Track extends EventTarget {
  enabled = true;
  readyState = 'live';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}
function media(kind: 'video' | 'audio') {
  const track = new Track();
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => (kind === 'audio' ? [track] : []),
    getVideoTracks: () => (kind === 'video' ? [track] : []),
  };
  return { track, stream };
}
class Channel extends EventTarget {
  readyState = 'open';
  send = vi.fn();
  close = vi.fn();
  emit(type: string, delta: string) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, delta }) }));
  }
}
class Peer extends EventTarget {
  connectionState = 'new';
  iceGatheringState = 'complete';
  channel = new Channel();
  localDescription = { sdp: 'v=0 browser offer' };
  replaceTrack = vi.fn(() => Promise.resolve());
  addTrack = vi.fn();
  addTransceiver = () => ({
    currentDirection: 'sendonly',
    sender: { replaceTrack: this.replaceTrack },
  });
  createDataChannel = () => this.channel;
  createOffer = () => Promise.resolve(this.localDescription);
  setLocalDescription = () => Promise.resolve();
  setRemoteDescription = vi.fn(() => {
    this.connectionState = 'connected';
    this.channel.dispatchEvent(new Event('open'));
    this.dispatchEvent(new Event('connectionstatechange'));
    return Promise.resolve();
  });
  close = vi.fn();
}
const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(navigator, 'mediaDevices', original);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});
const flush = () => vi.advanceTimersByTimeAsync(0);
function setup(
  overrides: {
    activity?: (body: pets.CallInput) => unknown;
    workspaceAccess?: boolean;
    scope?: { rootItemId: string; readOnly: boolean };
    microphone?: () => Promise<unknown>;
    display?: () => Promise<unknown>;
  } = {},
) {
  const mic = media('audio');
  const screen = media('video');
  const camera = media('video');
  const peer = new Peer();
  vi.stubGlobal('RTCPeerConnection', function connection() {
    return peer;
  });
  const getDisplayMedia = vi.fn(overrides.display ?? (() => Promise.resolve(screen.stream)));
  const getUserMedia = vi.fn((request: MediaStreamConstraints) =>
    request.video
      ? Promise.resolve(camera.stream)
      : (overrides.microphone?.() ?? Promise.resolve(mic.stream)),
  );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, getDisplayMedia },
  });
  const requests: pets.CallInput[] = [];
  const client: NixClient = {
    ...createNixClient({
      baseUrl: 'http://nix.invalid',
      tokens: {
        getAccessToken: () => Promise.resolve(null),
        refreshAccessToken: () => Promise.resolve(null),
      },
    }),
    execute: async (endpoint) => {
      expect(endpoint.operation).toBe('pets.call');
      const body = endpoint.body as pets.CallInput;
      requests.push(body);
      const answer =
        overrides.activity?.(body) ??
        (body.operation === 'reserve'
          ? { state: 'reserved', callId, seconds: 60 }
          : body.operation === 'connect'
            ? { state: 'active', answer: 'v=0 provider answer' }
            : body.operation === 'end'
              ? { state: 'closed' }
              : { state: 'active' });
      return endpoint.schema.parse(await Promise.resolve(answer));
    },
  };
  const audio = document.createElement('audio');
  audio.pause = vi.fn();
  const onActive = vi.fn(),
    onFailure = vi.fn(),
    onFinish = vi.fn<(finished: Finished) => void>(),
    onRequest = vi.fn<(tool: Request) => void>(),
    onVisual = vi.fn(),
    onProblem = vi.fn();
  const call = startVoice({
    client,
    workspaceId,
    petId,
    workspaceAccess: overrides.workspaceAccess ?? false,
    ...(overrides.scope ? { scope: overrides.scope } : {}),
    payer: 'personal',
    minutes: 1,
    audio,
    onActive,
    onFailure,
    onFinish,
    onRequest,
    onVisual,
    onProblem,
    onCaption: vi.fn(),
    onEnding: vi.fn(),
  });
  return {
    call,
    requests,
    peer,
    mic,
    screen,
    camera,
    getUserMedia,
    getDisplayMedia,
    onActive,
    onFailure,
    onFinish,
    onRequest,
    onVisual,
    onProblem,
    audio,
  };
}

it('obtains microphone permission before billing and releases a late grant after cancellation', async () => {
  let allow!: (stream: unknown) => void;
  const test = setup({
    microphone: () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  });
  expect(test.requests).toHaveLength(0);
  test.call.end();
  allow(test.mic.stream);
  await flush();
  expect(test.mic.track.stop).toHaveBeenCalledOnce();
  expect(test.requests).toHaveLength(0);
  expect(test.onFinish).not.toHaveBeenCalled();
});

it('does not reserve or start after microphone denial', async () => {
  const test = setup({ microphone: () => Promise.reject(new Error('denied')) });
  await flush();
  expect(test.onFailure).toHaveBeenCalledWith(expect.stringContaining('microphone'));
  expect(test.requests).toHaveLength(0);
});

it('reports no source when screen selection is cancelled before a track exists', async () => {
  const test = setup({ display: () => Promise.reject(new Error('Cancelled')) });
  await flush();
  await test.call.share('screen');
  expect(test.onVisual).toHaveBeenCalledExactlyOnceWith(null);
  expect(test.peer.replaceTrack).toHaveBeenCalledExactlyOnceWith(null);
  expect(test.mic.track.stop).not.toHaveBeenCalled();
  test.call.end();
  await flush();
});

it('uses the same calendar as chat and reports midnight on the next heartbeat', async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
  const test = setup();
  await flush();
  expect(test.requests[1]).toMatchObject({ operation: 'connect', today: '2026-12-31' });
  expect(test.requests.at(-1)).toMatchObject({ operation: 'status', today: '2026-12-31' });
  await vi.advanceTimersByTimeAsync(3000);
  expect(test.requests.at(-1)).toMatchObject({ operation: 'status', today: '2027-01-01' });
  test.call.end();
  await flush();
});

it('keeps voice when the browser stops display and only shares camera after another gesture', async () => {
  const test = setup();
  await flush();
  expect(test.onActive).toHaveBeenCalledExactlyOnceWith(60, true);
  expect(test.getDisplayMedia).not.toHaveBeenCalled();
  expect(test.requests[0]).toMatchObject({
    operation: 'reserve',
    petId,
    workspaceId,
    payer: 'personal',
    minutes: 1,
  });
  expect(test.requests[1]).toEqual({
    operation: 'connect',
    callId,
    offer: 'v=0 browser offer',
    ...ownerTurnContext(),
    workspaceAccess: false,
  });
  test.call.mute(true);
  expect(test.mic.track.enabled).toBe(false);
  test.call.mute(false);
  expect(test.mic.track.enabled).toBe(true);
  await test.call.share('screen');
  expect(test.onVisual).toHaveBeenCalledExactlyOnceWith(test.screen.stream, 'screen');
  expect(test.onVisual.mock.invocationCallOrder[0]).toBeLessThan(
    test.peer.replaceTrack.mock.invocationCallOrder[0] ?? 0,
  );
  await test.call.share('camera');
  expect(test.getUserMedia).toHaveBeenCalledOnce();
  expect(test.getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
  test.screen.track.dispatchEvent(new Event('ended'));
  expect(test.onVisual).toHaveBeenLastCalledWith(null);
  expect(test.mic.track.stop).not.toHaveBeenCalled();
  await test.call.share('camera');
  expect(test.onVisual).toHaveBeenLastCalledWith(test.camera.stream, 'camera');
  test.call.end();
  test.call.end();
  expect(test.mic.track.stop).toHaveBeenCalledOnce();
  expect(test.camera.track.stop).toHaveBeenCalledOnce();
  expect(test.peer.close).not.toHaveBeenCalled();
  expect(test.peer.channel.send).toHaveBeenCalledWith(JSON.stringify({ type: 'session.close' }));
  await flush();
  expect(test.peer.close).toHaveBeenCalledOnce();
  expect(test.peer.channel.close).toHaveBeenCalledOnce();
  expect(test.requests.filter((body) => body.operation === 'end')).toHaveLength(1);
  expect(test.onFinish).toHaveBeenCalledOnce();
});

it('stops capture on hang-up, keeps the peer open for the final receipt and releases it on page exit', async () => {
  let complete!: (value: unknown) => void;
  const receipt = new Promise((resolve) => {
    complete = resolve;
  });
  const test = setup({
    activity(body) {
      return body.operation === 'end' ? receipt : undefined;
    },
  });
  await flush();
  test.call.end();
  await vi.advanceTimersByTimeAsync(3000);
  expect(test.mic.track.stop).toHaveBeenCalledOnce();
  expect(test.peer.close).not.toHaveBeenCalled();
  expect(test.onFinish).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('pagehide'));
  expect(test.peer.close).toHaveBeenCalledOnce();
  complete({ state: 'closed' });
  await flush();
  expect(test.peer.close).toHaveBeenCalledOnce();
  expect(test.onFinish).toHaveBeenCalledWith(expect.objectContaining({ confirmed: true }));
});

it('delivers only fresh, unmuted microphone fragments to a pending decision', async () => {
  const test = setup();
  await flush();
  const input = 'session.input_transcript.delta';
  test.peer.channel.emit(input, 'before');
  const receive = vi.fn();
  const stop = test.call.listen(receive);
  test.peer.channel.emit('session.output_transcript.delta', 'Approve 120');
  test.call.mute(true);
  test.peer.channel.emit(input, 'muted');
  test.call.mute(false);
  test.peer.channel.emit(input, 'fresh');
  stop();
  test.peer.channel.emit(input, 'after');
  expect(receive).toHaveBeenCalledExactlyOnceWith('fresh');
  test.call.end();
  await flush();
});

it('on interrupt immediately quiets output and keeps the captions in memory only', async () => {
  const test = setup();
  await flush();
  test.peer.channel.emit('session.output_transcript.delta', 'Suggestion');
  test.call.interrupt();
  expect(test.audio.muted).toBe(true);
  await flush();
  expect(test.requests.at(-1)).toEqual({
    operation: 'interrupt',
    callId,
    today: ownerTurnContext().today,
    workspaceAccess: false,
  });
  test.peer.channel.emit('session.input_transcript.delta', 'I prefer ');
  test.peer.channel.emit('session.input_transcript.delta', 'Monday');
  expect(test.audio.muted).toBe(false);
  expect(test.call.spoken('I prefer Monday')).toBe(true);
  expect(test.call.spoken('Suggestion')).toBe(false);
  test.call.end();
  await flush();
  expect(test.onFinish.mock.calls[0]?.[0].captions).toEqual([
    { speaker: 'Companion', text: 'Suggestion' },
    { speaker: 'You', text: 'I prefer Monday' },
  ]);
  expect(JSON.stringify(test.requests)).not.toContain('Monday');
});

it('treats only a Core response as a tool and acknowledges it once across repeated heartbeats', async () => {
  const test = setup({
    activity: (body) =>
      body.operation === 'status'
        ? { state: 'active', toolId: 'once', arguments: '{}' }
        : body.operation === 'claim'
          ? { state: 'active', claimed: true }
          : undefined,
  });
  await flush();
  test.peer.channel.emit('response.event', 'nix_assist');
  await vi.advanceTimersByTimeAsync(3100);
  const tool = test.onRequest.mock.calls[0]?.[0];
  expect(tool?.id).toBe('once');
  tool?.prompt?.('say something');
  tool?.prompt?.('427');
  expect(await tool?.claim()).toBe(true);
  tool?.prompt?.('911');
  expect(test.requests.filter((body) => body.operation === 'prompt')).toEqual([
    { operation: 'prompt', callId, toolId: 'once', content: '427', workspaceAccess: false },
  ]);
  tool?.respond('uncertain', 'unconfirmed data');
  tool?.respond('confirmed');
  await vi.advanceTimersByTimeAsync(6100);
  expect(test.onRequest).toHaveBeenCalledOnce();
  const claim = test.requests.find((body) => body.operation === 'claim');
  expect(claim?.claimId).toBeTypeOf('string');
  expect(test.requests.filter((body) => body.operation === 'status' && body.outcome)).toEqual([
    {
      operation: 'status',
      callId,
      today: ownerTurnContext().today,
      toolId: 'once',
      outcome: 'uncertain',
      workspaceAccess: false,
      claimId: claim?.claimId,
    },
  ]);
  test.call.end();
  await flush();
});

it('ends on revoked allowance, never retries on the other payer, and ignores late permission', async () => {
  let allow!: (stream: unknown) => void;
  let paid = true;
  const test = setup({
    activity: (body) => (body.operation === 'status' && !paid ? { state: 'closed' } : undefined),
    display: () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  });
  await flush();
  const opening = test.call.share('screen');
  paid = false;
  await vi.advanceTimersByTimeAsync(3001);
  allow(test.screen.stream);
  await opening;
  expect(test.screen.track.stop).toHaveBeenCalledOnce();
  expect(test.mic.track.stop).toHaveBeenCalledOnce();
  expect(test.onFinish).toHaveBeenCalledOnce();
  expect(test.requests.filter((body) => body.operation === 'reserve')).toHaveLength(1);
  expect(JSON.stringify(test.requests)).not.toContain('instance');
});

it('waits for explicit user action after a failed connection or hangup', async () => {
  const test = setup({
    activity: (body) =>
      body.operation === 'connect' ? Promise.reject(new Error('denied')) : undefined,
  });
  await vi.advanceTimersByTimeAsync(65000);
  expect(test.onFailure).toHaveBeenCalledOnce();
  expect(test.requests.map((body) => body.operation)).toEqual(['reserve', 'connect', 'end']);
  expect(test.mic.track.readyState).toBe('ended');
});

it('ends locally on the reserved deadline even if status is still active', async () => {
  const test = setup();
  await vi.advanceTimersByTimeAsync(60500);
  expect(test.onFinish).toHaveBeenCalledOnce();
  expect(test.peer.close).toHaveBeenCalledOnce();
  expect(test.requests.at(-1)).toEqual({ operation: 'end', callId });
});

it('binds one browser claim and one private result to the launch scope across heartbeats', async () => {
  const scope = { rootItemId: workspaceId, readOnly: true };
  const test = setup({
    workspaceAccess: true,
    scope,
    activity(body) {
      if (body.operation === 'claim') return { state: 'active', claimed: true };
      if (body.operation === 'status')
        return { state: 'active', toolId: 'read-note', arguments: '{}' };
    },
  });
  await flush();
  await vi.advanceTimersByTimeAsync(3100);
  const tool = test.onRequest.mock.calls[0]?.[0];
  if (!tool) throw new Error('Missing tool');
  const permissions = { workspaceAccess: true, ...scope };
  expect(test.requests[1]).toMatchObject({ operation: 'connect', ...permissions });
  tool.respond('confirmed', 'must not leave before a claim');
  expect(await Promise.all([tool.claim(), tool.claim()])).toEqual([true, true]);
  const claims = test.requests.filter((body) => body.operation === 'claim');
  expect(claims[0]?.claimId).toBeTypeOf('string');
  expect(claims).toEqual([
    {
      operation: 'claim',
      callId,
      toolId: 'read-note',
      claimId: claims[0]?.claimId,
      ...permissions,
    },
  ]);
  tool.respond('confirmed', 'read result');
  tool.respond('confirmed', 'duplicate');
  await vi.advanceTimersByTimeAsync(6100);
  expect(await tool.claim()).toBe(false);
  expect(test.requests.filter((body) => body.operation === 'status' && body.outcome)).toEqual([
    {
      operation: 'status',
      callId,
      today: ownerTurnContext().today,
      ...permissions,
      toolId: 'read-note',
      claimId: claims[0]?.claimId,
      outcome: 'confirmed',
      toolResult: 'read result',
    },
  ]);
  test.call.end();
  await flush();
  expect(test.onFinish.mock.calls[0]?.[0].captions).toEqual([]);
});

it('picks up the next step promptly after a confirmed result and then resumes idle polling', async () => {
  let next: string | undefined = 'find';
  const test = setup({
    workspaceAccess: true,
    activity(body) {
      if (body.operation === 'claim') return { state: 'active', claimed: true };
      if (body.operation === 'status' && !body.outcome && next)
        return { state: 'active', toolId: next, arguments: '{}' };
    },
  });
  await vi.advanceTimersByTimeAsync(3000);
  const first = test.onRequest.mock.calls[0]?.[0];
  if (!first) throw new Error('Missing first step');
  expect(await first.claim()).toBe(true);
  next = 'read';
  first.respond('confirmed', '{}');
  await vi.advanceTimersByTimeAsync(1900);
  const second = test.onRequest.mock.calls[1]?.[0];
  expect(second?.id).toBe('read');
  if (!second) throw new Error('Missing next step');
  expect(await second.claim()).toBe(true);
  next = undefined;
  second.respond('confirmed', '{}');
  await vi.advanceTimersByTimeAsync(1900);
  const count = test.requests.length;
  await vi.advanceTimersByTimeAsync(2200);
  expect(test.requests).toHaveLength(count);
  await vi.advanceTimersByTimeAsync(1000);
  expect(test.requests).toHaveLength(count + 1);
  expect(test.onRequest).toHaveBeenCalledTimes(2);
  test.call.end();
  await flush();
});

it('revokes an in-flight claim without sharing a result or blocking the next step', async () => {
  let confirm!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    confirm = resolve;
  });
  let claimId: string | null | undefined;
  const test = setup({
    workspaceAccess: true,
    activity(body) {
      if (body.operation === 'claim') {
        claimId = body.claimId;
        return pending;
      }
      if (body.operation !== 'status') return;
      if (body.outcome && body.claimId === claimId)
        return { state: 'active', toolId: 'next', arguments: '{}' };
      return { state: 'active', toolId: 'read', arguments: '{}' };
    },
  });
  await vi.advanceTimersByTimeAsync(3100);
  const tool = test.onRequest.mock.calls[0]?.[0];
  if (!tool) throw new Error('Missing read');
  const granted = tool.claim();
  expect(claimId).toBeTypeOf('string');
  tool.respond('declined', 'private details');
  tool.respond('confirmed', 'late result');
  confirm({ state: 'active', claimed: true });
  expect(await granted).toBe(false);
  await flush();
  const replies = test.requests.filter((body) => body.operation === 'status' && body.outcome);
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ toolId: 'read', outcome: 'declined', claimId });
  expect(replies[0]).not.toHaveProperty('toolResult');
  expect(test.onRequest.mock.calls[1]?.[0].id).toBe('next');
  test.call.end();
  await flush();
});

it('ignores claim authorization and tool results arriving after hang-up', async () => {
  let confirm!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    confirm = resolve;
  });
  const test = setup({
    workspaceAccess: true,
    activity(body) {
      if (body.operation === 'claim') return pending;
      if (body.operation === 'status') return { state: 'active', toolId: 'late', arguments: '{}' };
    },
  });
  await flush();
  await vi.advanceTimersByTimeAsync(3100);
  const tool = test.onRequest.mock.calls[0]?.[0];
  if (!tool) throw new Error('Missing tool');
  const reply = tool.claim();
  test.call.end();
  confirm({ state: 'active', claimed: true });
  expect(await reply).toBe(false);
  tool.respond('confirmed', 'late data');
  await flush();
  expect(test.requests.at(-1)?.operation).toBe('end');
  expect(test.requests.some((body) => 'toolResult' in body)).toBe(false);
});
