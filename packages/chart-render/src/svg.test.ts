import { describe, expect, it } from 'vitest';

import { aChart } from './fixtures.test-helper.js';
import { labelsFor } from './model.js';
import { renderChartSvg } from './svg.js';

const labels = labelsFor([], 'Unset');
const options = { labels, idPrefix: 'c1', locale: 'en-GB', caption: 'Items by status' };

describe('renderChartSvg', () => {
  it('styles by class only, so the page ground decides the colour', () => {
    const drawn = renderChartSvg(aChart(), options);
    expect(drawn.svg).toContain('class="nix-chart-s0"');
    expect(drawn.svg).not.toMatch(/style=|#[0-9a-f]{6}/i);
    expect(drawn.svg).toContain('aria-hidden="true"');
  });

  it('carries every figure in the table', () => {
    const drawn = renderChartSvg(aChart(), options);
    expect(drawn.table.rows).toEqual([
      { label: 'Todo', values: ['3'] },
      { label: 'Doing', values: ['1'] },
      { label: 'Unset', values: ['2'] },
    ]);
  });

  it('labels every column of a short chart, centred, and cuts a label to its room', () => {
    const bucket = (value: string) => ({ value, children: 1, total: null, cells: [] });
    const drawn = renderChartSvg(
      aChart({
        buckets: ['Growing', 'Resting', 'Available', 'A very long waiting list'].map(bucket),
      }),
      options,
    );
    const axis = [
      ...drawn.svg.matchAll(/text-anchor="(\w+)" class="nix-chart-text nix-chart-axis">([^<]*)</g),
    ]
      .filter((match) => match[1] === 'middle')
      .map((match) => match[2]);
    expect(axis).toEqual(['Growing', 'Resting', 'Available', 'A very long…']);
  });

  it('keeps an absent sum out of the plot and distinct from zero in the table', () => {
    const chart = aChart({
      chartKind: 'line',
      measure: 'sum',
      measureProperty: 'balance',
      buckets: [-7, null, 0, 9].map((total, index) => ({
        value: String(index),
        children: 1,
        total,
        cells: [],
      })),
    });
    const drawn = renderChartSvg(chart, options);
    expect(drawn.table.rows.map((row) => row.values)).toEqual([['-7'], ['-'], ['0'], ['9']]);
    expect(drawn.svg.match(/<circle /g)).toHaveLength(3);
    expect(drawn.svg.match(/cy="100"/g)).toHaveLength(1);
  });

  it('escapes labels from the data', () => {
    const drawn = renderChartSvg(
      aChart({ buckets: [{ value: '<script>', children: 1, total: null, cells: [] }] }),
      options,
    );
    expect(drawn.svg).not.toContain('<script>');
    expect(drawn.svg).toContain('&lt;script&gt;');
  });

  it('ranks pie slices and reports shares', () => {
    const drawn = renderChartSvg(aChart({ chartKind: 'pie' }), options);
    expect(drawn.table.rows.map((row) => row.values[1])).toEqual(['50', '33.33', '16.67']);
    expect(drawn.legend).toHaveLength(3);
  });

  it('is deterministic', () => {
    expect(renderChartSvg(aChart({ chartKind: 'line' }), options)).toEqual(
      renderChartSvg(aChart({ chartKind: 'line' }), options),
    );
  });
});
