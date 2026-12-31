import { Button, Checkbox, Icon, Text } from '@nix/ui';
import { X } from 'lucide-react';
import { type ReactElement } from 'react';
import { UsingControl } from '../../shared/using-control';
import { type SharedContext } from '../state/use-message-context';

function attached(chips: readonly SharedContext[]): string | undefined {
  const [first] = chips;
  if (first === undefined) return undefined;
  if (chips.length > 1) return `${String(chips.length)} attached`;
  return first.sharedText ? 'selected text' : 'this page';
}

/** Everything that goes with the message, as one line; opening it changes what does. */
export function ContextUsed({
  scopeLabel,
  chips,
  onRemove,
  workspace,
  disabled = false,
}: {
  /** The one item a note's own chat is limited to; it cannot be changed here. */
  readonly scopeLabel?: string | undefined;
  readonly chips: readonly SharedContext[];
  readonly onRemove: (context: SharedContext) => void;
  readonly disabled?: boolean;
  /** Whether the companion may use the workspace; absent where it is not a choice. */
  readonly workspace:
    { readonly on: boolean; readonly disabled: boolean; readonly onToggle: () => void } | undefined;
}): ReactElement {
  const used = [
    scopeLabel,
    scopeLabel === undefined ? attached(chips) : chips[0]?.label,
    workspace?.on ? 'workspace' : undefined,
  ].filter((part) => part !== undefined);
  return (
    <UsingControl summary={used.length > 0 ? used.join(' + ') : 'only your message'}>
      {workspace || chips.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2">
          {workspace ? (
            <Checkbox
              label="Workspace"
              checked={workspace.on}
              disabled={disabled || workspace.disabled}
              onChange={workspace.onToggle}
            />
          ) : null}
          {chips.length > 0 ? (
            <ul aria-label="Notes sent with your message" className="flex min-w-0 flex-col gap-1">
              {chips.map((context) => (
                <li
                  key={`${context.itemId}:${context.sharedText}`}
                  className="flex min-w-0 items-center justify-between gap-2"
                >
                  <Text variant="bodySmall" className="min-w-0 truncate" title={context.label}>
                    {context.label}
                  </Text>
                  <Button
                    variant="subtle"
                    className="w-(--control-md) shrink-0 px-0 any-pointer-coarse:w-(--control-lg)"
                    aria-label={`Remove ${context.label}`}
                    title="Remove"
                    disabled={disabled}
                    onClick={() => {
                      onRemove(context);
                    }}
                  >
                    <Icon icon={X} size="sm" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </UsingControl>
  );
}
