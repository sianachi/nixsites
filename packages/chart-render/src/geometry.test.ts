import { describe, expect, it } from 'vitest';

import {
  CHART_HEIGHT,
  axisTickIndexes,
  columnGeometry,
  lineGeometry,
  scaleTicks,
  niceMaximum,
  pieGeometry,
} from './geometry.js';

describe('chart geometry', () => {
  it('rounds a count scale up to an even step', () => {
    expect(niceMaximum(3, true)).toBe(4);
    expect(niceMaximum(0, true)).toBe(2);
    expect(niceMaximum(2.5, false)).toBe(2.5);
  });

  it('stacks positive and negative columns on their own sides of zero', () => {
    const geometry = columnGeometry({
      series: [{ values: [2, -1] }, { values: [2, 1] }],
      count: 2,
      whole: true,
      stacked: true,
    });
    expect(geometry.maximum).toBe(4);
    const [first, second, third] = geometry.rects;
    expect(first?.height).toBe(CHART_HEIGHT / 4);
    expect(second?.y).toBe(0);
    expect(third?.y).toBe(CHART_HEIGHT / 2);
    expect(third?.height).toBe(CHART_HEIGHT / 8);
  });

  it('keeps gains and losses separate across gaps in stacked areas', () => {
    const plot = lineGeometry({
      series: [{ values: [-3, 2] }, { values: [null, -4] }, { values: [-2, 3] }],
      count: 2,
      whole: false,
      area: true,
      stacked: true,
    });
    expect(scaleTicks(plot.maximum, false, plot.signed)).toEqual([5, 0, -5]);
    expect(plot.points.map(({ series, bucket, cy }) => [series, bucket, cy])).toEqual([
      [0, 0, 160],
      [0, 1, 60],
      [1, 1, 180],
      [2, 0, 200],
      [2, 1, 0],
    ]);
    expect(plot.areas[1]).toBe('');
    expect(plot.areas[2]).toBe('0,200 600,0 600,60 0,160');
  });

  it('distinguishes zero, negatives and gaps in both plots', () => {
    const input = {
      series: [{ values: [-7, 0, 9, null, 1] }],
      count: 6,
      whole: false,
      stacked: false,
    };
    const plot = lineGeometry({ ...input, area: false });
    expect(scaleTicks(plot.maximum, false, plot.signed)).toEqual([9, 0, -9]);
    expect(plot.points.map((point) => point.bucket)).toEqual([0, 1, 2, 4]);
    expect(plot.points[0]?.cy).toBeGreaterThan(100);
    expect(plot.points[1]?.cy).toBe(100);
    expect(plot.points[2]?.cy).toBeLessThan(100);
    expect(plot.lines[0]?.match(/M/g)).toHaveLength(2);
    const bars = columnGeometry(input);
    expect(bars.rects.map((rect) => rect.bucket)).toEqual([0, 1, 2, 4]);
    expect(bars.rects[0]?.y).toBe(100);
    expect(bars.rects[0]?.height).toBeGreaterThan(0);
    expect(bars.rects[1]?.height).toBe(0);
    expect(bars.rects[2]?.y).toBe(0);
  });

  it('breaks a line where a value is missing', () => {
    const geometry = lineGeometry({
      series: [{ values: [1, 2, 3] }],
      count: 3,
      whole: true,
      area: false,
      stacked: false,
      averages: [[null, 1, 2]],
    });
    expect(geometry.lines[0]).toMatch(/^M0,/);
    expect(geometry.averages[0]?.startsWith('M300,')).toBe(true);
    expect(geometry.points).toHaveLength(3);
  });

  it('draws a single share as a whole circle and skips empty slices', () => {
    expect(pieGeometry([5, 0]).slices).toEqual([{ index: 0, share: 1, d: null }]);
    expect(pieGeometry([1, 1]).slices).toHaveLength(2);
    expect(pieGeometry([0]).total).toBe(0);
  });

  it('labels first, middle and last bucket', () => {
    expect(axisTickIndexes(5)).toEqual([0, 2, 4]);
    expect(axisTickIndexes(1)).toEqual([0]);
  });
});
