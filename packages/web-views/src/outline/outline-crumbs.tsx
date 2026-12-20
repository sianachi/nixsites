import { Button } from '@nix/ui';
import type { ReactNode } from 'react';

import type { Item } from '@nix/web-collections/core/container-model';
import { titleOf } from './outline-model';

/** The path to the zoomed branch; each earlier step zooms back out to it. */
export function OutlineCrumbs(props: {
  readonly trail: readonly Item[];
  readonly onZoom: (item: Item | null) => void;
}): ReactNode {
  const { trail, onZoom } = props;
  if (trail.length === 0) return null;
  return (
    <nav aria-label="Zoom path" className="flex flex-wrap items-center gap-1 text-sm">
      <Button
        variant="ghost"
        onClick={() => {
          onZoom(null);
        }}
      >
        Outline
      </Button>
      {trail.map((step, index) => (
        <span key={step.id} className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="text-muted">
            ›
          </span>
          {index === trail.length - 1 ? (
            <span aria-current="location" className="px-1 font-semibold [overflow-wrap:anywhere]">
              {titleOf(step)}
            </span>
          ) : (
            <Button
              variant="ghost"
              onClick={() => {
                onZoom(step);
              }}
            >
              {titleOf(step)}
            </Button>
          )}
        </span>
      ))}
    </nav>
  );
}
