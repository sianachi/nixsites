import { flushPendingWork } from '@nix/web-foundation/lib/pending-work';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { clearPetDrafts, usePetDraft } from '@nix/web-foundation/lib/pet-drafts';
afterEach(clearPetDrafts);
it('shares the draft across surfaces, isolates workspace and pet, and clears it for sign-out', () => {
  const a = renderHook(() => usePetDraft('workspace', 'pet'));
  act(() => {
    a.result.current[1]('Private draft');
  });
  const b = renderHook(() => usePetDraft('workspace', 'pet'));
  const other = renderHook(() => usePetDraft('other', 'pet'));
  const note = renderHook(() => usePetDraft('workspace', 'pet', 'note'));
  expect(note.result.current[0]).toBe('');
  const otherPet = renderHook(() => usePetDraft('workspace', 'other-pet'));
  expect(b.result.current[0]).toBe('Private draft');
  expect(other.result.current[0]).toBe('');
  expect(otherPet.result.current[0]).toBe('');
  act(clearPetDrafts);
  expect(a.result.current[0]).toBe('');
  expect(b.result.current[0]).toBe('');
});

it('keeps text typed while a submitted message is being accepted', () => {
  const first = renderHook(() => usePetDraft('workspace', 'pet'));
  const second = renderHook(() => usePetDraft('workspace', 'pet'));
  act(() => {
    first.result.current[1]('Draw a flowchart');
  });

  const [submitted, originalSetter] = first.result.current;
  act(() => {
    second.result.current[1]('What else can you draw?');
    originalSetter((current) => (current === submitted ? '' : current));
  });
  expect(first.result.current[0]).toBe('What else can you draw?');
});

it('holds updates after closing a Pet draft until the last draft is cleared or signed out', async () => {
  const pet = renderHook(() => usePetDraft('workspace', 'pet'));
  const other = renderHook(() => usePetDraft('workspace', 'other'));
  act(() => {
    pet.result.current[1]('First draft');
    other.result.current[1]('Second draft');
  });
  pet.unmount();
  act(() => {
    other.result.current[1]('');
  });
  await expect(flushPendingWork()).rejects.toThrow('unsaved');
  act(clearPetDrafts);
  await expect(flushPendingWork()).resolves.toBeUndefined();
});
