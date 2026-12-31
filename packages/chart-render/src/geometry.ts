import type { SeriesHatch } from './model.js';

/**
 * Where every mark of a column, line, area or pie chart goes, in a fixed coordinate space.
 *
 * Shared by the web app's JSX charts and the site's SVG strings, so the two can never disagree
 * about a column's height or a slice's angle. Columns and lines draw in a {@link CHART_WIDTH} by
 * {@link CHART_HEIGHT} box; a pie draws in a unit circle centred on the origin.
 *
 * Signed series use a centred zero axis. Pie shares use positive contributions.
 */

export const CHART_WIDTH = 600;
export const CHART_HEIGHT = 200;

/** Below this many units of width a column's background separator would swallow the column. */
const SEPARATOR_MINIMUM = 4;

export function positive(value: number | null | undefined): number {
  return value === null || value === undefined || value < 0 ? 0 : value;
}

/** A scale maximum a reader can tick: whole numbers for counts, rounded up to an even step. */
export function niceMaximum(value: number, whole: boolean): number {
  if (value <= 0) {
    return whole ? 2 : 1;
  }
  if (!whole) {
    return value;
  }
  const rounded = Math.ceil(value);
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

/** The pattern a series' fill is painted with, over its colour, in an 8 by 8 tile. */
export function hatchPath(hatch: SeriesHatch): string | null {
  switch (hatch) {
    case 'none':
      return null;
    case 'diagonal':
      return 'M0,8 L8,0';
    case 'back':
      return 'M0,0 L8,8';
    case 'cross':
      return 'M0,8 L8,0 M0,0 L8,8';
    case 'horizontal':
      return 'M0,4 L8,4';
    case 'vertical':
      return 'M4,0 L4,8';
    case 'dots':
      return 'M3,3 L3.01,3';
  }
}

/** The three scale ticks, top to bottom, as figures. */
export function scaleTicks(maximum: number, whole: boolean, signed = false): number[] {
  return (signed ? [maximum, 0, -maximum] : [maximum, maximum / 2, 0]).map((value) =>
    whole ? Math.round(value) : Number(value.toFixed(2)),
  );
}

/** Which bucket labels an axis shows: first, middle and last. */
export function axisTickIndexes(count: number): number[] {
  return count === 0 ? [] : [...new Set([0, Math.floor((count - 1) / 2), count - 1])];
}

export interface ColumnRect {
  readonly bucket: number;
  readonly series: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ColumnGeometry {
  readonly maximum: number;
  readonly signed: boolean;
  /** Whether columns are wide enough to carry a ground-coloured separator. */
  readonly separated: boolean;
  readonly rects: readonly ColumnRect[];
}

/** Vertical columns, one band per bucket; stacked or side by side when split. */
export function columnGeometry(input: {
  readonly series: readonly { readonly values: readonly (number | null)[] }[];
  readonly count: number;
  readonly whole: boolean;
  readonly stacked: boolean;
}): ColumnGeometry {
  const { series, count, whole, stacked } = input;
  let largest = 0;
  let signed = false;
  for (let index = 0; index < count; index += 1) {
    let top = 0;
    let bottom = 0;
    for (const entry of series) {
      const value = entry.values[index] ?? 0;
      if (value < 0) {
        signed = true;
        bottom = stacked ? bottom - value : Math.max(bottom, -value);
      } else top = stacked ? top + value : Math.max(top, value);
    }
    largest = Math.max(largest, top, bottom);
  }
  const maximum = niceMaximum(largest, whole);
  const band = CHART_WIDTH / Math.max(1, count);
  const inner = band * 0.8;
  const sub = stacked ? inner : inner / Math.max(1, series.length);
  const zero = signed ? CHART_HEIGHT / 2 : CHART_HEIGHT;
  const height = (value: number) => (Math.abs(value) / maximum) * zero;

  const rects: ColumnRect[] = [];
  for (let index = 0; index < count; index += 1) {
    const left = index * band + (band - inner) / 2;
    let top = zero;
    let bottom = zero;
    series.forEach((entry, position) => {
      const value = entry.values[index];
      if (value == null) return;
      const tall = height(value);
      const x = stacked ? left : left + position * sub;
      const y = value < 0 ? bottom : top - tall;
      if (stacked) {
        if (value < 0) bottom += tall;
        else top -= tall;
      }
      rects.push({ bucket: index, series: position, x, y, width: sub, height: tall });
    });
  }

  return { maximum, signed, separated: sub >= SEPARATOR_MINIMUM, rects };
}

export interface LineGeometry {
  readonly maximum: number;
  readonly signed: boolean;
  /** Whether areas are stacked on one another. */
  readonly stacking: boolean;
  /** One path per series. */
  readonly lines: readonly string[];
  /** One polygon point list per series; empty unless areas were asked for. */
  readonly areas: readonly string[];
  /** One dotted path per averaged series. */
  readonly averages: readonly string[];
  /** Each drawn point, per series then bucket; empty past 60 buckets. */
  readonly points: readonly {
    readonly series: number;
    readonly bucket: number;
    readonly cx: number;
    readonly cy: number;
  }[];
}

/** One line per series along an ordered axis; areas stack when asked to. */
export function lineGeometry(input: {
  readonly series: readonly { readonly values: readonly (number | null)[] }[];
  readonly count: number;
  readonly whole: boolean;
  readonly area: boolean;
  readonly stacked: boolean;
  readonly averages?: readonly (readonly (number | null)[])[] | undefined;
}): LineGeometry {
  const { series, count, whole, area, stacked, averages } = input;
  const stacking = area && stacked && series.length > 1;

  // A gap has no point and leaves earlier contributions in that bucket intact.
  const above: number[] = [];
  const below: number[] = [];
  const bases: number[][] = [];
  const tops = series.map(({ values }) => {
    const base: number[] = [];
    bases.push(base);
    return Array.from({ length: count }, (_, index) => {
      const value = values[index];
      const side = (value ?? 0) < 0 ? below : above;
      const floor = stacking ? (side[index] ?? 0) : 0;
      base.push(floor);
      if (value == null) return null;
      const top = floor + value;
      if (stacking) side[index] = top;
      return top;
    });
  });

  let largest = 0;
  let signed = false;
  for (const row of [...tops, ...(averages ?? [])]) {
    for (const value of row) {
      if (value == null) continue;
      largest = Math.max(largest, Math.abs(value));
      if (value < 0) signed = true;
    }
  }
  const maximum = niceMaximum(largest, whole);
  const zero = signed ? CHART_HEIGHT / 2 : CHART_HEIGHT;
  const x = (index: number) => (count < 2 ? CHART_WIDTH / 2 : (index / (count - 1)) * CHART_WIDTH);
  const y = (value: number) => zero - (value / maximum) * zero;
  const line = (values: readonly (number | null)[]) => {
    let path = '';
    let connected = false;
    values.forEach((value, index) => {
      if (value === null) {
        connected = false;
        return;
      }
      path += `${connected ? ' L' : ' M'}${String(x(index))},${String(y(value))}`;
      connected = true;
    });
    return path.trim();
  };

  const areas = area
    ? series.map((_, position) => {
        // A fill across a gap would invent observations. Leave only the line in that case.
        if (tops[position]?.includes(null)) return '';
        const upper = (tops[position] ?? []).map(
          (value, index) => `${String(x(index))},${String(y(value ?? 0))}`,
        );
        const lower = (bases[position] ?? [])
          .map((value, index) => `${String(x(index))},${String(y(value))}`)
          .reverse();
        return [...upper, ...lower].join(' ');
      })
    : [];

  const points =
    count <= 60
      ? series.flatMap((_, position) =>
          (tops[position] ?? []).flatMap((value, index) =>
            value === null
              ? []
              : [
                  {
                    series: position,
                    bucket: index,
                    cx: x(index),
                    cy: y(value),
                  },
                ],
          ),
        )
      : [];

  return {
    maximum,
    signed,
    stacking,
    lines: series.map((_, position) => line(tops[position] ?? [])),
    areas,
    averages: (averages ?? []).map((values) => line(values)),
    points,
  };
}

export interface PieGeometry {
  readonly total: number;
  /** One per input value with a share; `d` is null for a slice that is the whole circle. */
  readonly slices: readonly {
    readonly index: number;
    readonly share: number;
    readonly d: string | null;
  }[];
}

/** Shares of the whole, clockwise from twelve o'clock in the order given, on a unit circle. */
export function pieGeometry(values: readonly number[]): PieGeometry {
  const total = values.reduce((sum, value) => sum + positive(value), 0);
  let angle = -Math.PI / 2;
  const slices: { index: number; share: number; d: string | null }[] = [];
  if (total === 0) {
    return { total, slices };
  }
  values.forEach((value, index) => {
    const share = positive(value) / total;
    if (share === 0) {
      return;
    }
    const start = angle;
    angle += share * Math.PI * 2;
    if (share >= 0.9999) {
      slices.push({ index, share, d: null });
      return;
    }
    const large = share > 0.5 ? 1 : 0;
    slices.push({
      index,
      share,
      d: `M0,0 L${String(Math.cos(start))},${String(Math.sin(start))} A1,1 0 ${String(large)} 1 ${String(Math.cos(angle))},${String(Math.sin(angle))} Z`,
    });
  });
  return { total, slices };
}
