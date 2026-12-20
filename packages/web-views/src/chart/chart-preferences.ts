import { browserStorage } from '@nix/web-foundation/lib/browser-storage';

import type { ChartSort } from './chart-model';

/**
 * How one person likes a chart read - its order and whether marks carry numbers - kept per device.
 *
 * Per device rather than on the shared view, as column widths are: the stored view is what the chart
 * counts, and a reader's ordering is not something the next person to open it should inherit.
 */
export interface ChartPreferences {
  readonly sort: ChartSort;
  readonly values: boolean;
}

const KEY = 'nix.view.chart-preferences:';
const SORTS: readonly ChartSort[] = ['natural', 'desc', 'asc', 'az'];

export function readChartPreferences(viewId: string): ChartPreferences {
  try {
    const raw = browserStorage()?.getItem(`${KEY}${viewId}`);
    const value = (raw === null || raw === undefined ? null : JSON.parse(raw)) as {
      sort?: ChartSort;
      values?: unknown;
    } | null;
    return {
      sort: SORTS.find((sort) => sort === value?.sort) ?? 'natural',
      values: value?.values === true,
    };
  } catch {
    return { sort: 'natural', values: false };
  }
}

export function writeChartPreferences(viewId: string, preferences: ChartPreferences): void {
  try {
    browserStorage()?.setItem(`${KEY}${viewId}`, JSON.stringify(preferences));
  } catch {
    /* The choice still applies for this session. */
  }
}
