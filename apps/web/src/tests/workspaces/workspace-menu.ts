import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

/** The profile menu's trigger, last in the title row, which carries the workspace list. */
export function profileTrigger(): HTMLElement | null {
  const triggers = document.querySelectorAll<HTMLElement>(
    'header[aria-label="Workspace controls"] button[aria-haspopup]',
  );
  return triggers[triggers.length - 1] ?? null;
}

export async function openProfileMenu(user: UserEvent): Promise<void> {
  await waitFor(() => {
    expect(profileTrigger()).not.toBeNull();
  });
  const trigger = profileTrigger();
  if (trigger === null) throw new Error('No profile menu trigger.');
  await user.click(trigger);
}

/** The workspace switcher in the title row, first of the header's menus; it lists the workspaces. */
export function workspaceTrigger(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    'header[aria-label="Workspace controls"] button[aria-haspopup]',
  );
}

export async function openWorkspaceMenu(user: UserEvent): Promise<void> {
  await waitFor(() => {
    expect(workspaceTrigger()).not.toBeNull();
  });
  const trigger = workspaceTrigger();
  if (trigger === null) throw new Error('No workspace menu trigger.');
  await user.click(trigger);
}

/** Opens the full workspace panel (search, pins, groups, management) from the title row's workspace menu. */
export async function openWorkspacePanel(user: UserEvent): Promise<void> {
  await openWorkspaceMenu(user);
  await user.click(screen.getByRole('button', { name: 'All workspaces…' }));
}
