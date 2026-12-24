import type { ReactNode } from 'react';
import { Dialog } from '@nix/ui';
import { Settings2 } from 'lucide-react';
import { useLayoutKind, useNarrowViewport } from '@nix/web-foundation/layout/viewport';
import { InRouteDialogContext } from '@nix/web-foundation/layout/route-dialog-context';
import { SettingsPage } from '../pages/settings-page';
import { SettingsNavigationContext } from '../pages/settings-navigation-context';
import { useZenLayoutPreview, ZenLayoutPreview } from './zen-layout-preview';
import { WorkspaceStory } from '../pages/workspace-story';

export default { title: 'Nix/Shell/Settings', parameters: { layout: 'fullscreen' } };

function Example(): ReactNode {
  const desktop = useLayoutKind() === 'desktop';
  const narrow = useNarrowViewport();
  const preview = useZenLayoutPreview(null);
  const body = (
    <SettingsNavigationContext.Provider value={{ close: undefined, openPreferences: preview.open }}>
      <SettingsPage />
      <ZenLayoutPreview preview={preview} narrow={narrow} />
    </SettingsNavigationContext.Provider>
  );
  return desktop ? (
    <InRouteDialogContext.Provider value>
      <Dialog
        open
        title="Settings"
        titleIcon={Settings2}
        presentation="workspace"
        className="sm:max-w-5xl"
        onClose={() => undefined}
      >
        {body}
      </Dialog>
    </InRouteDialogContext.Provider>
  ) : (
    <div className="flex h-dvh flex-col">{body}</div>
  );
}

export const Navigation = {
  render: (): ReactNode => (
    <WorkspaceStory path="/settings">
      <Example />
    </WorkspaceStory>
  ),
};
export const DarkNavigation = { ...Navigation, globals: { ground: 'dark' } };
export const Appearance = {
  render: (): ReactNode => (
    <WorkspaceStory path="/settings?tab=preferences">
      <Example />
    </WorkspaceStory>
  ),
};
