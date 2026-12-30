import { clearPetDrafts, usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
import { writeReadWithoutAsking } from '@nix/web-foundation/lib/device-preferences';
import { flattenToolCall } from '@nix/structure-spec';
import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { createNixClient, petSettingsSchema, type NixClient, type PetCall } from '@nix/api-client';
import { stubViewport } from '@nix/web-foundation/testing/stub-viewport';
import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { CallSettings } from '../../../pets/calls/call-settings';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DialogCallControls,
  MediaHost,
  useMediaLauncher,
  type CallLaunch,
} from '../../../pets/calls/media-host';
import { startVoice, type Voice } from '../../../pets/calls/voice';

vi.mock('../../../pets/calls/voice', () => ({ startVoice: vi.fn() }));

const subject = 'call-screen-test';
const workspace = 'aaaaaaaa-1111-4111-8111-111111111111';
const launch: CallLaunch = {
  kind: 'call',
  pet: {
    name: 'Sage',
    id: 'aaaaaabb-1111-4111-8111-111111111111',
    instructions: '',
    appearance: 'cat',
    provider: 'anthropic',
    model: '',
    applyWithoutAsking: false,
  },
  workspaceAccess: true,
  applyWithoutAsking: false,
  held: false,
  memoryMode: 'always',
};
function Draft() {
  const [text] = usePetDraft(workspace, launch.pet.id);
  return <output aria-label="Voice request draft">{text}</output>;
}
function Launcher() {
  const open = useMediaLauncher();
  return (
    <button
      type="button"
      onClick={(event) => {
        open?.(launch, event.currentTarget);
      }}
    >
      Call Sage
    </button>
  );
}
const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const session = useSessionStore.getState();
afterEach(() => {
  clearPetDrafts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  stubViewport(true);
  if (original) Object.defineProperty(navigator, 'mediaDevices', original);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
  useSessionStore.setState(session);
  localStorage.removeItem('nix.calls.v1.' + subject);
  localStorage.removeItem('nix.pet.readWithoutAsking');
  localStorage.removeItem(`nix.calls.allowAll.${subject}.${workspace}.${launch.pet.id}`);
  vi.mocked(startVoice).mockReset();
});
type BillingAccess = Pick<PetCall, 'state' | 'instanceAvailable' | 'keyHint'>;

function setup(
  children: ReactNode = <Launcher />,
  initialAccess: BillingAccess = { state: 'ready', instanceAvailable: true, keyHint: '4242' },
) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const user = userEvent.setup();
  useSessionStore.getState().signInSucceeded({ subject, name: 'Caller', email: null });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(), getDisplayMedia: vi.fn() },
  });
  vi.stubGlobal('RTCPeerConnection', function Peer() {
    /* The voice adapter is mocked. */
  });
  const commands: unknown[] = [];
  let access = initialAccess;
  const api: NixClient = {
    ...createNixClient({
      baseUrl: 'http://nix.invalid',
      tokens: {
        getAccessToken: () => Promise.resolve(null),
        refreshAccessToken: () => Promise.resolve(null),
      },
    }),
    execute: (endpoint) => {
      commands.push(endpoint.body);
      return Promise.resolve(endpoint.schema.parse(access));
    },
  };
  const ending = new AbortController();
  const adapter: Voice = {
    signal: ending.signal,
    end: vi.fn(() => {
      if (ending.signal.aborted) return;
      ending.abort();
      const options = vi.mocked(startVoice).mock.calls[0]?.[0];
      options?.onEnding();
      options?.onFinish({
        confirmed: true,
        id: 'aaaabbbb-1111-4111-8111-111111111111',
        reason: '',
        captions: [{ speaker: 'You', text: 'Project plans' }],
      });
    }),
    mute: vi.fn(),
    interrupt: vi.fn(),
    toggleOutput: vi.fn(() => Promise.resolve()),
    share: vi.fn(() => Promise.resolve()),
    stopVisual: vi.fn(),
    listen: vi.fn(() => vi.fn()),
    spoken: () => false,
    receipt: vi.fn(),
  };
  vi.mocked(startVoice).mockReturnValue(adapter);
  render(
    <MemoryRouter initialEntries={['/w/' + workspace]}>
      <ApiClientOverrideProvider client={api}>
        <MediaHost subject={subject} workspaceId={workspace} workspaceName="Home">
          <Routes>
            <Route path="/w/:workspaceId" element={children} />
            <Route path="/w/:workspaceId/pet" element={<Draft />} />
          </Routes>
        </MediaHost>
      </ApiClientOverrideProvider>
    </MemoryRouter>,
  );
  return {
    adapter,
    user,
    commands,
    setAccess: (next: BillingAccess) => {
      access = next;
    },
  };
}
function button(name: string) {
  return screen.getByRole('button', { name });
}

