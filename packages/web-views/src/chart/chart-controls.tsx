import type { ItemChart } from '@nix/api-client';
import { Button, Select, Text, cn } from '@nix/ui';
import { canChartBy } from '@nix/web-collections/core/property-types';
import type { PropertyDefinition, View } from '@nix/web-collections/core/container-model';
import { useId, type ReactNode } from 'react';

import { CHART_SORT_LABELS, type ChartKind, type ChartSort } from './chart-model';
import { normalizeChartView } from './chart-options';

/** Changes the stored view and puts the change on the undo history under `label`. */
export type ConfigureChart = (label: string, change: (view: View) => View) => void;

export interface ChartControlsProps {
  readonly chart: ItemChart;
  readonly fields: readonly PropertyDefinition[];
  readonly kind: ChartKind;
  readonly sort: ChartSort;
  readonly values: boolean;
  /** Absent where the view cannot be written (a story, a read-only embed): no Group by or Measure. */
  readonly onConfigure?: ConfigureChart | undefined;
  readonly onSort: (sort: ChartSort) => void;
  readonly onValues: (on: boolean) => void;
  readonly onCopy: () => void;
  /** Absent where the browser cannot save a file. */
  readonly onDownload?: (() => void) | undefined;
}

const isTotalled = (field: PropertyDefinition): boolean =>
  field.type === 'number' || field.type === 'estimate' || field.type === 'priority';

/**
 * What the person does to a chart without leaving it: regroup, change the measure, order the
 * bars, show numbers on the marks, take the figures away. Group by and Measure write the stored
 * view as the view's settings do; order and values are the reader's own and stay on this device.
 */
export function ChartControls({
  chart,
  fields,
  kind,
  sort,
  values,
  onConfigure,
  onSort,
  onValues,
  onCopy,
  onDownload,
}: ChartControlsProps): ReactNode {
  const groupable = fields.filter((field) => canChartBy(field.type));
  const totalled = fields.filter(isTotalled);
  const measure =
    chart.measure === 'sum' && chart.measureProperty !== null
      ? `sum:${chart.measureProperty}`
      : 'count';
  const ordered = kind === 'bar' || kind === 'column';
  const labelled = ordered || kind === 'pie';

  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
      {onConfigure === undefined || groupable.length === 0 ? null : (
        <Labelled text="Group by">
          {(id) => (
            <Select
              id={id}
              className="w-auto min-w-30"
              value={chart.groupBy}
              onChange={(event) => {
                const key = event.target.value;
                const name = groupable.find((field) => field.key === key)?.label ?? key;
                onConfigure(`Grouped by ${name}`, (view) =>
                  normalizeChartView({ ...view, groupBy: key }, fields),
                );
              }}
            >
              {groupable.map((field) => (
                <option key={field.key} value={field.key}>
                  {field.label}
                </option>
              ))}
            </Select>
          )}
        </Labelled>
      )}

      {onConfigure === undefined || totalled.length === 0 ? null : (
        <Labelled text="Measure">
          {(id) => (
            <Select
              id={id}
              className="w-auto min-w-30"
              value={measure}
              onChange={(event) => {
                const [mode, key] = event.target.value.split(':');
                const name = totalled.find((field) => field.key === key)?.label;
                onConfigure(
                  mode === 'sum' && key !== undefined
                    ? `Totalling ${name ?? key}`
                    : 'Counting items',
                  (view) =>
                    mode === 'sum' && key !== undefined
                      ? { ...view, measure: 'sum', measureProperty: key }
                      : { ...view, measure: 'count' },
                );
              }}
            >
              <option value="count">Count of items</option>
              {totalled.map((field) => (
                <option key={field.key} value={`sum:${field.key}`}>
                  {`Total of ${field.label}`}
                </option>
              ))}
            </Select>
          )}
        </Labelled>
      )}

      {ordered ? (
        <Labelled text="Order">
          {(id) => (
            <Select
              id={id}
              className="w-auto min-w-30"
              value={sort}
              onChange={(event) => {
                const next = (Object.keys(CHART_SORT_LABELS) as ChartSort[]).find(
                  (option) => option === event.target.value,
                );
                if (next !== undefined) onSort(next);
              }}
            >
              {(Object.keys(CHART_SORT_LABELS) as ChartSort[]).map((option) => (
                <option key={option} value={option}>
                  {CHART_SORT_LABELS[option]}
                </option>
              ))}
            </Select>
          )}
        </Labelled>
      ) : null}

      {labelled ? (
        <Button
          variant="secondary"
          aria-pressed={values}
          className={cn(values && 'bg-accent/18')}
          title="Show the value and share on every mark"
          onClick={() => {
            onValues(!values);
          }}
        >
          Show values
        </Button>
      ) : null}

      <Button variant="secondary" title="Copy the figures as CSV" onClick={onCopy}>
        Copy data
      </Button>
      {onDownload === undefined ? null : (
        <Button variant="secondary" title="Download the figures as a CSV file" onClick={onDownload}>
          Download CSV
        </Button>
      )}
    </div>
  );
}

function Labelled({
  text,
  children,
}: {
  readonly text: string;
  readonly children: (id: string) => ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <div className="flex flex-col gap-0.5">
      <label htmlFor={id}>
        <Text as="span" variant="caption" tone="muted">
          {text}
        </Text>
      </label>
      {children(id)}
    </div>
  );
}
