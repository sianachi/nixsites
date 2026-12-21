import type { ReactNode } from 'react';
import { within } from '@testing-library/dom';
import { DailyNotesSwitch } from '@nix/web-settings/settings/daily-notes/daily-notes-switch';
import { WorkspaceManagementSection } from '@nix/web-workspaces/workspaces/workspace-management-section';
import { WorkspaceStory } from './workspace-story';
import { WorkspacesPage } from './workspaces-page';

export default { title: 'Nix/Workspaces/Settings', parameters: { layout: 'fullscreen' } };

export const Owner = {
  render: (): ReactNode => (
    <WorkspaceStory path="/settings">
      <div className="p-4">
        <WorkspaceManagementSection dailyNotesSwitch={<DailyNotesSwitch />} />
      </div>
    </WorkspaceStory>
  ),
};
export const DarkOwner = { ...Owner, globals: { ground: 'dark' } };

export const Directory = {
  render: (): ReactNode => (
    <WorkspaceStory path="/workspaces">
      <div className="flex h-dvh flex-col">
        <WorkspacesPage />
      </div>
    </WorkspaceStory>
  ),
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    const manage = await canvas.findByRole('link', { name: 'Manage Design studio' });
    manage.click();
    await canvas.findByRole('heading', { name: 'Design studio' });
  },
};

export const Invite = {
  ...Owner,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    const canvas = within(canvasElement);
    (await canvas.findByRole('button', { name: 'Invite' })).click();
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Invite to Shared research',
    });
    await within(dialog).findByText('Grace Hopper');
  },
};
