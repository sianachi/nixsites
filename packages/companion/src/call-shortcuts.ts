import { WORKSPACE_DESTINATIONS } from '@nix/structure-spec';
import { z } from 'zod';

export const actions = [
  'navigate',
  'current_item',
  'open_item',
  'open_event',
  'click',
  'highlight',
  'create_note',
  'add_task',
  'remember',
  'review_in_chat',
] as const;
// Owners can follow a Trash link themselves. A voice shortcut must not
// navigate there, even when the workspace grants automatic tool access.
export const destinations = [
  ...WORKSPACE_DESTINATIONS.filter((d) => d !== 'trash'),
  'none',
] as const;
export const workspaceDestination = z.enum(WORKSPACE_DESTINATIONS);
type Destination = z.infer<typeof workspaceDestination>;

export function callDestinationAllowed(
  name: Destination | 'none',
  scope: { workspaceAccess: boolean; readOnly: boolean; rootItemId: string },
): boolean {
  if (name === 'none') return true;
  if (scope.rootItemId || name === 'trash') return false;
  if (name === 'daily') return scope.workspaceAccess && !scope.readOnly;
  if (
    name === 'workspaces' ||
    name === 'automations' ||
    name === 'activity' ||
    name === 'companion'
  )
    return scope.workspaceAccess;
  return true;
}

export const destinationLabels = {
  home: 'Homebase',
  'my-day': 'My Day',
  daily: 'Daily notes',
  calendar: 'Calendar',
  habits: 'Habits',
  graph: 'Graph',
  bookmarks: 'Bookmarks',
  chats: 'Chats',
  settings: 'Settings',
  attachments: 'Attachments',
  automations: 'Automations',
  activity: 'Pet activity',
  companion: 'Companion',
  workspaces: 'Workspaces',
  trash: 'Trash',
} as const satisfies Record<Destination, string>;

export function destinationPath(name: Destination, workspaceId: string): string {
  const root = '/w/' + encodeURIComponent(workspaceId);
  switch (name) {
    case 'home':
      return root;
    case 'automations':
      return root + '/chats?tab=automations';
    case 'companion':
      return root + '/pet';
    case 'activity':
      return root + '/pet/activity';
    default:
      return root + '/' + name;
  }
}

/** Only exact paths from the known workspace can become links. */
export function destinationLabel(
  href: string,
  workspaceIds: readonly string[],
): string | undefined {
  for (const id of workspaceIds) {
    for (const name of WORKSPACE_DESTINATIONS)
      if (href === destinationPath(name, id)) return destinationLabels[name];
  }
  return undefined;
}

export const assistArguments = z
  .strictObject({
    action: z.enum(actions),
    destination: z.enum(destinations),
    title: z.string().trim().max(240),
    text: z.string().trim().max(6000),
  })
  .refine(({ action, destination, title, text }) => {
    switch (action) {
      case 'navigate':
      case 'highlight':
        return destination !== 'none' && !title && !text;
      case 'click':
      case 'open_event':
        return destination === 'none' && !!title && text.length <= 240;
      case 'open_item':
        return destination === 'none' && !!(title || text) && text.length <= 240;
      case 'current_item':
      case 'review_in_chat':
        return destination === 'none' && !title && !text;
      default:
        return true;
    }
  });
