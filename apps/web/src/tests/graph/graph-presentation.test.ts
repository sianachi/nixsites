import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PRESENTATION, readGraphPresentation } from '../../graph/graph-presentation';
import { memoryStorage } from '@nix/web-foundation/testing/memory-storage';
let storage: Storage;
beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
});
afterEach(() => {
  vi.unstubAllGlobals();
});
it.each([
  'broken',
  '{"a":{"representation":"future","focusId":null,"distance":1}}',
  '{"a":{"representation":"focused","focusId":null,"distance":500}}',
])('recovers safely from invalid device preferences: %s', (value) => {
  storage.setItem('nix.graph-presentation', value);
  expect(readGraphPresentation('a')).toEqual(DEFAULT_PRESENTATION);
});
