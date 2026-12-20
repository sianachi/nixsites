import { Button, Icon, cn } from '@nix/ui';
import { Check, Copy } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { publishNotice } from '@nix/web-foundation/lib/notices';
import {
  readPropertyText,
  type PropertyDefinition,
  type PropertyOwner,
} from '../core/container-model';

/** The property types whose value is the text a person typed, so copying it is copying that text. */
const COPYABLE_TYPES: ReadonlySet<string> = new Set(['text', 'long_text', 'url']);

/**
 * A field's control with a Copy button beside it, for a text value that has something to copy;
 * any other field is drawn as it was. The button is quiet until the field is hovered or focused
 * and always shown on touch. `align` is where it sits against a control taller than itself.
 */
export function WithCopy(props: {
  readonly item: PropertyOwner;
  readonly property: PropertyDefinition;
  readonly align?: 'center' | 'end';
  readonly children: ReactNode;
}): ReactNode {
  const { item, property, align = 'center', children } = props;
  const text = COPYABLE_TYPES.has(property.type) ? readPropertyText(item, property.key) : '';
  if (text === '') return children;

  return (
    <div
      className={cn(
        'group/copy flex min-w-0 gap-1',
        align === 'end' ? 'items-end' : 'items-center',
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <CopyButton text={text} label={property.label} row={item.title || 'Untitled'} />
    </div>
  );
}

function CopyButton(props: {
  readonly text: string;
  readonly label: string;
  readonly row: string;
}): ReactNode {
  const { text, label, row } = props;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  return (
    <Button
      variant="ghost"
      className="w-(--control-md) shrink-0 px-0 opacity-0 group-focus-within/copy:opacity-100 group-hover/copy:opacity-100 any-pointer-coarse:w-(--control-lg) any-pointer-coarse:opacity-100"
      aria-label={`Copy ${label} for ${row}`}
      title={`Copy ${label}`}
      // Out of the tab order: a list of text cells would double its tab stops, and the field itself
      // already copies from the keyboard (select all, then copy).
      tabIndex={-1}
      onClick={() => {
        const failed = (): void => {
          publishNotice({ key: 'value-copy', message: `Could not copy ${label}.` });
        };
        // An older browser has no clipboard; say so instead of throwing.
        if (!('clipboard' in navigator)) {
          failed();
          return;
        }
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          publishNotice({ key: 'value-copy', message: `Copied ${label}.` });
        }, failed);
      }}
    >
      <Icon icon={copied ? Check : Copy} size="sm" />
    </Button>
  );
}
