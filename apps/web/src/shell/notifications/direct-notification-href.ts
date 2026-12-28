import type { NotificationDto } from '@nix/api-client';

export function directNotificationHref(notification: NotificationDto): string | null {
  const { directConversationId, workspaceId, chatFollowUpId } = notification;
  if (chatFollowUpId != null && workspaceId !== null)
    return `/w/${workspaceId}/chats?followUp=${chatFollowUpId}`;
  return directConversationId != null && workspaceId !== null
    ? `/w/${workspaceId}/chats?direct=${directConversationId}`
    : null;
}
