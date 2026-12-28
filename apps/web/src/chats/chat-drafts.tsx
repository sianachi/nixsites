import type { ReactNode } from 'react';
import { ChatDraftContext, useDirectDrafts } from './use-direct-drafts';

export function ChatDraftProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const drafts = useDirectDrafts();
  return <ChatDraftContext value={drafts}>{children}</ChatDraftContext>;
}
