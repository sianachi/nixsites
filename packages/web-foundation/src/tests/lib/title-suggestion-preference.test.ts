import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerSyncedSetting, settingChanged } from '../../lib/ui-settings-sync';
import { useTitleSuggestionPreference } from '../../lib/suggestion-preferences';

vi.mock('../../lib/ui-settings-sync', () => ({
  registerSyncedSetting: vi.fn(),
  settingChanged: vi.fn(),
}));

describe('title suggestion preference', () => {
  beforeEach(() => {
    vi.mocked(settingChanged).mockClear();
    useTitleSuggestionPreference.setState({ setting: 'on', saved: true });
  });

  it('is on by default and syncs as the account boolean', () => {
    expect(useTitleSuggestionPreference.getState().setting).toBe('on');
    useTitleSuggestionPreference.getState().setSetting('off');
    expect(settingChanged).toHaveBeenLastCalledWith('editor.titleSuggestions', false);
    useTitleSuggestionPreference.getState().setSetting('on');
    expect(settingChanged).toHaveBeenLastCalledWith('editor.titleSuggestions', true);
  });

  it('registers the key with a default of on', () => {
    expect(vi.mocked(registerSyncedSetting)).toHaveBeenCalledWith(
      'editor.titleSuggestions',
      expect.objectContaining({ defaultValue: true }),
    );
  });
});
