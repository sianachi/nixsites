import type { ReactNode } from 'react';
import type { PetPlanSourceScope } from '@nix/api-client';

export interface ConversationPlanBatch {
  readonly conversationId: string;
  readonly turnId: string;
  readonly toolIds: readonly string[];
  readonly sourceScope: PetPlanSourceScope;
  readonly brief: string;
  readonly afterMessageId?: string;
  readonly rootItemId: string | null;
  readonly readOnly: boolean;
}

export interface ConversationJobEntry {
  readonly id: string;
  readonly afterMessageId?: string;
  /** The work is over (done, stopped or cancelled): nothing is waiting on the person. */
  readonly finished?: boolean;
  readonly content: ReactNode;
}

export interface ConversationJobMessage {
  readonly text: string;
  readonly onStarted: () => void;
  readonly afterMessageId: string | undefined;
  readonly focusComposer: () => void;
}

export interface ConversationJobs {
  readonly consentMode?: 'plan';
  readonly adoptTools?: ((batch: ConversationPlanBatch) => void) | undefined;
  readonly ready: boolean;
  readonly busy: boolean;
  readonly canSubmit: (text: string) => boolean;
  /** `force` starts a job whatever the wording; the person chose it. */
  readonly submit: (message: ConversationJobMessage, force?: boolean) => boolean;
  readonly panel: () => ReactNode;
  readonly timeline: readonly ConversationJobEntry[];
  /** A new conversation begins: finished work so far leaves the timeline. */
  readonly startFresh?: (() => void) | undefined;
  /** Opens and closes the job settings above, from the composer's "+" menu. */
  readonly settings?:
    { readonly label: string; readonly open: boolean; readonly onToggle: () => void } | undefined;
  readonly activityHref?: string;
  readonly attachMessage?: (text: string, draft: string) => string;
}
