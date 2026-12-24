import { type ReactElement } from 'react';
import { ChoiceButton } from '@nix/ui';
import { ThemeButton } from '@nix/web-foundation/theme/theme-choice';

import { useCapabilities } from '@nix/web-platform/session/capabilities-context';
import { usePublishingPreference } from '../publishing/publishing-preference';
import { PreferenceToggle } from '../shared/preference-toggle';
import { ScopeNote } from '../shared/saved-mark';
import { SettingsSection } from '../shared/settings-section';

function AppearanceIllustration({ theme }: { readonly theme: boolean }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className="flex h-14 w-full shrink-0 overflow-hidden rounded-md border border-accent/20 bg-background"
    >
      <span className="flex w-1/3 flex-col gap-1 border-r border-divider bg-accent/10 p-1.5">
        <span className="mb-0.5 size-2 rounded-sm bg-accent-fill" />
        <span className="h-1 rounded-full bg-accent/70" />
        <span className="h-1 rounded-full bg-accent/30" />
        <span className="h-1 rounded-full bg-accent/30" />
      </span>
      <span className="flex flex-1 flex-col justify-center gap-1 p-1.5">
        <span className="h-1 w-2/3 rounded-full bg-foreground/50" />
        <span className="h-1 rounded-full bg-foreground/15" />
        {theme ? (
          <span className="mt-1 flex gap-1">
            <span className="size-2.5 rounded-full bg-accent-fill" />
            <span className="size-2.5 rounded-full bg-series-2" />
            <span className="size-2.5 rounded-full bg-series-3" />
          </span>
        ) : (
          <span className="mt-1 h-2 rounded-sm bg-accent/30" />
        )}
      </span>
    </span>
  );
}

const appearanceOptions = [
  { section: 'theme', label: 'Theme', detail: 'Mode and accent color' },
  { section: 'sidebar', label: 'Sidebar and tools', detail: 'Shortcuts and editor controls' },
] as const;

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
        {onOpenPreferences ? (
          <div className="@container">
            <div className="grid gap-2 @lg:grid-cols-2">
              {appearanceOptions.map(({ section, label, detail }) => (
                <ChoiceButton
                  key={section}
                  aria-haspopup="dialog"
                  label={label}
                  detail={detail}
                  illustration={<AppearanceIllustration theme={section === 'theme'} />}
                  onClick={() => {
                    onOpenPreferences(section);
                  }}
                />
              ))}
            </div>
          </div>
        ) : (
          <ThemeButton />
        )}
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
