import { createNixClient, type NixClient, type PetSettings } from '@nix/api-client';
import { ApiClientOverrideProvider } from '@nix/web-platform/api/api-client-provider';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import {
  AfterCall,
  eligibleFacts,
  rememberAfterSave,
  summary,
  transcript,
} from '../../../pets/calls/call-history';
import { eligible, type Preferences } from '../../../pets/calls/call-settings';
import type { Finished } from '../../../pets/calls/voice';

const workspaceId = '44444444-4444-4444-8444-444444444441';
const call: Finished = {
  id: '44444444-4444-4444-8444-444444444442',
  confirmed: true,
  reason: '',
  captions: [
    { speaker: 'You', text: 'I prefer reminders on Sundays.' },
    { speaker: 'Companion', text: 'I can do that.' },
    { speaker: 'Nix', text: 'Task added.' },
  ],
};
const fact = 'I prefer reminders on Sundays.';
const previous = {
  id: '44444444-4444-4444-8444-444444444443',
  text: 'Earlier memory',
  createdAt: '2026-01-01T00:00:00Z',
};
function harness(mode: 'always' | 'ask' | 'off', failure = false) {
  let settings: PetSettings = {
    enabled: false,
    activePetId: null,
    profiles: [],
    inlineWriting: false,
    memories: [previous],
    memoryMode: mode,
  };
  const operations: string[] = [];
  const bodies: unknown[] = [];
  const client: NixClient = {
    ...createNixClient({
      baseUrl: 'http://nix.invalid',
      tokens: {
        getAccessToken: () => Promise.resolve(null),
        refreshAccessToken: () => Promise.resolve(null),
      },
    }),
    query: (endpoint) => {
      operations.push(endpoint.operation);
      return Promise.resolve(endpoint.schema.parse({ revision: 5, settings }));
    },
    execute: (endpoint) => {
      operations.push(endpoint.operation);
      bodies.push(endpoint.body);
      if (endpoint.operation === 'pets.call') {
        if (failure) {
          failure = false;
          return Promise.reject(new Error('Connection lost'));
        }
        return Promise.resolve(endpoint.schema.parse({ state: 'saved' }));
      }
      if (endpoint.operation !== 'pets.saveSettings') throw new Error('Unexpected operation');
      settings = (endpoint.body as { settings: PetSettings }).settings;
      return Promise.resolve(endpoint.schema.parse({ revision: 6, settings }));
    },
  };
  const onClose = vi.fn();
  return {
    operations,
    bodies,
    client,
    onClose,
    memories: () => settings.memories,
    render(initial: Preferences['keep']) {
      render(
        <ApiClientOverrideProvider client={client}>
          <AfterCall
            workspaceId={workspaceId}
            call={call}
            mode={mode}
            initial={initial}
            facts={[fact]}
            onClose={onClose}
          />
        </ApiClientOverrideProvider>,
      );
      return userEvent.setup();
    },
  };
}

it.each(['always', 'ask', 'off'] as const)(
  'only preselects a transcript, then discards pending facts without writing in %s mode',
  async (mode) => {
    const test = harness(mode);
    const user = test.render('transcript');
    expect(screen.getByRole('combobox')).toHaveValue('transcript');
    expect(screen.getByRole('textbox')).toHaveValue(transcript(call.captions));
    expect(test.operations).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Discard call' }));
    expect(test.onClose).toHaveBeenCalledOnce();
    expect(test.operations).toEqual([]);
    expect(test.memories()).toEqual([previous]);
  },
);

it('a failed save protects memory, and a successful retry only then publishes approved facts', async () => {
  const test = harness('ask', true);
  const user = test.render('summary');
  await user.click(screen.getByRole('checkbox', { name: fact }));
  await user.click(screen.getByRole('button', { name: 'Save summary' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Try again');
  expect(test.operations).toEqual(['pets.call']);
  expect(test.onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save summary' }));
  await waitFor(() => {
    expect(test.onClose).toHaveBeenCalledOnce();
  });
  expect(test.operations).toEqual(['pets.call', 'pets.call', 'pets.settings', 'pets.saveSettings']);
  expect(test.bodies[0]).toEqual({
    operation: 'save',
    callId: call.id,
    kind: 'summary',
    content: summary(call.captions),
  });
  expect(test.bodies[1]).toEqual(test.bodies[0]);
  expect(test.memories()?.map((m) => m.text)).toEqual([previous.text, fact]);
});

it('removes a potentially committed save when the response was lost and the caller discards', async () => {
  const test = harness('always', true);
  const user = test.render('transcript');
  await user.click(screen.getByRole('button', { name: 'Save transcript' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Try again');
  await user.click(screen.getByRole('button', { name: 'Discard call' }));
  await waitFor(() => {
    expect(test.onClose).toHaveBeenCalledOnce();
  });
  expect(test.bodies.at(-1)).toEqual({ operation: 'forget', callId: call.id });
  expect(test.operations).toEqual(['pets.call', 'pets.call']);
  expect(test.memories()).toEqual([previous]);
});

it.each(['off', 'ask'] as const)(
  'respects %s memory on save with no explicit fact approval',
  async (mode) => {
    const test = harness(mode);
    const user = test.render('transcript');
    await user.click(screen.getByRole('button', { name: 'Save transcript' }));
    await waitFor(() => {
      expect(test.onClose).toHaveBeenCalledOnce();
    });
    expect(test.bodies).toEqual([
      {
        operation: 'save',
        callId: call.id,
        kind: 'transcript',
        content: transcript(call.captions),
      },
    ]);
    expect(test.memories()).toEqual([previous]);
  },
);

it('uses the stricter setting if memory changes mid-call and never evicts older facts', async () => {
  expect(eligibleFacts([fact], [], 'ask', 'always')).toEqual([]);
  expect(eligibleFacts([fact], [], 'always', 'ask')).toEqual([]);
  expect(eligibleFacts([fact], [fact], 'always', 'off')).toEqual([]);
  const test = harness('always');
  const undo = await rememberAfterSave(test.client, [fact, fact, previous.text], [], 'always');
  expect(test.memories()).toHaveLength(2);
  expect(undo).not.toBeNull();
  await undo?.();
  expect(test.memories()).toEqual([previous]);
});

it('never infers a payer from the one available key or substitutes on revocation', () => {
  const ready = { state: 'ready', instanceAvailable: true, keyHint: '1234' } as const;
  expect(eligible(ready, '')).toBe(false);
  expect(eligible(ready, 'personal')).toBe(true);
  expect(eligible(ready, 'instance')).toBe(true);
  expect(eligible({ ...ready, keyHint: null }, 'personal')).toBe(false);
  expect(eligible({ ...ready, instanceAvailable: false }, 'instance')).toBe(false);
  expect(eligible({ ...ready, state: 'disabled' }, 'personal')).toBe(false);
  expect(eligible({ ...ready, state: 'disabled' }, 'instance')).toBe(false);
});