it.each([
  {
    payer: 'personal',
    instanceAvailable: false,
    keyHint: '4242',
    label: 'Personal key · ending 4242',
  },
  { payer: 'instance', instanceAvailable: true, keyHint: null, label: 'Instance key' },
])(
  'uses the sole $payer key even with a different choice remembered',
  async ({ payer, label, instanceAvailable, keyHint }) => {
    localStorage.setItem(
      'nix.calls.v1.' + subject,
      JSON.stringify({
        payer: payer === 'personal' ? 'instance' : 'personal',
        minutes: 10,
        keep: 'discard',
      }),
    );
    stubViewport(390, { touch: true, portrait: true });
    const { user } = setup(<Launcher />, { state: 'ready', instanceAvailable, keyHint });
    await user.click(button('Call Sage'));
    await waitFor(() => {
      expect(button('Start call')).toBeEnabled();
    });
    expect(screen.queryByText(label)).toBeNull();
    expect(screen.queryByText(/OpenAI receives|Choose what to keep|Bill this call to/u)).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Time limit' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Bill this call to' })).toBeNull();
    expect(startVoice).not.toHaveBeenCalled();
    await user.click(button('Start call'));
    expect(startVoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payer }));
  },
);

it('keeps a single call and usable controls inside a workspace dialog and back', async () => {
  function Workspace() {
    const [settings, setSettings] = useState(false);
    return (
      <>
        <Launcher />
        <button
          type="button"
          onClick={() => {
            setSettings(true);
          }}
        >
          Settings
        </button>
        {settings && (
          <dialog open aria-label="Settings">
            <DialogCallControls />
            <button
              type="button"
              onClick={() => {
                setSettings(false);
              }}
            >
              Close settings
            </button>
          </dialog>
        )}
      </>
    );
  }
  stubViewport(1300, { touch: false, portrait: false });
  const { user, adapter } = setup(<Workspace />, {
    state: 'ready',
    instanceAvailable: false,
    keyHint: '4242',
  });
  await user.click(button('Call Sage'));
  await waitFor(() => {
    expect(button('Start call')).toBeEnabled();
  });
  await user.click(button('Start call'));
  const attempt = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!attempt) throw new Error('Missing voice attempt');
  act(() => {
    attempt.onActive(600, true);
  });
  await user.click(button('Minimize call'));
  const end = button('End call');
  await user.click(button('Settings'));
  const dialog = screen.getByRole('dialog', { name: 'Settings' });
  expect(within(dialog).getByRole('button', { name: 'End call' })).toBe(end);
  await user.click(within(dialog).getByRole('button', { name: 'Mute' }));
  expect(adapter.mute).toHaveBeenCalledWith(true);
  await user.click(button('Close settings'));
  expect(button('End call')).toBe(end);
  expect(adapter.end).not.toHaveBeenCalled();
  expect(startVoice).toHaveBeenCalledOnce();
  await user.click(end);
  expect(adapter.end).toHaveBeenCalledOnce();
});

