import { createContext, use } from 'react';

export interface SharedChatItem {
  readonly id: string;
  readonly title: string;
}

/** Workspace surfaces ask the signed-in shell to open Chats. They never post a message. */
export interface ChatActions {
  readonly workspaceId: string;
  readonly viewerId: string | null;
  readonly message: (personId: string) => void;
  /** Returns true only for an exact, same-origin message address. */
  readonly followMessage: (href: string) => boolean;
  readonly findPerson: (name: string) => void;
  readonly dismiss: () => void;
  readonly share: (item: SharedChatItem) => void;
}

export const ChatActionsContext = createContext<ChatActions | null>(null);

export function useChatActions(): ChatActions | null {
  return use(ChatActionsContext);
}
