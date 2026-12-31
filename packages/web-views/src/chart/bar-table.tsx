import type { ItemChart } from '@nix/api-client';
import { ScrollRegion, Text, cn, focusRing } from '@nix/ui';
import type { ReactNode } from 'react';

import {
  bucketKey,
  formatMeasure,
  measureOf,
  observationOf,
  type PlottedSeries,
} from './chart-model';
import type { ChartPicking } from './chart-selection';
import { ChartLegend } from './svg-charts';

/**
 * Horizontal bars: the table itself, with each row's bar drawn behind its label.
 *
 * The bar sits behind the label rather than in a column of its own: it is the same information drawn
 * twice, and a second column would make a reader check which one to believe. Split into series, the
 * bar is stacked from the series' segments at a quarter strength, so a label over it keeps its full
 * contrast, and each series gets its own column of figures. Labels are always in the default tone;
 * an unset bucket says so in words.
 */
export function BarTable({
  chart,
  caption,
  rowHeader,
  rows,
  series,
  picking,
  shares,
}: {
  readonly picking?: ChartPicking | undefined;
  /** Each bucket's share of the whole, in percent. When given, the table gains a Share column. */
  readonly shares?: readonly number[] | undefined;
  readonly chart: ItemChart;
  readonly caption: string;
  readonly rowHeader: string;
  readonly rows: readonly { readonly key: string; readonly label: string }[];
  readonly series: readonly PlottedSeries[];
}): ReactNode {
  const totals = chart.measure === 'sum';
  const split = chart.series.length > 0;
  const largest = chart.buckets.reduce(
    (most, bucket) => Math.max(most, measureOf(bucket, totals)),
    0,
  );

  return (
    <div className="flex flex-col gap-3">
      {split ? <ChartLegend entries={series} lines={false} /> : null}
      <ScrollRegion
        aria-label={caption}
        className={cn('min-w-0 max-w-full overflow-x-auto rounded-sm', focusRing)}
      >
        <table className="w-full border-collapse">
          <caption className="sr-only">{caption}</caption>

          <thead>
            <tr>
              <th scope="col" className="p-1 text-left font-normal">
                <Text variant="note" tone="muted" as="span">
                  {rowHeader}
                </Text>
              </th>
              {split
                ? series.map((entry) => (
                    <th key={entry.key} scope="col" className="p-1 text-right font-normal">
                      <Text variant="note" tone="muted" as="span" className="whitespace-nowrap">
                        {entry.label}
                      </Text>
                    </th>
                  ))
                : null}
              <th scope="col" className="p-1 text-right font-normal">
                <Text variant="note" tone="muted" as="span" className="whitespace-nowrap">
                  {split ? 'All' : series[0]?.label}
                </Text>
              </th>
              {shares === undefined ? null : (
                <th scope="col" className="p-1 text-right font-normal">
                  <Text variant="note" tone="muted" as="span" className="whitespace-nowrap">
                    Share (%)
                  </Text>
                </th>
              )}
            </tr>
          </thead>

          <tbody>
            {chart.buckets.map((bucket, index) => {
              const measured = observationOf(bucket, totals);
              const label = rows[index]?.label ?? '';
              return (
                <tr key={bucketKey(bucket)} className="border-b border-divider">
                  <th scope="row" className="w-full p-1 text-left font-normal">
                    <Pick picking={picking} bucketKey={bucketKey(bucket)}>
                      <span aria-hidden="true" className="absolute inset-y-0 left-0 flex w-full">
                        {split ? (
                          series.map((entry) => (
                            <span
                              key={entry.key}
                              className={cn(
                                'h-full opacity-25 first:rounded-l-sm',
                                entry.style.fill,
                              )}
                              style={{ width: share(entry.values[index] ?? 0, largest) }} // design-token-exempt: a segment's length is the datum - this series' share of the largest bar - not a dimension anybody chose.
                            />
                          ))
                        ) : (
                          <span
                            className="h-full rounded-sm bg-accent/18"
                            style={{ width: share(measured ?? 0, largest) }} // design-token-exempt: a bar's length is the datum - this bucket's share of the largest - not a dimension anybody chose, and no step on any scale could express it. The same case as a pane's share.
                          />
                        )}
                      </span>
                      <Text as="span" variant="bodySmall" className="relative px-2 py-1">
                        {label}
                      </Text>
                    </Pick>
                  </th>

                  {split
                    ? series.map((entry) => (
                        <td key={entry.key} className="whitespace-nowrap p-1 text-right">
                          <Text as="span" variant="bodySmall">
                            {formatMeasure(entry.values[index] ?? null)}
                          </Text>
                        </td>
                      ))
                    : null}

                  <td className="whitespace-nowrap p-1 text-right">
                    <Text as="span" variant="bodySmall">
                      {formatMeasure(measured)}
                    </Text>
                  </td>

                  {shares === undefined ? null : (
                    <td className="whitespace-nowrap p-1 text-right">
                      <Text as="span" variant="bodySmall">
                        {formatMeasure(measured === null ? null : (shares[index] ?? 0))}
                      </Text>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
    </div>
  );
}

/** A bar's row: one button spanning it when the bars can be picked, so the whole bar is the target. */
function Pick({
  picking,
  bucketKey: key,
  children,
}: {
  readonly picking: ChartPicking | undefined;
  readonly bucketKey: string;
  readonly children: ReactNode;
}): ReactNode {
  if (picking === undefined) return <span className="relative block">{children}</span>;
  return (
    <button
      type="button"
      aria-pressed={picking.isOn([key])}
      onClick={() => {
        picking.toggle([key]);
      }}
      className={cn(
        'relative block w-full rounded-sm text-left hover:bg-accent/8 active:bg-accent/16 any-pointer-coarse:min-h-(--control-lg)',
        picking.isOn([key]) && 'ring-2 ring-accent',
        focusRing,
      )}
    >
      {children}
    </button>
  );
}

function share(value: number, largest: number): string {
  return `${String(largest <= 0 ? 0 : (Math.max(0, value) / largest) * 100)}%`;
}