it('keeps the microphone controls available while reviewing a spoken request from the compact call', async () => {
  stubViewport(320, { touch: true, portrait: true });
  const { user, commands, adapter } = setup(<Launcher />, {
    state: 'ready',
    instanceAvailable: false,
    keyHint: '4242',
  });
  await user.click(button('Call Sage'));
  await waitFor(() => {
    expect(button('Start call')).toBeEnabled();
  });
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  act(() => {
    options.onActive(600, true);
    options.onCaption({ speaker: 'You', text: 'Draw a' });
  });
  await user.click(button('Continue in chat'));
  expect(screen.getByLabelText('Request')).toHaveValue('Draw a');
  act(() => {
    options.onCaption({ speaker: 'You', text: 'Draw a diagram' });
  });
  expect(screen.getByLabelText('Request')).toHaveValue('Draw a diagram');
  await user.keyboard('{Escape}');
  await waitFor(() => {
    expect(button('Continue in chat')).toHaveFocus();
  });
  await user.click(button('Minimize call'));
  await user.click(button('Continue in chat'));
  expect(button('End call')).toBeEnabled();
  await user.click(button('Mute'));
  expect(adapter.mute).toHaveBeenCalledWith(true);
  await user.keyboard('{Escape}');
  expect(screen.queryByLabelText('Request')).toBeNull();
  await user.click(button('Continue in chat'));
  await user.type(screen.getByLabelText('Request'), ' in blue');
  act(() => {
    options.onCaption({ speaker: 'You', text: 'A new request' });
  });
  await user.click(button('Copy to chat draft'));
  expect(await screen.findByLabelText('Voice request draft')).toHaveTextContent(
    'Draw a diagram in blue',
  );
  expect(button('Expand call')).toBeEnabled();
  expect(adapter.end).not.toHaveBeenCalled();
  expect(commands).toEqual([{ operation: 'info' }]);
});

it('keeps Start unavailable when neither billing key is available', async () => {
  const { user } = setup(<Launcher />, { state: 'ready', instanceAvailable: false });
  await user.click(button('Call Sage'));
  expect(await screen.findByText(/Add a personal key in Settings/u)).toBeVisible();
  expect(button('Start call')).toBeDisabled();
  expect(startVoice).not.toHaveBeenCalled();
});

it('requires an explicit payer switch after a failed attempt loses its key', async () => {
  const { user, setAccess } = setup();
  await user.click(button('Call Sage'));
  await user.selectOptions(
    await screen.findByRole('combobox', { name: 'Bill this call to' }),
    'instance',
  );
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  setAccess({ state: 'ready', instanceAvailable: false, keyHint: '4242' });
  act(() => {
    options.onFailure('The instance key could not start the call.');
  });
  const switchPayer = await screen.findByRole('button', { name: 'Use personal key' });
  expect(button('Start call')).toBeDisabled();
  expect(startVoice).toHaveBeenCalledTimes(1);
  await user.click(switchPayer);
  await waitFor(() => {
    expect(button('Start call')).toHaveFocus();
  });
  expect(startVoice).toHaveBeenCalledTimes(1);
  await user.click(button('Start call'));
  expect(startVoice).toHaveBeenLastCalledWith(expect.objectContaining({ payer: 'personal' }));
});

it('opens a call from Settings without a connected text provider and waits for an explicit start', async () => {
  const settings = petSettingsSchema.parse({
    enabled: true,
    activePetId: launch.pet.id,
    profiles: [launch.pet],
    memoryMode: 'off',
  });
  const { user, commands } = setup(<CallSettings settings={settings} />);
  const open = await screen.findByRole('button', { name: 'Open call with Sage' });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Bill this call to' }), 'personal');
  await user.click(open);
  const call = await screen.findByRole('region', { name: 'Companion call' });
  const start = await within(call).findByRole('button', { name: 'Start call' });
  await waitFor(() => {
    expect(start).toBeEnabled();
  });
  expect(within(call).getByRole('combobox', { name: 'Bill this call to' })).toHaveValue('personal');
  expect(startVoice).not.toHaveBeenCalled();
  expect(commands).toEqual([{ operation: 'info' }, { operation: 'info' }]);
  await user.click(start);
  expect(startVoice).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ payer: 'personal', petId: launch.pet.id, workspaceId: workspace }),
  );
});

