import { Button, Icon, Text, cn, focusRing } from '@nix/ui';
import { ArrowUp, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import type { TreeItem } from '@nix/web-collections/items/use-workspace-tree';

/** The folder's path from the top, each step a link, with Up one level. Nothing at the top. */
export function DriveCrumbs(props: {
  readonly path: readonly TreeItem[];
  readonly onOpen: (itemId: string) => void;
}): ReactNode {
  const { path, onOpen } = props;
  if (path.length < 2) return null;
  const parent = path[path.length - 2];
  const here = path[path.length - 1];
  return (
    <nav aria-label="Folder path" className="flex min-w-0 flex-wrap items-center gap-1">
      <Button
        variant="subtle"
        aria-label="Up one level"
        className="any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg)"
        onClick={() => {
          if (parent !== undefined) onOpen(parent.id);
        }}
      >
        <Icon icon={ArrowUp} size="sm" />
      </Button>
      <ol className="flex min-w-0 flex-wrap items-center gap-1">
        {path.map((step) => (
          <li key={step.id} className="flex min-w-0 items-center gap-1">
            {step === path[0] ? null : <Icon icon={ChevronRight} size="sm" />}
            {step === here ? (
              <span aria-current="page" className="px-1">
                <Text variant="body" as="span">
                  {step.title || 'Untitled'}
                </Text>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onOpen(step.id);
                }}
                className={cn(
                  'min-h-(--control-sm) rounded-sm px-1 text-left any-pointer-coarse:min-h-(--control-lg)',
                  focusRing,
                )}
              >
                <Text variant="body" as="span" tone="muted">
                  {step.title || 'Untitled'}
                </Text>
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
