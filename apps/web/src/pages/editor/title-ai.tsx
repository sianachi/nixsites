import { Button, Icon, Menu, useUndo, type MenuEntry } from '@nix/ui';
import { Sparkles } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

import { useApiClient } from '@nix/web-platform/api/api-client-provider';
import { useInlineAiAvailable } from '@nix/web-editor/editor/inline-ai/use-inline-ai-available';
import {
  CLEANUP_INSTRUCTION,
  TITLE_INSTRUCTION,
  checkTitle,
  useInlineSuggestion,
  useOnline,
} from '@nix/web-editor/editor/inline-ai/inline-suggestion';
import { SuggestionAction, SuggestionHint } from '@nix/web-views/suggest/suggestion-hint';
import type { ShellContext } from '../../shell/shell-context';
import {
  acceptTitleOffer,
  applyTitle,
  clearTitleOffer,
  useTitleOffers,
  isUntitled,
} from './title-suggestions';

/** What the page knows that lets the header offer title suggestions for this item. */
export interface TitleAiSource {
  readonly workspaceId: string;
  /** Whether there is anything to suggest a title from: the note's text, or children to read. */
  readonly canSuggest: boolean;
  /** The material for "Suggest a title"; read when the entry is chosen, never while drawing. */
  readonly material: () => string;
}

/**
 * The AI control beside an item's title and the hint under it. Every result is a suggestion: the
 * title changes only when Use is pressed, through the same rename and undo the title field uses.
 *
 * Both parts are `null` when inline AI is off, the browser is offline or the page passed no
 * source (an item that cannot be renamed).
 */
export function useTitleAi(args: {
  readonly source: TitleAiSource | undefined;
  readonly tree: ShellContext['tree'];
  readonly itemId: string;
  readonly title: string;
}): { readonly control: ReactNode; readonly hint: ReactNode } {
  const { source, tree, itemId, title } = args;
  const available = useInlineAiAvailable();
  const online = useOnline();
  const undo = useUndo();
  const client = useApiClient();
  const suggestion = useInlineSuggestion(source?.workspaceId ?? '', itemId);
  const offer = useTitleOffers((state) => state.offers[itemId]);
  const controlRef = useRef<HTMLButtonElement | null>(null);
  // Which entry is in flight, so the working line can say what it is thinking of.
  const [task, setTask] = useState<'suggest' | 'cleanup'>('suggest');
  // One Use at a time: the rename is awaited, so a second press must not rename twice.
  const applying = useRef(false);

  if (source === undefined || !available) return { control: null, hint: null };

  const once = (work: () => Promise<unknown>): void => {
    if (applying.current) return;
    applying.current = true;
    void work().finally(() => {
      applying.current = false;
      controlRef.current?.focus();
    });
  };
  // The suggestion goes only once the rename happened; a refused one stays, with the reason said.
  const accept = (next: string): void => {
    once(async () => {
      if (await applyTitle({ rename: tree.rename, undo }, itemId, title, next)) suggestion.cancel();
    });
  };
  const acceptOffer = (): void => {
    once(() => acceptTitleOffer({ client, rename: tree.rename, undo }, itemId));
  };
  const dismiss = (): void => {
    suggestion.cancel();
    clearTitleOffer(itemId);
    // At once, not a frame later: the control is always mounted, and a late focus would close a menu opened meanwhile.
    controlRef.current?.focus();
  };

  const entries: MenuEntry[] = [
    ...(source.canSuggest
      ? [
          {
            label: 'Suggest a title',
            icon: Sparkles,
            onSelect: () => {
              clearTitleOffer(itemId);
              setTask('suggest');
              const material = source.material().trim();
              if (material === '')
                suggestion.fail('There is nothing here to suggest a title from yet.');
              else suggestion.run({ instruction: TITLE_INSTRUCTION, material });
            },
          },
        ]
      : []),
    ...(isUntitled(title)
      ? []
      : [
          {
            label: 'Clean up title',
            icon: Sparkles,
            onSelect: () => {
              clearTitleOffer(itemId);
              setTask('cleanup');
              suggestion.run({ instruction: CLEANUP_INSTRUCTION, material: title });
            },
          },
        ]),
  ];

  const control =
    !online || entries.length === 0 ? null : (
      <Menu label="AI title" items={entries}>
        {(trigger) => (
          <Button
            {...trigger}
            ref={(node) => {
              trigger.ref.current = node;
              controlRef.current = node;
            }}
            variant="icon"
            aria-label="AI title suggestions"
            title="AI title suggestions"
            // Quiet until the title row is hovered or focused; always there on touch.
            className="opacity-0 focus-visible:opacity-100 aria-expanded:opacity-100 group-hover/title:opacity-100 group-focus-within/title:opacity-100 pointer-coarse:opacity-100"
          >
            <Icon icon={Sparkles} size="sm" />
          </Button>
        )}
      </Menu>
    );

  const state = suggestion.state;
  let line: ReactNode = null;
  if (state.phase === 'working') {
    line = (
      <SuggestionHint actions={<SuggestionAction onClick={dismiss}>Cancel</SuggestionAction>}>
        {task === 'suggest' ? 'Thinking of a title…' : 'Cleaning up the title…'}
      </SuggestionHint>
    );
  } else if (state.phase === 'failed') {
    line = (
      <SuggestionHint onDismiss={dismiss} dismissLabel="Dismiss">
        {state.message}
      </SuggestionHint>
    );
  } else if (state.phase === 'done') {
    const checked = checkTitle(state.text, title);
    line =
      checked.kind === 'ok' ? (
        <SuggestionHint
          onDismiss={dismiss}
          dismissLabel="Dismiss title suggestion"
          actions={
            <SuggestionAction
              label={`Use “${checked.title}” as the title`}
              onClick={() => {
                accept(checked.title);
              }}
            >
              Use
            </SuggestionAction>
          }
        >
          Suggested title: {checked.title}
        </SuggestionHint>
      ) : (
        <SuggestionHint onDismiss={dismiss} dismissLabel="Dismiss">
          {checked.kind === 'same'
            ? 'The title already looks fine.'
            : 'No title came back this time.'}
        </SuggestionHint>
      );
  } else if (offer?.asked === title) {
    // Only under the placeholder it was asked about: a title typed since is never offered a swap.
    line = (
      <SuggestionHint
        onDismiss={dismiss}
        dismissLabel="Dismiss title suggestion"
        actions={
          <SuggestionAction label={`Use “${offer.title}” as the title`} onClick={acceptOffer}>
            Use
          </SuggestionAction>
        }
      >
        Suggested title: {offer.title}
      </SuggestionHint>
    );
  }

  // The hint is announced by the region the header keeps, not by a role of its own.
  return {
    control,
    hint: <div aria-live="polite">{line}</div>,
  };
}
