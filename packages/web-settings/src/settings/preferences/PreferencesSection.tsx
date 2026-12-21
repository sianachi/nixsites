import { type ReactElement } from 'react';
import { Button, Icon } from '@nix/ui';
import { Palette, PanelLeft } from 'lucide-react';
import { ThemeButton } from '@nix/web-foundation/theme/theme-choice';

import { useCapabilities } from '@nix/web-platform/session/capabilities-context';
import { usePublishingPreference } from '../publishing/publishing-preference';
import { PreferenceToggle } from '../shared/preference-toggle';
import { ScopeNote } from '../shared/saved-mark';
import { SettingsSection } from '../shared/settings-section';

export function PreferencesSection({
  onOpenPreferences,
}: {
  readonly onOpenPreferences?: ((section: 'theme' | 'sidebar') => void) | undefined;
} = {}): ReactElement {
  const sites = useCapabilities().sites;
  const publishing = usePublishingPreference((state) => state.enabled);
  const setPublishing = usePublishingPreference((state) => state.setEnabled);

  return (
    <>
      <SettingsSection title="Appearance">
        <div className="flex flex-wrap items-center gap-2">
          {onOpenPreferences ? (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  onOpenPreferences('theme');
                }}
              >
                <Icon icon={Palette} size="sm" /> Theme
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  onOpenPreferences('sidebar');
                }}
              >
                <Icon icon={PanelLeft} size="sm" /> Sidebar and tools
              </Button>
            </>
          ) : (
            <ThemeButton />
          )}
        </div>
      </SettingsSection>
      {sites ? (
        <SettingsSection
          title="General"
          scope={<ScopeNote>Saved to your account, all devices</ScopeNote>}
        >
          <PreferenceToggle
            label="Show publishing on pages"
            checked={publishing}
            onChange={setPublishing}
            description="Adds Publish as a site to the page menu and the item panel"
            unsaved={null}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
