import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { effectivePayer, useCallPreferences } from '../../../pets/calls/call-settings';

const first = 'call-preference-first';
const second = 'call-preference-second';
const initialSession = useSessionStore.getState();

function signIn(subject: string): void {
  useSessionStore.getState().signInSucceeded({ subject, name: subject, email: null });
}

afterEach(() => {
  useSessionStore.setState(initialSession);
  localStorage.removeItem('nix.calls.v1.' + first);
  localStorage.removeItem('nix.calls.v1.' + second);
});

it('remembers the last choice for each account across remounts and account changes', () => {
  signIn(first);
  const firstPanel = renderHook(useCallPreferences);
  expect(firstPanel.result.current.value.payer).toBe('');
  act(() => {
    firstPanel.result.current.change({ payer: 'instance', minutes: 15 });
  });
  expect(firstPanel.result.current.stored).toBe(true);
  firstPanel.unmount();

  const nextPanel = renderHook(useCallPreferences);
  expect(nextPanel.result.current.value).toMatchObject({ payer: 'instance', minutes: 15 });
  act(() => {
    signIn(second);
  });
  expect(nextPanel.result.current.value).toMatchObject({ payer: '', minutes: 10 });
  act(() => {
    nextPanel.result.current.change({ payer: 'personal' });
  });
  act(() => {
    signIn(first);
  });
  expect(nextPanel.result.current.value).toMatchObject({ payer: 'instance', minutes: 15 });
});

it('uses the sole available payer without replacing the last explicit choice', () => {
  signIn(first);
  const { result } = renderHook(useCallPreferences);
  act(() => {
    result.current.change({ payer: 'personal' });
  });
  const ready = { state: 'ready', instanceAvailable: true } as const;
  expect(effectivePayer(ready, result.current.value.payer)).toBe('instance');
  expect(effectivePayer({ ...ready, keyHint: '4242' }, result.current.value.payer)).toBe(
    'personal',
  );
  expect(effectivePayer({ ...ready, state: 'disabled' }, 'personal')).toBe('');
});
