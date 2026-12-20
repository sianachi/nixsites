import { Button, Menu } from '@nix/ui';
import { useEffect, useRef, type ReactNode } from 'react';

import { useOptionalItemSelection } from '@nix/web-collections/core/item-selection-context';
import { cellValue, type CellAddress } from './matrix-axes';
import type { CellChoice } from './matrix-card';

/** Draws nothing; adds "Move to cell" to the shared selection tray while cards are selected. */
export function BulkMove(props: {
  readonly cells: readonly CellChoice[];
  readonly onMove: (ids: ReadonlySet<string>, to: CellAddress) => void;
}): ReactNode {
  const selection = useOptionalItemSelection();
  const setTray = selection?.setTrayActions;
  const size = selection?.selected.size ?? 0;
  const latest = useRef({ ...props, selected: selection?.selected });
  useEffect(() => {
    latest.current = { ...props, selected: selection?.selected };
  });
  const cellsKey = props.cells.map((cell) => cellValue(cell.address)).join('\u0000');

  useEffect(() => {
    if (setTray === undefined || size === 0) return;
    setTray(
      <Menu
        label="Move selected cards to cell"
        items={latest.current.cells.map((cell) => ({
          key: cellValue(cell.address),
          label: cell.label,
          onSelect: () => {
            const { selected, onMove } = latest.current;
            if (selected !== undefined) onMove(selected, cell.address);
          },
        }))}
      >
        {(trigger) => (
          <Button {...trigger} variant="secondary">
            Move to cell
          </Button>
        )}
      </Menu>,
    );
    return () => {
      setTray(null);
    };
  }, [setTray, size, cellsKey]);
  return null;
}
