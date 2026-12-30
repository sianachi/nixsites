import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAiConfigured } from '../../api/use-ai-configured';

const state = vi.hoisted((): { saved: unknown } => ({ saved: null }));
vi.mock('../../api/use-pet-settings', () => ({ usePetSettings: () => ({ saved: state.saved }) }));

function configured(saved: unknown): boolean {
  state.saved = saved;
  return renderHook(useAiConfigured).result.current;
}

it('is configured only when companions are on and the active companion exists', () => {
  const profiles = [{ id: 'a' }];
  expect(configured({ settings: { enabled: true, activePetId: 'a', profiles } })).toBe(true);
  expect(configured({ settings: { enabled: false, activePetId: 'a', profiles } })).toBe(false);
  expect(configured({ settings: { enabled: true, activePetId: null, profiles } })).toBe(false);
  expect(configured({ settings: { enabled: true, activePetId: 'b', profiles } })).toBe(false);
  expect(configured({ settings: { enabled: true, activePetId: 'a', profiles: [] } })).toBe(false);
});

it('is not configured while the settings load', () => {
  expect(configured(null)).toBe(false);
});