it.each([false, true])(
  'lets a phone caller pull down the portrait without ending or muting the call (landscape: %s)',
  async (landscape) => {
    stubViewport(landscape ? 844 : 390, { touch: true, portrait: !landscape });
    const { user, adapter } = setup();
    await user.click(button('Call Sage'));
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Bill this call to' }),
      'personal',
    );
    await user.click(button('Start call'));
    const options = vi.mocked(startVoice).mock.calls[0]?.[0];
    if (!options) throw new Error('Missing voice attempt');
    act(() => {
      options.onActive(600, true);
    });
    expect(screen.getByRole('dialog', { name: 'Companion call' })).toHaveAttribute(
      'aria-modal',
      'true',
    );
    const portrait = screen.getByRole('heading', { name: 'Sage' });
    const touch = {
      pointerType: 'touch',
      pointerId: 1,
      isPrimary: true,
      clientX: 150,
      clientY: 260,
    };
    const start = { ...touch, clientY: 130 };
    fireEvent.pointerDown(portrait, start);
    fireEvent.pointerUp(portrait, { ...touch, clientY: 144 });
    fireEvent.pointerDown(portrait, start);
    fireEvent.pointerMove(portrait, touch);
    fireEvent.pointerCancel(portrait, touch);
    fireEvent.pointerUp(portrait, touch);
    fireEvent.pointerDown(portrait, start);
    fireEvent.pointerUp(portrait, { ...touch, clientX: 340 });
    expect(button('Minimize call')).toBeVisible();
    fireEvent.pointerDown(portrait, start);
    fireEvent.pointerMove(portrait, touch);
    fireEvent.pointerUp(portrait, touch);
    await waitFor(() => {
      expect(button('Expand call')).toHaveFocus();
    });
    expect(button('End call')).toBeEnabled();
    expect(adapter.signal.aborted).toBe(false);
    expect(adapter.mute).not.toHaveBeenCalled();
    await user.click(button('Expand call'));
    expect(button('Minimize call')).toBeVisible();
  },
);

it('requires an explicit payer, returns focus to Audio and keeps mute and end available while minimized', async () => {
  stubViewport(false);
  const { user, adapter, commands } = setup();
  const opener = button('Call Sage');
  await user.click(opener);
  const select = await screen.findByRole(
    'combobox',
    { name: 'Bill this call to' },
    { timeout: 8000 },
  );
  expect(screen.getByRole('dialog', { name: 'Companion call' })).toHaveAttribute(
    'aria-modal',
    'true',
  );
  expect(opener.closest('[inert]')).not.toBeNull();
  expect(button('Start call')).toBeDisabled();
  await user.selectOptions(select, 'instance');
  await expect(flushPendingWork()).resolves.toBeUndefined();
  await user.click(button('Start call'));
  await expect(flushPendingWork()).rejects.toThrow('unsaved');
  expect(startVoice).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ payer: 'instance', petId: launch.pet.id, workspaceId: workspace }),
  );
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  act(() => {
    options.onActive(600, true);
  });
  for (const name of [
    'Mute',
    'Audio',
    'Camera',
    'Share screen',
    'Captions',
    'Interrupt',
    'End call',
  ])
    expect(button(name)).toBeEnabled();
  await user.click(button('Audio'));
  await user.keyboard('{Escape}');
  await waitFor(() => {
    expect(button('Audio')).toHaveFocus();
  });
  await user.click(button('Call options'));
  expect(screen.getByRole('heading', { name: 'Sage' })).toBeVisible();
  expect(button('Mute')).toBeEnabled();
  expect(button('End call')).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Audio' })).toBeNull();
  const verbal = screen.getByRole('checkbox', { name: 'Allow verbal approvals' });
  expect(verbal).not.toBeChecked();
  await user.click(verbal);
  expect(verbal).toBeChecked();
  const all = screen.getByRole('checkbox', { name: 'Allow everything without asking' });
  expect(all).not.toBeChecked();
  await user.click(all);
  expect(all).toBeChecked();
  expect(localStorage.getItem(`nix.calls.allowAll.${subject}.${workspace}.${launch.pet.id}`)).toBe(
    'true',
  );
  expect(screen.queryByRole('checkbox', { name: 'Allow verbal approvals' })).toBeNull();
  await user.click(all);
  expect(screen.getByRole('checkbox', { name: 'Allow verbal approvals' })).toBeChecked();
  await user.click(button('Done'));
  await waitFor(() => {
    expect(button('Call options')).toHaveFocus();
  });
  await user.click(button('Minimize call'));
  await waitFor(() => {
    expect(button('Expand call')).toHaveFocus();
  });
  expect(screen.queryByRole('dialog', { name: 'Companion call' })).toBeNull();
  expect(opener.closest('[inert]')).toBeNull();
  await user.click(button('Mute'));
  expect(adapter.mute).toHaveBeenCalledWith(true);
  await user.click(button('Expand call'));
  expect(screen.getByRole('dialog', { name: 'Companion call' })).toHaveAttribute(
    'aria-modal',
    'true',
  );
  expect(button('Unmute')).toHaveAttribute('aria-pressed', 'true');
  await user.click(button('Interrupt'));
  expect(adapter.interrupt).toHaveBeenCalledOnce();
  await user.click(button('End call'));
  expect(adapter.signal.aborted).toBe(true);
  expect(await screen.findByText('Call ended')).toBeVisible();
  await expect(flushPendingWork()).rejects.toThrow('unsaved');
  await user.click(button('Discard'));
  await expect(flushPendingWork()).resolves.toBeUndefined();
  await waitFor(() => {
    expect(opener).toHaveFocus();
  });
  expect(commands).toEqual([{ operation: 'info' }]);
  await user.click(opener);
  expect(await screen.findByRole('combobox', { name: 'Bill this call to' })).toHaveValue(
    'instance',
  );
  await user.click(button('Close call setup'));
  expect(startVoice).toHaveBeenCalledTimes(1);
});

