/** Use the declared option index, never the visible position after filtering or sorting.
 * Keep complete classes here for Tailwind's source scan. A seventh option repeats the
 * first colour, so the label is always the authoritative indicator. */
const SERIES = [
  {
    dot: 'bg-series-1',
    panel: 'from-series-1/10 border-series-1/25 [--view-tint:var(--color-series-1)]',
    heading: 'bg-series-1/10 hover:bg-series-1/15',
    event: 'border-l-2 border-l-series-1 bg-series-1/15 hover:bg-series-1/20',
    bar: 'bg-series-1/25 hover:bg-series-1/35 active:bg-series-1/45',
  },
  {
    dot: 'bg-series-2',
    panel: 'from-series-2/10 border-series-2/25 [--view-tint:var(--color-series-2)]',
    heading: 'bg-series-2/10 hover:bg-series-2/15',
    event: 'border-l-2 border-l-series-2 bg-series-2/15 hover:bg-series-2/20',
    bar: 'bg-series-2/25 hover:bg-series-2/35 active:bg-series-2/45',
  },
  {
    dot: 'bg-series-3',
    panel: 'from-series-3/10 border-series-3/25 [--view-tint:var(--color-series-3)]',
    heading: 'bg-series-3/10 hover:bg-series-3/15',
    event: 'border-l-2 border-l-series-3 bg-series-3/15 hover:bg-series-3/20',
    bar: 'bg-series-3/25 hover:bg-series-3/35 active:bg-series-3/45',
  },
  {
    dot: 'bg-series-4',
    panel: 'from-series-4/10 border-series-4/25 [--view-tint:var(--color-series-4)]',
    heading: 'bg-series-4/10 hover:bg-series-4/15',
    event: 'border-l-2 border-l-series-4 bg-series-4/15 hover:bg-series-4/20',
    bar: 'bg-series-4/25 hover:bg-series-4/35 active:bg-series-4/45',
  },
  {
    dot: 'bg-series-5',
    panel: 'from-series-5/10 border-series-5/25 [--view-tint:var(--color-series-5)]',
    heading: 'bg-series-5/10 hover:bg-series-5/15',
    event: 'border-l-2 border-l-series-5 bg-series-5/15 hover:bg-series-5/20',
    bar: 'bg-series-5/25 hover:bg-series-5/35 active:bg-series-5/45',
  },
  {
    dot: 'bg-series-6',
    panel: 'from-series-6/10 border-series-6/25 [--view-tint:var(--color-series-6)]',
    heading: 'bg-series-6/10 hover:bg-series-6/15',
    event: 'border-l-2 border-l-series-6 bg-series-6/15 hover:bg-series-6/20',
    bar: 'bg-series-6/25 hover:bg-series-6/35 active:bg-series-6/45',
  },
] as const;

const UNASSIGNED = {
  dot: 'bg-foreground/40',
  panel: 'from-foreground/4 border-divider',
  heading: 'bg-surface hover:bg-view-header',
  event: '',
  bar: '',
};

export function viewColour(index: number): typeof UNASSIGNED {
  return index < 0 ? UNASSIGNED : (SERIES[index % SERIES.length] ?? UNASSIGNED);
}

/** A raised card sits on a sheet whose tint fades away from the heading. */
export const viewPanel = 'rounded-md border bg-surface bg-linear-to-b to-transparent to-90% p-3';
export const accentPanel =
  viewPanel + ' border-accent/20 from-accent/8 [--view-tint:var(--color-accent)]';
