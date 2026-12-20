import { Button, Icon, Segmented, Select } from '@nix/ui';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ReactNode } from 'react';

import type { DriveLayout } from './drive-layout';
import { SORT_LABELS, type SortKey, type SortState } from './drive-sort';

/** List or grid, and the order, in the view itself so neither needs the view editor. */
export function DriveToolbar(props: {
  readonly layout: DriveLayout;
  /** Null when the view is not a saved one, so there is nowhere to keep a choice. */
  readonly onLayout: ((layout: DriveLayout) => void) | null;
  readonly sort: SortState;
  readonly onSort: (sort: SortState) => void;
}): ReactNode {
  const { layout, onLayout, sort, onSort } = props;
  const ascending = sort.direction === 'ascending';
  return (
    <>
      {onLayout === null ? null : (
        <Segmented
          label="Layout"
          options={[
            { value: 'list', label: 'List' },
            { value: 'grid', label: 'Grid' },
          ]}
          value={layout}
          onChange={onLayout}
        />
      )}
      <Select
        aria-label="Sort by"
        value={sort.key}
        onChange={(event) => {
          onSort({ ...sort, key: event.target.value as SortKey });
        }}
      >
        {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
          <option key={key} value={key}>
            {`Sort: ${SORT_LABELS[key]}`}
          </option>
        ))}
      </Select>
      <Button
        variant="subtle"
        aria-label={ascending ? 'Sort ascending, reverse' : 'Sort descending, reverse'}
        className="any-pointer-coarse:min-h-(--control-lg) any-pointer-coarse:min-w-(--control-lg)"
        onClick={() => {
          onSort({ ...sort, direction: ascending ? 'descending' : 'ascending' });
        }}
      >
        <Icon icon={ascending ? ArrowUp : ArrowDown} size="sm" />
      </Button>
    </>
  );
}