it('uses the current read and call choices for each request, including while minimized', async () => {
  const { user } = setup(<Launcher />, {
    state: 'ready',
    instanceAvailable: false,
    keyHint: '4242',
  });
  await user.click(button('Call Sage'));
  await waitFor(() => {
    expect(button('Start call')).toBeEnabled();
  });
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  act(() => {
    options.onActive(600, true);
  });
  const prompt = vi.fn();
  function read(id: string) {
    const respond = vi.fn();
    act(() => {
      options?.onRequest({
        id,
        claim: () => Promise.resolve(true),
        prompt,
        respond,
        args: JSON.stringify(flattenToolCall('find_action', { query: 'calendar' })),
      });
    });
    return respond;
  }
  await user.click(button('Minimize call'));
  const first = read('read1');
  await waitFor(() => {
    expect(first).toHaveBeenCalledExactlyOnceWith('confirmed', expect.any(String));
  });
  expect(button('Expand call')).toBeVisible();
  act(() => {
    writeReadWithoutAsking(false);
  });
  const manual = read('read2');
  expect(await screen.findByRole('button', { name: 'Read and share' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Sage' })).toBeVisible();
  expect(button('Mute')).toBeEnabled();
  expect(button('End call')).toBeEnabled();
  expect(manual).not.toHaveBeenCalled();
  await user.click(button('Decline request'));
  expect(manual).toHaveBeenCalledExactlyOnceWith('declined');
  await user.click(button('Call options'));
  await user.click(screen.getByRole('checkbox', { name: 'Allow verbal approvals' }));
  await user.click(screen.getByRole('checkbox', { name: 'Allow everything without asking' }));
  await user.click(button('Done'));
  const automatic = read('read3');
  await waitFor(() => {
    expect(automatic).toHaveBeenCalledExactlyOnceWith('confirmed', expect.any(String));
  });
  expect(prompt).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Read and share' })).toBeNull();
  await user.click(button('End call'));
});

it('keeps call controls and the permission switch available throughout automatic reads', async () => {
  const { user } = setup(<Launcher />, {
    state: 'ready',
    instanceAvailable: false,
    keyHint: '4242',
  });
  await user.click(button('Call Sage'));
  await waitFor(() => {
    expect(button('Start call')).toBeEnabled();
  });
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  act(() => {
    options.onActive(600, true);
  });
  const args = JSON.stringify(flattenToolCall('find_action', { query: 'calendar' }));
  const mute = button('Mute');
  const read = vi.fn();
  act(() => {
    options.onRequest({ id: 'first', args, claim: () => Promise.resolve(true), respond: read });
  });
  expect(button('Mute')).toBe(mute);
  expect(button('Interrupt')).toBeEnabled();
  await waitFor(() => {
    expect(read).toHaveBeenCalledExactlyOnceWith('confirmed', expect.any(String));
  });
  await user.click(button('Call options'));
  const all = screen.getByRole('checkbox', { name: 'Allow everything without asking' });
  await user.click(all);
  const respond = vi.fn();
  let finish!: (success: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const claim = vi.fn(() => pending);
  act(() => {
    options.onRequest({ id: 'second', args, claim, respond });
  });
  await waitFor(() => {
    expect(claim).toHaveBeenCalledOnce();
  });
  expect(all).toHaveFocus();
  await user.click(all);
  expect(all).not.toBeChecked();
  await act(async () => {
    finish(true);
    await pending;
  });
  expect(respond).toHaveBeenCalledExactlyOnceWith('declined');
  expect(screen.queryByRole('button', { name: 'Read and share' })).toBeNull();
  await user.click(button('Done'));
  await user.click(button('End call'));
});

it('stays compact for an automatic write and expands only for a required review', async () => {
  const { user } = setup(<Launcher />, {
    state: 'ready',
    instanceAvailable: false,
    keyHint: '4242',
  });
  await user.click(button('Call Sage'));
  await waitFor(() => {
    expect(button('Start call')).toBeEnabled();
  });
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  act(() => {
    options.onActive(600, true);
  });
  await user.click(button('Call options'));
  await user.click(screen.getByRole('checkbox', { name: 'Apply eligible changes without asking' }));
  await user.click(button('Done'));
  await user.click(button('Minimize call'));
  function propose(id: string, markdown: string) {
    // End the test request at the claim boundary, before a real note could be created.
    const claim = vi.fn(() => Promise.resolve(false));
    const respond = vi.fn();
    act(() => {
      options?.onRequest({
        id,
        claim,
        respond,
        args: JSON.stringify(flattenToolCall('create_note', { title: 'Plan', markdown })),
      });
    });
    return { claim, respond };
  }
  const eligible = propose('plain', 'Trip checklist');
  expect(button('Expand call')).toBeVisible();
  expect(screen.queryByText('Review')).toBeNull();
  await waitFor(() => {
    expect(eligible.claim).toHaveBeenCalledOnce();
    expect(eligible.respond).toHaveBeenCalledExactlyOnceWith('declined');
  });
  expect(button('Expand call')).toBeVisible();
  const linked = propose('linked', '[Read more](https://example.org)');
  await user.click(await screen.findByRole('button', { name: 'Decline request' }));
  expect(linked.claim).not.toHaveBeenCalled();
  expect(linked.respond).toHaveBeenCalledExactlyOnceWith('declined');
  await user.click(button('End call'));
});

it('retains automatic reads when the browser picker is cancelled before any visual input', async () => {
  const { adapter, user } = setup();
  await user.click(button('Call Sage'));
  await user.selectOptions(
    await screen.findByRole('combobox', { name: 'Bill this call to' }),
    'personal',
  );
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  act(() => {
    options.onActive(60, true);
  });
  await user.click(button('Share screen'));
  expect(adapter.share).toHaveBeenCalledWith('screen');
  const respond = vi.fn();
  act(() => {
    options.onVisual(null);
    options.onRequest({
      id: 'after-picker-cancel',
      args: JSON.stringify(flattenToolCall('find_action', { query: 'calendar' })),
      claim: () => Promise.resolve(true),
      respond,
    });
  });
  await waitFor(() => {
    expect(respond).toHaveBeenCalledExactlyOnceWith('confirmed', expect.any(String));
  });
  expect(screen.queryByRole('button', { name: 'Read and share' })).toBeNull();
  await user.click(button('End call'));
});

it('can stop a visual source while an approval covers the main controls', async () => {
  const { adapter, user } = setup();
  await user.click(button('Call Sage'));
  await user.selectOptions(
    await screen.findByRole('combobox', { name: 'Bill this call to' }),
    'personal',
  );
  await user.click(button('Start call'));
  const options = vi.mocked(startVoice).mock.calls[0]?.[0];
  if (!options) throw new Error('Missing voice attempt');
  const respond = vi.fn();
  act(() => {
    options.onActive(60, true);
  });
  await user.click(button('Share screen'));
  act(() => {
    options.onVisual({} as MediaStream, 'screen');
    options.onRequest({
      id: 'nav-1',
      claim: () => Promise.resolve(true),
      args: JSON.stringify({ action: 'navigate', destination: 'calendar', title: '', text: '' }),
      respond,
    });
  });
  expect(await screen.findByRole('button', { name: 'Open Calendar' })).toBeVisible();
  const stop = screen
    .getAllByRole('button', { name: 'Stop sharing' })
    .find((b) => !b.closest('[inert]'));
  if (!stop) throw new Error('No reachable stop-sharing control');
  await user.click(stop);
  expect(adapter.stopVisual).toHaveBeenCalledOnce();
  expect(respond).not.toHaveBeenCalled();
  await user.click(button('End call'));
  expect(screen.getByText('Call ended')).toBeVisible();
  expect(respond).not.toHaveBeenCalled();
});
