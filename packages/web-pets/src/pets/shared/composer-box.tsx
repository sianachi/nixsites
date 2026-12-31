import {
  chatAction,
  chatComposerSurface,
  chatInput,
  revealPastedText,
} from '@nix/web-foundation/layout/chat-surface';
import { Button, Icon, Textarea } from '@nix/ui';
import { ArrowUp, Square } from 'lucide-react';
import {
  useLayoutEffect,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';

/** The message box of every companion chat: what goes along on top, then the controls, the growing
 * field and one round button. The button is one element for Send and Stop, so focus stays on it
 * when a turn starts and ends. */
export function ComposerBox({
  input,
  above,
  leading,
  action,
  ...field
}: {
  readonly input: RefObject<HTMLTextAreaElement | null>;
  readonly above?: ReactNode;
  readonly leading?: ReactNode;
  readonly action: {
    readonly label: string;
    readonly stop: boolean;
    readonly disabled: boolean;
    readonly onClick: () => void;
  };
} & Omit<
  ComponentProps<typeof Textarea>,
  'ref' | 'rows' | 'tone' | 'resize' | 'className' | 'maxLength' | 'onPaste'
>): ReactElement {
  const draft = field.value;
  // The field grows with its content up to its max height, wrapped lines included. Measured
  // rather than counted: a long sentence on a phone wraps without a line break.
  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.setProperty('height', 'auto');
    if (node.scrollHeight > 0) node.style.setProperty('height', `${String(node.scrollHeight)}px`);
  }, [draft, input]);
  return (
    <div
      className={`${chatComposerSurface} mx-auto flex min-h-0 min-w-0 w-full max-w-3xl flex-col gap-1 p-2`}
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain empty:hidden">{above}</div>
      <div className="flex min-w-0 shrink-0 items-end gap-2">
        {leading}
        <Textarea
          {...field}
          ref={input}
          rows={1}
          maxLength={8000}
          tone="plain"
          resize="none"
          className={chatInput}
          onPaste={(event) => {
            revealPastedText(event.currentTarget);
          }}
        />
        <Button
          variant="primary"
          className={chatAction}
          aria-label={action.label}
          title={action.label}
          disabled={action.disabled}
          onClick={action.onClick}
        >
          <Icon icon={action.stop ? Square : ArrowUp} />
        </Button>
      </div>
    </div>
  );
}
